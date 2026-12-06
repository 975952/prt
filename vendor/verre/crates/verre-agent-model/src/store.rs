//! Endpoint settings and stored conversations of the model-API agent.
//!
//! Layout under `root`:
//!   settings.json              what the user typed into the reader (may be empty)
//!   sessions/<id>.jsonl        one item per line, oldest first
//!
//! `base` is the reader's own `config.json`. When the user has not typed an endpoint of their own,
//! the agent reuses that configuration, so an existing reader setup works without a second form.
use std::{
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use verre_agent_api::{AgentError, Result, SessionRecord, Transcript};
use verre_proto::{rpc::ErrorCode, ItemKind};

use crate::{internal, session_record, Record};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub mode: String,
    pub agent_id: String,
    /// `reader` reuses the reader's saved configuration; `custom` uses the fields below.
    pub source: String,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    /// Optional second model used when a message carries an image.
    pub vision_model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
}

impl Settings {
    pub fn usable(&self) -> bool {
        crate::turn::endpoint(&self.base_url).is_ok() && !self.model.trim().is_empty()
    }

    pub fn account_label(&self) -> Option<String> {
        let model = self.model.trim();
        (!model.is_empty()).then(|| model.to_owned())
    }

    pub fn endpoint_label(&self) -> Option<String> {
        let url = self.base_url.trim();
        if url.is_empty() {
            return None;
        }
        // Only the scheme and host, never a path that could carry a key.
        let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
        let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
        let host = host.rsplit_once('@').map_or(host, |(_, host)| host);
        Some(host.to_owned())
    }

    pub fn model_for(&self, has_image: bool) -> &str {
        if has_image && !self.vision_model.trim().is_empty() {
            self.vision_model.trim()
        } else {
            self.model.trim()
        }
    }
}

/// What the reader shows in its form. The key is never sent back, only whether one is stored.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicSettings {
    pub mode: String,
    pub agent_id: String,
    pub source: String,
    pub base_url: String,
    pub model: String,
    pub vision_model: String,
    pub has_api_key: bool,
    /// The reader's own configuration, offered for reuse.
    pub reader: ReaderSummary,
    /// The endpoint that a new message would use right now.
    pub effective: ReaderSummary,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderSummary {
    pub available: bool,
    pub base_url: String,
    pub model: String,
    pub has_api_key: bool,
}

pub struct Store {
    root: PathBuf,
    base: PathBuf,
    write: Mutex<()>,
}

impl Store {
    pub fn open(root: PathBuf, base: PathBuf) -> Result<Self> {
        let parent =
            fs::canonicalize(root.parent().expect("model storage parent")).map_err(internal)?;
        let sessions = root.join("sessions");
        fs::create_dir_all(&sessions).map_err(internal)?;
        if fs::canonicalize(&sessions).map_err(internal)? != parent.join("model/sessions") {
            return Err(internal("Model storage redirects outside PRT"));
        }
        Ok(Self {
            root,
            base,
            write: Mutex::new(()),
        })
    }

