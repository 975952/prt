use std::{collections::BTreeMap, ffi::OsString, fs, io::ErrorKind, path::Path};

use serde_json::Value;
use verre_agent_api::{gateway_origin, AgentError, Result};
use verre_proto::rpc::ErrorCode;

/// CC Switch applies its active provider through Claude Code's user settings.
/// Read connection settings only. The child keeps its private profile and project storage.
pub(crate) fn load(directory: &Path) -> Result<BTreeMap<OsString, OsString>> {
    let path = directory.join("settings.json");
    let failed = || AgentError::new(ErrorCode::AgentUnavailable, "Could not read the Claude Code provider settings");
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(_) => return Err(failed()),
    };
    let settings: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| failed())?;
    let env = &settings["env"];
    if env["ANTHROPIC_BASE_URL"].as_str()
        .and_then(|url| gateway_origin(url, &["api.anthropic.com"])).is_none()
    {
        return Ok(BTreeMap::new());
    }

    let mut relay: BTreeMap<OsString, OsString> = [
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_CUSTOM_HEADERS",
        "ANTHROPIC_MODEL",
        "ANTHROPIC_DEFAULT_OPUS_MODEL",
        "ANTHROPIC_DEFAULT_SONNET_MODEL",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL",
        "ANTHROPIC_SMALL_FAST_MODEL",
        "CLAUDE_CODE_SUBAGENT_MODEL",
        "API_TIMEOUT_MS",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
    ]
    .into_iter()
    .filter_map(|name| env[name].as_str().map(|value| (name.into(), value.into())))
    .collect();
    // A key for a different endpoint may be inherited from the launching shell.
    for name in ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS"] {
        relay.entry(name.into()).or_default();
    }
    if let Some(model) = settings["model"].as_str().filter(|model| !model.trim().is_empty()) {
        relay.entry("ANTHROPIC_MODEL".into()).or_insert_with(|| model.into());
    }
    Ok(relay)
}
