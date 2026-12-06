//! The reader's model-API agent: any OpenAI-compatible chat endpoint.
//!
//! The reader offers two ways to answer questions about a paper. One drives an agent the user
//! already has on this computer. This one calls a model endpoint directly, so a user with nothing
//! but an API key gets the same conversation, the same reader attachments and the same history.
//!
//! Conversations live in this agent's own folder inside the reader's data directory. Nothing is
//! read from, or written to, another application's history.
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Arc, Mutex},
};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use verre_agent_api::{
    async_trait, Agent, AgentError, AgentOptions, EventSink, ItemDraft, Result,
    Session as AgentSession, SessionEvent, SessionPage, SessionRecord, StartRequest, Transcript,
    WireLog,
};
use verre_proto::{
    rpc::{AuthenticateResult, ErrorCode},
    AgentAuth, AgentCapabilities, AgentInfo, AgentKind, AuthState, ConfigOption, ContentBlock,
    ItemKind, RequestResolution, StopReason, ThreadSource, ThreadStatus, TokenUsage,
};

mod store;
mod turn;

pub use store::{Settings, Store};
pub use turn::test_connection;

pub const AGENT_ID: &str = "model";

pub struct ModelAgent {
    store: Arc<Store>,
}

impl ModelAgent {
    pub fn new(store: Arc<Store>) -> Self {
        Self { store }
    }

    fn info_now(&self) -> AgentInfo {
        let settings = self.store.settings();
        let ready = settings.usable();
        AgentInfo {
            id: AGENT_ID.into(),
            name: "Model API".into(),
            kind: AgentKind::Model,
            installed: true,
            path: None,
            version: None,
            auth: AgentAuth {
                state: if ready {
                    AuthState::Ok
                } else {
                    AuthState::Required
                },
                methods: Vec::new(),
                account: settings.account_label(),
                provider: None,
                endpoint: settings.endpoint_label(),
            },
            capabilities: AgentCapabilities {
                image_input: true,
                mid_turn_input: false,
                resume: true,
                list_sessions: true,
                ..Default::default()
            },
            error: None,
            rate_limits: Vec::new(),
            rate_limits_updated_at: None,
            rate_limits_source: None,
            rate_limits_external: false,
        }
    }
}

#[async_trait]
impl Agent for ModelAgent {
    fn id(&self) -> &str {
        AGENT_ID
    }

    fn snapshot(&self) -> Option<AgentInfo> {
        Some(self.info_now())
    }

    async fn info(&self) -> AgentInfo {
        self.info_now()
    }

    async fn authenticate(&self, _method_id: &str) -> Result<AuthenticateResult> {
        // Credentials are typed into the reader's own form, which holds them in this agent's
        // configuration file. There is no browser or device-code flow to start.
        Err(AgentError::new(
            ErrorCode::BadRequest,
            "Enter the endpoint, key and model name in the reader",
        ))
    }

    fn process_auth(&self) -> Option<AuthState> {
        Some(self.info_now().auth.state)
    }

    async fn options(
        &self,
        _cwd: Option<&Path>,
        _selected: &BTreeMap<String, String>,
    ) -> Result<AgentOptions> {
        Ok(AgentOptions::default())
    }

    async fn list(&self, _cursor: Option<String>) -> Result<SessionPage> {
        let store = self.store.clone();
        Ok(SessionPage {
            sessions: tokio::task::spawn_blocking(move || store.list())
                .await
                .map_err(internal)??,
            next_cursor: None,
            incomplete: false,
        })
    }

    async fn list_without_runtime(&self) -> Result<Option<SessionPage>> {
        self.list(None).await.map(Some)
    }

    async fn read(&self, native_id: &str, _cwd: Option<&Path>) -> Result<Transcript> {
        let store = self.store.clone();
        let id = native_id.to_owned();
        tokio::task::spawn_blocking(move || store.transcript(&id))
            .await
            .map_err(internal)?
    }

    async fn read_without_runtime(&self, native_id: &str) -> Result<Option<Transcript>> {
        self.read(native_id, None).await.map(Some)
    }

    async fn start(&self, req: StartRequest, sink: EventSink) -> Result<Arc<dyn AgentSession>> {
        let settings = self.store.require()?;
        let id = store::new_id()?;
        self.store.create(&id)?;
        let session = Arc::new(ModelSession::new(id, self.store.clone(), sink));
        session.begin(settings, req.content)?;
        Ok(session)
    }

    async fn attach(
        &self,
        native_id: &str,
        _cwd: Option<&Path>,
        sink: EventSink,
    ) -> Result<Arc<dyn AgentSession>> {
        self.store.require()?;
        if !self.store.exists(native_id) {
            return Err(AgentError::new(
                ErrorCode::NotResumable,
                "This conversation is no longer stored",
            ));
        }
        Ok(Arc::new(ModelSession::new(
            native_id.to_owned(),
            self.store.clone(),
            sink,
        )))
    }

