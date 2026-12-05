//! Starts the packaged Verre core for the in-app assistant panel.
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

struct Panel {
    #[cfg(windows)]
    _job: crate::codex_runtime::Job,
    child: Child,
    url: String,
}
impl Drop for Panel {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
static PANEL: Mutex<Option<Panel>> = Mutex::new(None);

pub fn available() -> bool {
    cfg!(feature = "bundled-verre")
        || crate::util::dirs()
            .exe
            .join("verre-core/verre.exe")
            .is_file()
}

#[cfg(feature = "bundled-verre")]
fn executable() -> Result<PathBuf, &'static str> {
    use sha2::{Digest, Sha256};
    const BYTES: &[u8] = include_bytes!("../target/verre-core/verre.exe");
    let dir = crate::util::dirs()
        .data
        .join("verre/runtime")
        .join(format!("{:x}", Sha256::digest(BYTES)));
    std::fs::create_dir_all(&dir).map_err(|_| "VERRE_INSTALL_FAILED")?;
    for (name, bytes) in [
        (
            "LICENSE-Verre.txt",
            include_bytes!("../../docs/licenses/Verre-MIT.txt").as_slice(),
        ),
        (
            "THIRD_PARTY_NOTICES.md",
            include_bytes!("../../docs/licenses/Verre-THIRD-PARTY-NOTICES.md").as_slice(),
        ),
        ("verre.exe", BYTES),
    ] {
        materialize(&dir.join(name), bytes).map_err(|_| "VERRE_INSTALL_FAILED")?;
    }
    Ok(dir.join("verre.exe"))
}

#[cfg(feature = "bundled-verre")]
fn materialize(target: &std::path::Path, contents: &[u8]) -> std::io::Result<()> {
    use std::{
        fs,
        io::{self, Write},
    };
    let matches = || fs::read(target).is_ok_and(|bytes| bytes == contents);
    if matches() {
        return Ok(());
    }
    let temp = target.with_extension(format!(
        "{}.tmp",
        crate::integration_transport::random_hex(16).map_err(io::Error::other)?
    ));
    let written = (|| -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)?;
        file.write_all(contents)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, target)
    })();
    if let Err(error) = written {
        let _ = fs::remove_file(temp);
        if !matches() {
            return Err(error);
        }
    }
    Ok(())
}

#[cfg(not(feature = "bundled-verre"))]
fn executable() -> Result<PathBuf, &'static str> {
    Ok(crate::util::dirs().exe.join("verre-core/verre.exe"))
}

fn launch_url(line: &str, prt_port: u16) -> Option<String> {
    let url = url::Url::parse(line.trim()).ok()?;
    let port = url.port()?;
    let token = url.fragment()?.strip_prefix("token=")?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || port == prt_port
        || port == 0
        || url.path() != "/"
        || url.query().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !(32..=128).contains(&token.len())
        || !token.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return None;
    }
    Some(url.to_string())
}

pub fn start(prt_port: u16) -> Result<Option<String>, &'static str> {
    let mut slot = PANEL.lock().map_err(|_| "VERRE_STATE_ERROR")?;
    if let Some(panel) = slot.as_mut() {
        if matches!(panel.child.try_wait(), Ok(None)) {
            return Ok(Some(panel.url.clone()));
        }
    }
    slot.take();
    if !available() {
        return Ok(None);
    }
    let exe = executable()?;
    let home = crate::util::dirs().data.join("verre");
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).map_err(|_| "VERRE_START_FAILED")?;
    let preferred = crate::store::read_json("verre/port.json", Value::Null)
        .as_u64()
        .and_then(|n| u16::try_from(n).ok())
        .filter(|n| *n >= 1024 && *n != prt_port);
    let launch = |port: u16| -> Result<Panel, &'static str> {
        let mut command = Command::new(&exe);
        command
            .args(["serve", "--port"])
            .arg(port.to_string())
            .current_dir(&workspace)
            .env("VERRE_HOME", &home)
            .env_remove("VERRE_WEB_DIR")
            .env_remove("PRT_API_TOKEN")
            .env_remove("PRT_DATA_DIR")
            .env_remove("PRT_PAPERS_DIR")
            .env_remove("PRT_INTEGRATION_SETTINGS_DIR")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        #[allow(unused_mut)]
        let mut child = command.spawn().map_err(|_| "VERRE_START_FAILED")?;
        #[cfg(windows)]
        let job = match crate::codex_runtime::Job::assign(&child) {
            Ok(job) => job,
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("VERRE_START_FAILED");
            }
        };
        let mut panel = Panel {
            #[cfg(windows)]
            _job: job,
            child,
            url: String::new(),
        };
        let out = panel.child.stdout.take().ok_or("VERRE_START_FAILED")?;
        let (send, recv) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut line = String::new();
            let _ = send.send(
                BufReader::new(out)
                    .take(512)
                    .read_line(&mut line)
                    .ok()
                    .map(|_| line),
            );
        });
        let line = recv
            .recv_timeout(Duration::from_secs(8))
            .ok()
            .flatten()
            .ok_or("VERRE_START_FAILED")?;
        panel.url = launch_url(&line, prt_port).ok_or("VERRE_INVALID_URL")?;
        Ok(panel)
    };
    let panel = match preferred {
        Some(port) => launch(port).or_else(|_| launch(0))?,
        None => launch(0)?,
    };
    let url = panel.url.clone();
    if let Some(port) = url::Url::parse(&url).ok().and_then(|url| url.port()) {
        if preferred != Some(port) {
            crate::store::write_json("verre/port.json", &json!(port));
        }
    }
    *slot = Some(panel);
    Ok(Some(url))
}

pub fn shutdown() {
    if let Ok(mut panel) = PANEL.lock() {
        panel.take();
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_distinct_loopback_verre_origin() {
        let token = "a".repeat(64);
        let url = |host| format!("http://{host}/#token={token}");
        assert!(launch_url(&url("127.0.0.1:8002"), 8001).is_some());
        for host in [
            "localhost:8002",
            "127.0.0.1:8001",
            "127.0.0.1.evil.test:8002",
            "attacker@127.0.0.1:8002",
        ] {
            assert!(launch_url(&url(host), 8001).is_none());
        }
        assert!(launch_url("http://127.0.0.1:8002/#token=not-a-token", 8001).is_none());
    }
}
