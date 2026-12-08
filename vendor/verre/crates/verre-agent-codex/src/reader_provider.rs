use std::{collections::BTreeMap, ffi::OsString, fs, io::ErrorKind, path::Path};

use serde_json::Value as Json;
use toml_edit::{Document, Item, TableLike, Value};
use verre_agent_api::{gateway_origin, process::SpawnSpec, Result};

const TOKEN_ENV: &str = "PRT_CODEX_PROVIDER_TOKEN";
const PROVIDER: &str = "prt_relay";

#[derive(PartialEq)]
pub(crate) struct Relay {
    args: Vec<OsString>,
    env: BTreeMap<OsString, OsString>,
}

impl Relay {
    pub(crate) fn load(home: &Path) -> Result<Option<Self>> {
        let failed = || crate::unavailable("Could not read the Codex provider settings");
        let text = match fs::read_to_string(home.join("config.toml")) {
            Ok(text) => text,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(failed()),
        };
        let config: Document = text.trim_start_matches('\u{feff}').parse().map_err(|_| failed())?;
        let selected = config.get("model_provider").and_then(Item::as_str);
        let provider = selected.and_then(|id| config.get("model_providers")?.get(id))
            .and_then(Item::as_table_like);
        let field = |key| provider.and_then(|table| table.get(key));
        let base_url = field("base_url").or_else(|| config.get("openai_base_url")).and_then(Item::as_str);
        let Some(base_url) = base_url.filter(|url| gateway_origin(url, &["api.openai.com", "chatgpt.com"]).is_some()) else {
            return Ok(None);
        };

        let token = field("env_key").and_then(Item::as_str).and_then(|key| std::env::var_os(key))
            .filter(|value| !value.is_empty())
            .or_else(|| field("experimental_bearer_token").and_then(Item::as_str).filter(|key| !key.trim().is_empty()).map(Into::into))
            .or_else(|| api_key(home));
        let mut relay = Self { args: Vec::new(), env: BTreeMap::new() };
        relay.set("model_provider", Value::from(PROVIDER));
        relay.provider("base_url", Value::from(base_url));
        relay.provider("name", Value::from(field("name").and_then(Item::as_str).unwrap_or("Relay")));
        relay.provider("wire_api", Value::from(field("wire_api").and_then(Item::as_str).unwrap_or("responses")));
        let needs_login = token.is_none() && field("requires_openai_auth").and_then(Item::as_bool) == Some(true);
        relay.provider("requires_openai_auth", Value::from(needs_login));
        if let Some(token) = token {
            relay.env.insert(TOKEN_ENV.into(), token);
            relay.provider("env_key", Value::from(TOKEN_ENV));
        }
        for key in ["model", "model_reasoning_effort", "model_reasoning_summary", "model_verbosity", "service_tier"] {
            if let Some(value) = config.get(key).and_then(Item::as_str) {
                relay.set(key, Value::from(value));
            }
        }
        for key in ["supports_websockets", "request_max_retries", "stream_max_retries", "stream_idle_timeout_ms", "websocket_connect_timeout_ms"] {
            if let Some(value) = field(key).and_then(Item::as_value) {
                if value.is_integer() || value.is_bool() { relay.provider(key, value.clone()); }
            }
        }
        if let Some(query) = field("query_params").and_then(Item::as_table_like) {
            relay.provider("query_params", Value::InlineTable(strings(query)));
        }
        let mut headers = field("env_http_headers").and_then(Item::as_table_like)
            .map(strings).unwrap_or_default();
        if let Some(literals) = field("http_headers").and_then(Item::as_table_like) {
            for (index, (name, value)) in literals.iter().enumerate() {
                if let Some(value) = value.as_str() {
                    let var = format!("PRT_CODEX_PROVIDER_HEADER_{index}");
                    headers.insert(name, Value::from(var.as_str()));
                    relay.env.insert(var.into(), value.into());
                }
            }
        }
        if !headers.is_empty() { relay.provider("env_http_headers", Value::InlineTable(headers)); }
        Ok(Some(relay))
    }

    fn set(&mut self, field: &str, value: Value) {
        self.args.extend(["-c".into(), format!("{field}={}", value.decorated("", "")).into()]);
    }

    fn provider(&mut self, field: &str, value: Value) {
        self.set(&format!("model_providers.{PROVIDER}.{field}"), value);
    }

    pub(crate) fn apply(&self, spec: &mut SpawnSpec) {
        spec.args.extend(self.args.iter().cloned());
        spec.env.extend(self.env.clone());
        spec.redact_args = true;
    }
}

fn strings(fields: &dyn TableLike) -> toml_edit::InlineTable {
    fields.iter().filter_map(|(name, value)| value.as_str().map(|value| (name, Value::from(value)))).collect()
}

fn api_key(home: &Path) -> Option<OsString> {
    let auth: Json = serde_json::from_slice(&fs::read(home.join("auth.json")).ok()?).ok()?;
    let key = auth["OPENAI_API_KEY"].as_str()?.trim();
    (!key.is_empty()).then(|| key.into())
}