    async fn shutdown(&self) {}
}

#[derive(Clone)]
struct ModelSession {
    id: String,
    store: Arc<Store>,
    sink: EventSink,
    log: Arc<WireLog>,
    running: Arc<Mutex<Option<watch::Sender<bool>>>>,
}

impl ModelSession {
    fn new(id: String, store: Arc<Store>, sink: EventSink) -> Self {
        Self {
            id,
            store,
            sink,
            log: Arc::new(WireLog::new(256 * 1024)),
            running: Arc::new(Mutex::new(None)),
        }
    }

    fn begin(&self, settings: Settings, content: Vec<ContentBlock>) -> Result<()> {
        let mut running = self.running.lock().unwrap();
        if running.is_some() {
            return Err(AgentError::new(
                ErrorCode::Busy,
                "The model is still answering",
            ));
        }
        let (cancel, stopped) = watch::channel(false);
        *running = Some(cancel);
        let session = self.clone();
        self.emit(SessionEvent::Status(ThreadStatus::Running));
        tokio::spawn(async move {
            if let Err(error) = turn::run(&session, settings, content, stopped).await {
                let id = store::turn_id(
                    &session.id,
                    session.store.turns(&session.id).saturating_sub(1),
                );
                session.emit(SessionEvent::Item(ItemDraft::turn_end(
                    &id,
                    StopReason::Error,
                    Some(store::now()),
                    None,
                    None,
                )));
                session.emit(SessionEvent::Item(Record::failure(&id, error).draft()));
            }
            let mut running = session.running.lock().unwrap();
            *running = None;
            session.emit(SessionEvent::Status(ThreadStatus::Idle));
        });
        Ok(())
    }

    fn cancel(&self) {
        if let Some(cancel) = self.running.lock().unwrap().as_ref() {
            cancel.send_replace(true);
        }
    }

    fn emit(&self, event: SessionEvent) {
        let _ = self.sink.send(event);
    }
}

#[async_trait]
impl AgentSession for ModelSession {
    fn native_id(&self) -> &str {
        &self.id
    }

    fn can_send_during_turn(&self, _content: &[ContentBlock], _awaiting_input: bool) -> bool {
        false
    }

    async fn send(&self, content: Vec<ContentBlock>) -> Result<()> {
        self.begin(self.store.require()?, content)
    }

    async fn interrupt(&self) -> Result<()> {
        self.cancel();
        Ok(())
    }

    async fn set_option(&self, _option_id: &str, _value: &str) -> Result<Vec<ConfigOption>> {
        Err(AgentError::new(
            ErrorCode::BadRequest,
            "Set the model in AI chat settings",
        ))
    }

    async fn respond(&self, _request_id: &str, _resolution: RequestResolution) -> Result<()> {
        Err(AgentError::new(
            ErrorCode::BadRequest,
            "A model endpoint never asks for permission",
        ))
    }

    async fn detach(&self) {
        self.cancel();
    }

    fn wire_log(&self) -> Arc<WireLog> {
        self.log.clone()
    }
}

pub(crate) fn internal(error: impl std::fmt::Display) -> AgentError {
    AgentError::new(ErrorCode::Internal, error.to_string())
}

pub(crate) fn upstream(error: impl std::fmt::Display) -> AgentError {
    AgentError::new(ErrorCode::AgentUnavailable, error.to_string())
}

/// One stored conversation turn or message, as this agent keeps it on disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Record {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ts: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(flatten)]
    pub kind: ItemKind,
}

impl Record {
    fn failure(turn_id: &str, error: AgentError) -> Self {
        Self {
            id: format!("{turn_id}:error"),
            ts: Some(store::now()),
            turn_id: Some(turn_id.into()),
            kind: ItemKind::Notice {
                level: verre_proto::NoticeLevel::Error,
                text: error.message,
                detail: None,
            },
        }
    }

    pub fn draft(&self) -> ItemDraft {
        ItemDraft {
            id: self.id.clone(),
            ts: self.ts,
            turn_id: self.turn_id.clone(),
            kind: self.kind.clone(),
        }
    }
}

pub(crate) fn session_record(
    id: &str,
    title: String,
    preview: Option<String>,
    updated_at: i64,
    created_at: Option<i64>,
) -> SessionRecord {
    SessionRecord {
        native_id: id.to_owned(),
        title,
        preview,
        cwd: None,
        created_at,
        updated_at,
        source: ThreadSource::Verre,
        origin: None,
        model: None,
        resumable: true,
        parent_native_id: None,
        internal: false,
    }
}

pub(crate) fn usage(input: Option<u64>, output: Option<u64>) -> TokenUsage {
    TokenUsage {
        input,
        output,
        ..Default::default()
    }
}
