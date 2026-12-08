use std::{collections::BTreeMap, ffi::{OsStr, OsString}, fs, io::ErrorKind, path::Path};

use serde_json::Value;
use verre_agent_api::{gateway_origin, AgentError, Result};
use verre_proto::rpc::ErrorCode;

pub(super) fn load(directory: &Path) -> Result<BTreeMap<OsString, OsString>> {
    let failed = || AgentError::new(ErrorCode::AgentUnavailable, "Could not read the Gemini CLI provider settings");
    let dotenv = match fs::read_to_string(directory.join(".env")) {
        Ok(text) => text,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(_) => return Err(failed()),
    };
    let mut relay: BTreeMap<OsString, OsString> = dotenv.trim_start_matches('\u{feff}').lines()
        .filter_map(|line| {
            let line = line.trim();
            let (name, value) = line.strip_prefix("export ").unwrap_or(line).split_once('=')?;
            let name = name.trim();
            if !matches!(name, "GEMINI_API_KEY" | "GOOGLE_API_KEY" | "GOOGLE_GEMINI_BASE_URL"
                | "GEMINI_MODEL" | "HTTP_PROXY" | "HTTPS_PROXY" | "ALL_PROXY" | "NO_PROXY")
            {
                return None;
            }
            let value = value.trim();
            let value = value.strip_prefix('"').and_then(|v| v.strip_suffix('"'))
                .or_else(|| value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')))
                .unwrap_or(value);
            Some((name.into(), value.into()))
        }).collect();
    if endpoint(&relay).is_none() {
        return Ok(BTreeMap::new());
    }
    if let Ok(bytes) = fs::read(directory.join("settings.json")) {
        let settings: Value = serde_json::from_slice(&bytes).map_err(|_| failed())?;
        if let Some(model) = settings["model"]["name"].as_str().filter(|model| !model.trim().is_empty()) {
            relay.entry("GEMINI_MODEL".into()).or_insert_with(|| model.into());
        }
    }
    Ok(relay)
}

pub(super) fn endpoint(env: &BTreeMap<OsString, OsString>) -> Option<String> {
    let url = env.get(OsStr::new("GOOGLE_GEMINI_BASE_URL"))?.to_str()?;
    gateway_origin(url, &["generativelanguage.googleapis.com"])
}
