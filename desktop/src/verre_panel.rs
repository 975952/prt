//! PDF anchors and the reader's in-process Verre assistant.
use serde_json::{json, Value};

pub fn start(prt_port: u16) -> Result<String, &'static str> {
    let preferred = crate::store::read_json("verre/port.json", Value::Null).as_u64()
        .and_then(|n| u16::try_from(n).ok()).filter(|p| *p >= 1024 && *p != prt_port);
    let url = prt_verre_host::start(crate::util::dirs().data.join("verre"), preferred.unwrap_or(0))
        .map_err(|error| {
            crate::log_line(&format!("Verre initialization: {error}"));
            "VERRE_START_FAILED"
        })?;
    if let Some(port) = url::Url::parse(&url).ok().and_then(|u| u.port()) {
        if preferred != Some(port) { crate::store::write_json("verre/port.json", &json!(port)); }
    }
    Ok(url)
}

pub use prt_verre_host::shutdown;

fn source_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

/// Selection anchors are created by the reader. A Verre message can only look up an existing ID.
pub fn source(body: &Value) -> Result<Value, &'static str> {
    match body["action"].as_str() {
        Some("read") => {
            let id = body["id"]
                .as_str()
                .filter(|s| source_id(s))
                .ok_or("INVALID_ARGUMENT")?;
            Ok(
                json!({ "source": crate::store::read_json(&format!("verre/sources/{id}.json"), Value::Null) }),
            )
        }
        Some("save") => {
            let item = &body["source"];
            if !item["paperId"]
                .as_str()
                .is_some_and(crate::util::is_stable_paper_id)
                || !item["revision"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty() && s.len() <= 160)
                || !item["page"].as_u64().is_some_and(|p| p > 0)
                || !item["text"]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty() && s.len() <= 96000)
            {
                return Err("INVALID_ARGUMENT");
            }
            let hex =
                crate::integration_transport::random_hex(16).map_err(|_| "VERRE_SOURCE_FAILED")?;
            let id = format!(
                "{}-{}-{}-{}-{}",
                &hex[..8],
                &hex[8..12],
                &hex[12..16],
                &hex[16..20],
                &hex[20..]
            );
            if !crate::store::write_json(&format!("verre/sources/{id}.json"), item) {
                return Err("VERRE_SOURCE_FAILED");
            }
            Ok(json!({ "id": id }))
        }
        _ => Err("INVALID_ARGUMENT"),
    }
}