    fn own(&self) -> Settings {
        fs::read(self.root.join("settings.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn reader(&self) -> Settings {
        let cfg: Value = fs::read(&self.base)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or(Value::Null);
        let text = |key: &str| cfg[key].as_str().unwrap_or_default().trim().to_owned();
        let mut config = Settings {
            source: "reader".into(),
            base_url: text("baseURL"),
            api_key: text("apiKey"),
            model: text("model"),
            vision_model: text("visionModel"),
            temperature: cfg["temperature"].as_f64(),
            ..Settings::default()
        };
        if !config.api_key.is_empty() && config.base_url.is_empty() {
            config.base_url = "https://api.deepseek.com/v1".into();
        }
        if !config.base_url.is_empty() && config.model.is_empty() {
            config.model = "deepseek-flash".into();
        }
        config
    }

    /// The settings a message would use now.
    pub fn settings(&self) -> Settings {
        let own = self.own();
        self.effective(own)
    }

    fn effective(&self, own: Settings) -> Settings {
        if own.source == "custom" {
            own
        } else {
            self.reader()
        }
    }

    pub fn require(&self) -> Result<Settings> {
        let settings = self.settings();
        if settings.usable() {
            Ok(settings)
        } else {
            Err(AgentError::new(
                ErrorCode::AuthRequired,
                "Set up the model endpoint first",
            ))
        }
    }

    pub fn public(&self) -> PublicSettings {
        let own = self.own();
        let reader = self.reader();
        let effective = self.settings();
        let summary = |s: &Settings| ReaderSummary {
            available: s.usable(),
            base_url: s.base_url.clone(),
            model: s.model.clone(),
            has_api_key: !s.api_key.is_empty(),
        };
        PublicSettings {
            mode: own.mode,
            agent_id: own.agent_id,
            source: if own.source.is_empty() {
                "reader".into()
            } else {
                own.source.clone()
            },
            base_url: own.base_url.clone(),
            model: own.model.clone(),
            vision_model: own.vision_model.clone(),
            has_api_key: !own.api_key.is_empty(),
            reader: summary(&reader),
            effective: summary(&effective),
        }
    }

    /// Applies the reader form. An empty `apiKey` keeps the stored key, so the form never needs to
    /// hold it. `clearApiKey` removes it.
    pub fn update(&self, patch: &Value) -> Result<()> {
        let _guard = self.write.lock().unwrap();
        let own = Self::apply(self.own(), patch)?;
        if own.mode == "api" && !self.effective(own.clone()).usable() {
            return Err(bad("请填写有效的接口地址和模型名称。"));
        }
        write_private(
            &self.root.join("settings.json"),
            &serde_json::to_vec_pretty(&own).map_err(internal)?,
        )
    }

    fn apply(mut own: Settings, patch: &Value) -> Result<Settings> {
        let text = |key: &str| patch[key].as_str().map(|s| s.trim().to_owned());
        if let Some(mode) = text("mode") {
            if !matches!(mode.as_str(), "api" | "agent") {
                return Err(bad("请选择 AI 的连接方式。"));
            }
            own.mode = mode;
        }
        if let Some(agent) = text("agentId") {
            if !matches!(agent.as_str(), "codex" | "claude" | "deepseek") {
                return Err(bad("请选择受支持的本机智能体。"));
            }
            own.agent_id = agent;
        }
        if own.mode == "agent" && own.agent_id.is_empty() {
            return Err(bad("请选择本机智能体。"));
        }
        if let Some(source) = text("source") {
            if !matches!(source.as_str(), "reader" | "custom") {
                return Err(bad("Unknown endpoint source"));
            }
            own.source = source;
        }
        if let Some(url) = text("baseUrl") {
            if url.len() > 2048 {
                return Err(bad("The endpoint is too long"));
            }
            if !url.is_empty() {
                crate::turn::endpoint(&url)?;
            }
            let previous = crate::turn::endpoint(&own.base_url)
                .ok()
                .map(|url| url.origin());
            let next = crate::turn::endpoint(&url).ok().map(|url| url.origin());
            if previous != next {
                own.api_key.clear();
            }
            own.base_url = url;
        }
        if let Some(model) = text("model") {
            if model.len() > 200 {
                return Err(bad("The model name is too long"));
            }
            own.model = model;
        }
        if let Some(model) = text("visionModel") {
            if model.len() > 200 {
                return Err(bad("The model name is too long"));
            }
            own.vision_model = model;
        }
        if let Some(key) = text("apiKey") {
            if key.len() > 4096 {
                return Err(bad("The key is too long"));
            }
            if !key.is_empty() {
                own.api_key = key;
            }
        }
        if patch["clearApiKey"] == true {
            own.api_key.clear();
        }
        if let Some(t) = patch["temperature"].as_f64() {
            if !(0.0..=2.0).contains(&t) {
                return Err(bad("Temperature must be between 0 and 2"));
            }
            own.temperature = Some(t);
        }
        Ok(own)
    }

    /// The form can test values before saving them; missing fields fall back to the stored ones.
    pub fn candidate(&self, patch: &Value) -> Result<Settings> {
        Ok(self.effective(Self::apply(self.own(), patch)?))
    }

    fn path(&self, id: &str) -> Result<PathBuf> {
        if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(AgentError::new(ErrorCode::NotFound, "Unknown conversation"));
        }
        Ok(self.root.join("sessions").join(format!("{id}.jsonl")))
    }

    pub fn exists(&self, id: &str) -> bool {
        self.path(id).is_ok_and(|p| p.is_file())
    }

    pub fn create(&self, id: &str) -> Result<()> {
        let path = self.path(id)?;
        let _guard = self.write.lock().unwrap();
        OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(path)
            .map(|_| ())
            .map_err(internal)
    }

    /// Appends finished items. Streaming items are stored once complete.
    pub(crate) fn append(&self, id: &str, records: &[Record]) -> Result<()> {
        let path = self.path(id)?;
        let _guard = self.write.lock().unwrap();
        let mut file = OpenOptions::new()
            .append(true)
            .open(path)
            .map_err(internal)?;
        let offset = file.metadata().map_err(internal)?.len();
        let mut out = Vec::new();
        for record in records {
            serde_json::to_writer(&mut out, record).map_err(internal)?;
            out.push(b'\n');
        }
        if let Err(error) = file.write_all(&out) {
            let _ = file.set_len(offset);
            return Err(internal(error));
        }
        Ok(())
    }

    pub(crate) fn records(&self, id: &str) -> Result<Vec<Record>> {
        let file = File::open(self.path(id)?)
            .map_err(|_| AgentError::new(ErrorCode::NotFound, "Unknown conversation"))?;
        Ok(BufReader::new(file)
            .lines()
            .map_while(std::io::Result::ok)
            .filter_map(|line| serde_json::from_str::<Record>(&line).ok())
            .collect())
    }

    pub fn turns(&self, id: &str) -> usize {
        self.records(id)
            .map(|items| {
                items
                    .iter()
                    .filter(|r| matches!(r.kind, ItemKind::UserMessage { .. }))
                    .count()
            })
            .unwrap_or(0)
    }

    pub fn transcript(&self, id: &str) -> Result<Transcript> {
        Ok(Transcript {
            items: self.records(id)?.iter().map(Record::draft).collect(),
            ..Default::default()
        })
    }

    pub fn list(&self) -> Result<Vec<SessionRecord>> {
        let mut out = Vec::new();
        let Ok(entries) = fs::read_dir(self.root.join("sessions")) else {
            return Ok(out);
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(id) = name.strip_suffix(".jsonl") else {
                continue;
            };
            let Ok(records) = self.records(id) else {
                continue;
            };
            let first = records.iter().find_map(|r| match &r.kind {
                ItemKind::UserMessage { content } => Some(content),
                _ => None,
            });
            let Some(first) = first else { continue };
            let title = crate::turn::title(first);
            let preview = records.iter().rev().find_map(|r| match &r.kind {
                ItemKind::AgentMessage { text, .. } => Some(text.chars().take(160).collect()),
                _ => None,
            });
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as i64);
            let updated = records
                .iter()
                .filter_map(|r| r.ts)
                .max()
                .unwrap_or(modified);
            let created = records.iter().find_map(|r| r.ts);
            out.push(session_record(id, title, preview, updated, created));
        }
        Ok(out)
    }
}

fn bad(message: &str) -> AgentError {
    AgentError::new(ErrorCode::BadRequest, message)
}

fn write_private(path: &std::path::Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().expect("model storage directory");
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(internal)?;
    tmp.write_all(bytes).map_err(internal)?;
    tmp.persist(path).map_err(internal)?;
    Ok(())
}

pub fn new_id() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(internal)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

pub fn turn_id(id: &str, index: usize) -> String {
    format!("{}-t{index}", &id[..8.min(id.len())])
}
