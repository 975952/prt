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
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex as AsyncMutex;
use verre_agent_api::{
    async_trait, Agent, AgentError, AgentOptions, EventSink, ItemDraft, Result, SessionEvent,
    SessionPage, SessionRecord, Session as AgentSession, StartRequest, Transcript, WireLog,
};
use verre_proto::{
    rpc::{AuthenticateResult, ErrorCode, RequestResolution},
    AgentAuth, AgentCapabilities, AgentInfo, AgentKind, AuthMethod, AuthState, ConfigOption,
    ContentBlock, ItemKind, StopReason, ThreadSource, ThreadStatus, TokenUsage,
};

mod store;
mod turn;

pub use store::{Settings, Store};

pub const AGENT_ID: &str = "model";

static STORE: OnceLock<Arc<Store>> = OnceLock::new();

/// Called by the host before the registry is built. `overrides` holds what the user typed in the
/// reader; `base` is the reader's own configuration, reused when nothing was typed.
pub fn configure(root: PathBuf, base: PathBuf) -> Arc<Store> {
    let store = Arc::new(Store::new(root, base));
    STORE.get_or_init(|| store.clone()).clone()
}

pub fn store() -> Option<Arc<Store>> {
    STORE.get().cloned()
}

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
                methods: vec![AuthMethod {
                    id: "configure".into(),
                    name: "Model endpoint".into(),
                    description: Some("Enter the endpoint, key and model name".into()),
                }],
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
        self.store
            .settings()
            .usable()
            .then_some(AuthState::Ok)
    }

    async fn options(
        &self,
        _cwd: Option<&Path>,
        _selected: &BTreeMap<String, String>,
    ) -> Result<AgentOptions> {
        Ok(AgentOptions {
            options: self.store.options(),
            commands: Vec::new(),
        })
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
        self.store.create(&id, &req.content)?;
        let session = Arc::new(ModelSession::new(id, self.store.clone(), sink));
        session.begin(settings, req.content, req.options);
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

struct ModelSession {
    id: String,
    store: Arc<Store>,
    sink: EventSink,
    log: Arc<WireLog>,
    cancel: Arc<AtomicBool>,
    /// One turn at a time, so a queued prompt cannot interleave with the running request.
    turn: Arc<AsyncMutex<()>>,
    running: Arc<Mutex<bool>>,
}

impl ModelSession {
    fn new(id: String, store: Arc<Store>, sink: EventSink) -> Self {
        Self {
            id,
            store,
            sink,
            log: Arc::new(WireLog::new(256 * 1024)),
            cancel: Arc::new(AtomicBool::new(false)),
            turn: Arc::new(AsyncMutex::new(())),
            running: Arc::new(Mutex::new(false)),
        }
    }

    fn begin(
        self: &Arc<Self>,
        settings: Settings,
        content: Vec<ContentBlock>,
        options: BTreeMap<String, String>,
    ) {
        let session = self.clone();
        *self.running.lock().unwrap() = true;
        let _ = self.sink.send(SessionEvent::Status(ThreadStatus::Running));
        tokio::spawn(async move {
            let guard = session.turn.clone();
            let _turn = guard.lock().await;
            session.cancel.store(false, Ordering::SeqCst);
            let result = turn::run(&session, settings, content, options).await;
            *session.running.lock().unwrap() = false;
            if let Err(error) = result {
                session.fail(error);
            }
        });
    }

    fn fail(&self, error: AgentError) {
        let turn_id = store::turn_id(&self.id, self.store.turns(&self.id));
        self.emit(SessionEvent::Item(ItemDraft {
            id: format!("{turn_id}:error"),
            ts: Some(store::now()),
            turn_id: Some(turn_id.clone()),
            kind: ItemKind::Notice {
                level: verre_proto::NoticeLevel::Error,
                text: error.message.clone(),
                detail: None,
            },
        }));
        self.emit(SessionEvent::Item(ItemDraft::turn_end(
            &turn_id,
            StopReason::Error,
            Some(store::now()),
            None,
            None,
        )));
        self.emit(SessionEvent::Status(ThreadStatus::Idle));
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

    fn initial_options(&self) -> Option<AgentOptions> {
        Some(AgentOptions {
            options: self.store.options(),
            commands: Vec::new(),
        })
    }

    fn current_options(&self) -> Option<Vec<ConfigOption>> {
        Some(self.store.options())
    }

    fn can_send_during_turn(&self, _content: &[ContentBlock], _awaiting_input: bool) -> bool {
        false
    }

    async fn send(&self, content: Vec<ContentBlock>) -> Result<()> {
        let settings = self.store.require()?;
        let session: Arc<ModelSession> = Arc::new(ModelSession {
            id: self.id.clone(),
            store: self.store.clone(),
            sink: self.sink.clone(),
            log: self.log.clone(),
            cancel: self.cancel.clone(),
            turn: self.turn.clone(),
            running: self.running.clone(),
        });
        session.begin(settings, content, BTreeMap::new());
        Ok(())
    }

    async fn interrupt(&self) -> Result<()> {
        self.cancel.store(true, Ordering::SeqCst);
        Ok(())
    }

    async fn set_option(&self, option_id: &str, value: &str) -> Result<Vec<ConfigOption>> {
        self.store.set_option(option_id, value)?;
        Ok(self.store.options())
    }

    async fn respond(&self, _request_id: &str, _resolution: RequestResolution) -> Result<()> {
        Err(AgentError::new(
            ErrorCode::BadRequest,
            "A model endpoint never asks for permission",
        ))
    }

    async fn detach(&self) {
        self.cancel.store(true, Ordering::SeqCst);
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
    pub fn draft(&self) -> ItemDraft {
        ItemDraft {
            id: self.id.clone(),
            ts: self.ts,
            turn_id: self.turn_id.clone(),
            kind: self.kind.clone(),
        }
    }
}

pub(crate) fn session_record(id: &str, title: String, preview: Option<String>, updated_at: i64, created_at: Option<i64>) -> SessionRecord {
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
