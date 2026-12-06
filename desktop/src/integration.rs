//! Authenticated reader integration and a separate origin for the PDF worker.

use std::collections::HashMap;
use std::net::TcpListener;
use std::path::Path;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tiny_http::{Method, Request, Server};

use crate::codex_runtime::CodexRuntime;
use crate::integration_broker::{self as broker, BrokerError, IntegrationBroker};
use crate::integration_library::{IntegrationLibrary, LibraryError};
use crate::integration_transport::{self as transport, IntegrationTransport, TransportError};
use crate::{assets, server, util};

const ADMIN: &[&str] = &["status", "preview_migration", "enable_migration", "resolve_legacy",
    "assign_legacy", "approve_library_change", "list_library_plans", "list_operations",
    "get_operation", "undo_operation", "search"];
const CAPABILITIES: &[&str] = &["read", "notes:write", "annotations:write", "library:write", "window:control"];
const TASK_CAPABILITIES: &[&str] = &["read", "notes:write", "annotations:write", "window:control"];
const MAX_BODY: usize = 512 * 1024;
pub const MAX_CODEX_BODY: usize = 12 * 1024 * 1024;
const APP_RESULT_ROUTE: &str = "/api/integration/window/app-result";
const MAX_APP_RESULT_BODY: usize = broker::MAX_APP_RESULT + 4096;
const WORKER_CSP: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:; img-src 'self' blob: data:; style-src 'unsafe-inline'; font-src 'self' blob: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
static HUB: OnceLock<Arc<Hub>> = OnceLock::new();
static INIT_DONE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
/// Waits for the background `init_async` to finish (at most 120 s) before handing out the hub.
fn hub() -> Result<&'static Arc<Hub>> {
    let deadline = Instant::now() + std::time::Duration::from_secs(120);
    while !INIT_DONE.load(std::sync::atomic::Ordering::Acquire) && Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    HUB.get().ok_or(error("INTEGRATION_UNAVAILABLE"))
}
/// Runs `init` on a background thread so the window and HTTP server start without waiting for the library scan.
pub fn init_async(data: &Path, papers: &Path) {
    INIT_DONE.store(false, std::sync::atomic::Ordering::Release);
    let (data, papers) = (data.to_path_buf(), papers.to_path_buf());
    std::thread::spawn(move || {
        let result = init(&data, &papers);
        INIT_DONE.store(true, std::sync::atomic::Ordering::Release);
        if let Err(e) = result { crate::store::log_line(&format!("[integration] unavailable ({})", e.code)); }
    });
}

#[derive(Debug)]
pub struct HubError { pub code: &'static str, details: Option<Value> }
type Result<T> = std::result::Result<T, HubError>;
fn error(code: &'static str) -> HubError { HubError { code, details: None } }
impl From<LibraryError> for HubError { fn from(error: LibraryError) -> Self { Self { code: error.code, details: None } } }
impl From<TransportError> for HubError { fn from(error: TransportError) -> Self { Self { code: error.code, details: error.details } } }
impl From<BrokerError> for HubError { fn from(error: BrokerError) -> Self { Self { code: error.code, details: error.details } } }
impl From<crate::codex_runtime::RuntimeError> for HubError {
    fn from(error: crate::codex_runtime::RuntimeError) -> Self { Self { code: error.code, details: None } }
}
fn local_actor() -> Value {
    json!({"scopeId":"local-ui","localAdmin":true,"paperIds":"*","capabilities":CAPABILITIES,
        "expiresAt":transport::now() + 5 * 60 * 1000})
}
fn paper_id(id: &str) -> bool {
    id.len() == 38 && id.starts_with("paper_") && id[6..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn conversation_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 192 && id.as_bytes()[0].is_ascii_alphanumeric()
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

struct Hub {
    library: Arc<IntegrationLibrary>,
    broker: Arc<IntegrationBroker>,
    connections: Arc<IntegrationTransport>,
    runtime: CodexRuntime,
    library_id: String,
    grants: Mutex<HashMap<String, Value>>,
    changes: Arc<Mutex<Changes>>,
    epoch: String,
    conversations: PathBuf,
    worker: Arc<Worker>,
}
struct Changes { revision: u64, library: u64, notes: u64, migration_enabled: bool }
fn note_write(method: &str) -> bool {
    matches!(method, "prt_create_note" | "prt_update_note" | "prt_delete_note" | "prt_create_annotation"
        | "prt_update_annotation" | "prt_delete_annotation" | "prt_undo_operation" | "undo_operation")
}
fn record_change(changes: &Mutex<Changes>, method: &str, result: &Value) {
    let library = matches!(method, "prt_apply_library_change" | "enable_migration" | "assign_legacy");
    let notes = note_write(method);
    if !(library || notes) || matches!(result["status"].as_str(), Some("conflict" | "failed" | "pending")) { return; }
    if let Ok(mut cursor) = changes.lock() {
        cursor.revision += 1;
        if library { cursor.library = cursor.revision; }
        if notes { cursor.notes = cursor.revision; }
        if method == "enable_migration" && result["migrationEnabled"] == true { cursor.migration_enabled = true; }
    }
}
fn record_migration(changes: &Mutex<Changes>, library: &IntegrationLibrary) {
    if changes.lock().is_ok_and(|cursor| cursor.migration_enabled) || !matches!(library.migration_enabled(), Ok(true)) { return; }
    if let Ok(mut cursor) = changes.lock() {
        if cursor.migration_enabled { return; }
        cursor.migration_enabled = true;
        cursor.revision += 1;
        cursor.library = cursor.revision;
    }
}
fn dispatch(library: &IntegrationLibrary, library_id: &str, broker: &IntegrationBroker, method: &str, params: &Value,
    actor: &Value, check: &dyn Fn() -> std::result::Result<(), LibraryError>) -> Result<Value> {
    if method == "prt_get_status" {
        check()?;
        let migration_enabled = library.migration_enabled()?;
        check()?;
        return Ok(json!({"libraryId":library_id,"connected":true,"migrationEnabled":migration_enabled,
            "reader":"desktop","backgroundWithoutWindows":false}));
    }
    if broker::supports(method) { return Ok(broker.call(method, params, actor)?); }
    Ok(library.call_checked(method, params, actor, check)?)
}
fn target(params: &Value) -> Value {
    let mut target = json!({"paperId":params["paperId"]});
    if !params["documentRevision"].is_null() { target["documentRevision"] = params["documentRevision"].clone(); }
    target
}
pub fn init(data: &Path, papers: &Path) -> Result<()> {
    let library = Arc::new(IntegrationLibrary::new(data.to_path_buf(), papers.to_path_buf()));
    let status = library.call("status", &json!({}), &local_actor())?;
    let library_id = status["libraryId"].as_str().ok_or(error("LIBRARY_UNAVAILABLE"))?.to_owned();
    let integration_dir = data.join("codex-integration-v1");
    let changes = Arc::new(Mutex::new(Changes { revision: 0, library: 0, notes: 0, migration_enabled: status["migrationEnabled"] == true }));
    let connections_slot = Arc::new(OnceLock::<std::sync::Weak<IntegrationTransport>>::new());
    let check = {
        let slot = Arc::clone(&connections_slot);
        move |actor: &Value| {
            if actor["localAdmin"] == true { return Ok(()); }
            let connections = slot.get().and_then(std::sync::Weak::upgrade).ok_or(BrokerError::new("connection_unavailable"))?;
            connections.check_actor(actor).map_err(|e| BrokerError::new(e.code))
        }
    };
    let broker = Arc::new(IntegrationBroker::new(integration_dir.join("jobs"), {
        let library = Arc::clone(&library);
        let check = check.clone();
        move |params, actor| library.call_checked("prt_get_paper", &target(params), actor,
            &|| check(actor).map_err(|e| LibraryError::new(e.code))).map_err(|e| BrokerError::new(e.code))
    }, {
        let library = Arc::clone(&library);
        let check = check.clone();
        move |params, actor| library.pin_pdf_checked(&target(params), actor,
            &|| check(actor).map_err(|e| LibraryError::new(e.code))).map_err(|e| BrokerError::new(e.code))
    }, check)?);
    let command = std::env::current_exe().ok().and_then(|path| path.to_str().map(str::to_owned)).ok_or(error("BRIDGE_UNAVAILABLE"))?;
    let connections = IntegrationTransport::start(&library_id, &command, {
        let library = Arc::clone(&library);
        let library_id = library_id.clone();
        let broker = Arc::clone(&broker);
        let changes = Arc::clone(&changes);
        move |method, params, actor, check| {
            check()?;
            let result = dispatch(&library, &library_id, &broker, method, params, actor,
                &|| check().map_err(|e| LibraryError::new(e.code)));
            if actor["internal"] == true && actor["paperIds"] == "*"
                && (matches!(method, "prt_list_notes" | "prt_list_annotations") || note_write(method)) {
                record_migration(&changes, &library);
            }
            let result = result.map_err(|e| TransportError { code: e.code, details: e.details })?;
            record_change(&changes, method, &result);
            check()?;
            Ok(result)
        }
    })?;
    connections_slot.set(Arc::downgrade(&connections)).map_err(|_| error("INTEGRATION_ALREADY_STARTED"))?;
    let worker = Worker::start(Arc::clone(&broker))?;
    let runtime = CodexRuntime::new(integration_dir.join("conversations"), integration_dir.join("runtime-work"), Value::Null);
    HUB.set(Arc::new(Hub { library, broker, connections, runtime, library_id, grants: Mutex::new(HashMap::new()),
        conversations: integration_dir.join("conversation-settings"), worker, changes, epoch: transport::random_hex(16)? }))
        .map_err(|_| error("INTEGRATION_ALREADY_STARTED"))
}
pub fn local_call(method: &str, params: &Value) -> Result<Value> {
    let hub = hub()?;
    let result = dispatch(&hub.library, &hub.library_id, &hub.broker, method, params, &local_actor(), &|| Ok(()))?;
    record_change(&hub.changes, method, &result);
    Ok(result)
}
pub fn legacy_notes(params: &Value) -> Result<Value> {
    let hub = hub()?;
    Ok(hub.library.legacy_notes(params, &local_actor())?)
}
/// `/api/pdf` 用：返回已校验、已打开的 PDF 句柄与总长度，按 Range 直接读磁盘。
pub fn open_pdf(params: &Value) -> Result<(std::fs::File, u64)> {
    let hub = hub()?;
    Ok(hub.library.open_pdf(params, &local_actor(), &|| Ok(()))?)
}
pub fn import_pdf(destination: &str, bytes: &[u8], operation_id: &str) -> Result<Value> {
    let hub = hub()?;
    let result = hub.library.import_pdf(destination, bytes, operation_id, &local_actor())?;
    record_change(&hub.changes, "prt_apply_library_change", &result);
    Ok(result)
}
pub fn worker_url() -> Option<String> { hub().ok()?.worker.bootstrap()["url"].as_str().map(str::to_owned) }
pub fn worker_unhealthy() -> bool {
    HUB.get().is_some_and(|hub| hub.worker.lease.lock().is_ok_and(|lease| lease.unhealthy(Instant::now(), transport::now())))
}
pub fn worker_closed() {
    if let Some(hub) = HUB.get() { let _ = hub.worker.replace_lease(); }
}
pub fn shutdown() {
    crate::verre_panel::shutdown();
    if let Some(hub) = HUB.get() { hub.runtime.close(); }
}
pub fn is_route(path: &str) -> bool { path.starts_with("/api/integration/") || path == "/api/codex/call" }
/// Request body limit for an integration route; app-tool results may carry up to 1 MiB.
pub fn body_limit(path: &str) -> usize {
    if path == "/api/codex/call" { MAX_CODEX_BODY } else if path == APP_RESULT_ROUTE { MAX_APP_RESULT_BODY } else { MAX_BODY }
}
pub fn matching_origin(request: &Request, host: &str) -> bool {
    let expected = format!("http://{host}");
    request.headers().iter().all(|header| {
        if header.field.equiv("Origin") { return header.value.as_str() == expected; }
        if header.field.equiv("Referer") {
            return url::Url::parse(header.value.as_str()).is_ok_and(|url| url.origin().ascii_serialization() == expected);
        }
        true
    })
}
fn send_error(request: Request, failure: HubError) {
    let code = failure.code.to_ascii_lowercase();
    let status = if code == "method_not_allowed" { 405 } else if code == "payload_too_large" { 413 }
        else if code.contains("conflict") || code.contains("changed") || code.contains("stale") || code.contains("busy") { 409 }
        else if code.contains("denied") || code.contains("expired") || code.contains("revoked") { 403 }
        else if code == "not_found" { 404 } else { 400 };
    server::send_json(request, status, &json!({"error":{"code":failure.code,"message":failure.code}}));
}
pub fn route(request: Request, path: &str, body: &[u8]) {
    let result = (|| {
        if request.method() != &Method::Post { return Err(error("METHOD_NOT_ALLOWED")); }
        if body.len() > body_limit(path) { return Err(error("PAYLOAD_TOO_LARGE")); }
        let len = body.len();
        let body: Value = serde_json::from_slice(body).map_err(|_| error("INVALID_ARGUMENT"))?;
        if !body.is_object() { return Err(error("INVALID_ARGUMENT")); }
        // Opening Verre does not depend on the background library scan.
        if path == "/api/integration/verre-panel" {
            let port = request.headers().iter().find(|header| header.field.equiv("Host"))
                .and_then(|header| header.value.as_str().rsplit_once(':'))
                .and_then(|(_, port)| port.parse::<u16>().ok()).ok_or(error("INVALID_ARGUMENT"))?;
            return Ok(json!({ "url": crate::verre_panel::start(port).map_err(error)? }));
        }
        if path == "/api/integration/verre-source" { return crate::verre_panel::source(&body).map_err(error); }
        if path == "/api/integration/verre-document" {
            let paper = local_call("prt_get_paper", &body)?;
            let rel = paper["path"].as_str().ok_or(error("NOT_FOUND"))?;
            let file = crate::util::safe_join(&crate::util::dirs().papers, rel).ok_or(error("NOT_FOUND"))?;
            return Ok(json!({ "path": file }));
        }
        let hub = hub()?;
        match path {
            "/api/integration/call" => {
                let (method, params) = command(&body)?;
                if !ADMIN.contains(&method) && !method.starts_with("prt_") { return Err(error("INVALID_METHOD")); }
                local_call(method, params)
            }
            "/api/integration/window/poll" => {
                let mut result = hub.broker.window_poll(&body)?;
                let seen = &body["seenChange"];
                let changes = hub.changes.lock().map_err(|_| error("INTEGRATION_UNAVAILABLE"))?;
                let prior = seen["revision"].as_u64().filter(|revision| seen["epoch"] == hub.epoch && *revision <= changes.revision);
                let changed = if prior == Some(changes.revision) { Value::Null }
                    else { json!({"epoch":hub.epoch,"revision":changes.revision,
                        "library":prior.map_or(true, |revision| revision < changes.library),
                        "notes":prior.map_or(true, |revision| revision < changes.notes)}) };
                result["changed"] = changed;
                Ok(result)
            }
            "/api/integration/window/authorize" => Ok(hub.broker.window_authorize(&body)?),
            "/api/integration/window/ack" => Ok(hub.broker.window_ack(&body)?),
            APP_RESULT_ROUTE => Ok(hub.broker.window_app_result(&body)?),
            "/api/integration/worker/bootstrap" => Ok(hub.worker.bootstrap()),
            "/api/integration/conversation" => hub.conversation(&body),
            "/api/integration/connections/pair" => {
                if let Some(papers) = body["paperIds"].as_array() {
                    for paper in papers { hub.library.call("prt_get_paper", &json!({"paperId":paper}), &local_actor())?; }
                }
                Ok(hub.connections.pair(&body)?)
            }
            "/api/integration/connections/list" => Ok(hub.connections.list()),
            "/api/integration/connections/revoke" => Ok(hub.connections.revoke(&body)?),
            "/api/codex/call" => {
                let (method, params) = command(&body)?;
                if len > MAX_BODY && !(matches!(method, "start" | "resume") && params["images"].as_array().is_some_and(|images| !images.is_empty())) {
                    return Err(error("PAYLOAD_TOO_LARGE"));
                }
                hub.runtime_call(method, params)
            }
            _ => Err(error("NOT_FOUND")),
        }
    })();
    match result { Ok(value) => server::send_json(request, 200, &value), Err(error) => send_error(request, error) }
}
fn command(body: &Value) -> Result<(&str, &Value)> {
    let method = body["method"].as_str().ok_or(error("INVALID_ARGUMENT"))?;
    let params = &body["params"];
    if !params.is_object() { return Err(error("INVALID_ARGUMENT")); }
    Ok((method, params))
}
impl Hub {
    fn conversation_path(&self, id: &str) -> PathBuf {
        self.conversations.join(format!("{:x}.json", Sha256::digest(id.as_bytes())))
    }
    fn conversation_settings(&self, id: &str) -> Result<Value> {
        let path = self.conversation_path(id);
        match transport::read_json(&path, 32 * 1024) {
            Ok(mut value) if value["conversationId"] == id && value["revision"].as_u64().is_some()
                && matches!(value["provider"].as_str(), Some("local" | "codex"))
                && (value.get("accessMode").is_none() || matches!(value["accessMode"].as_str(), Some("read-only" | "full")))
                && value["model"].is_string()
                && (value["paperIds"] == "*" || Self::scope_papers(&value["paperIds"]).is_ok())
                && (value.get("scopePaperIds").is_none() || value["paperIds"] == "*" && Self::scope_papers(&value["scopePaperIds"]).is_ok()) => {
                    if value.get("accessMode").is_none() { value["accessMode"] = json!("read-only"); }
                    Ok(value)
                }
            Ok(_) => Err(error("STORE_INVALID")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // A new conversation starts with the last connection, model and permission the user chose.
                // The permission is offered even while the connection is local, so switching that new
                // conversation to Codex shows the remembered choice; configure stores read-only for local.
                let (provider, model, access) = self.preferred_connection();
                let papers = if provider == "codex" { json!("*") } else { json!([]) };
                Ok(json!({"conversationId":id,"provider":provider,"model":model,"paperIds":papers,"revision":0,"accessMode":access}))
            }
            Err(_) => Err(error("STORE_IO_ERROR")),
        }
    }
    fn conversation(&self, body: &Value) -> Result<Value> {
        let id = body["conversationId"].as_str().filter(|value| conversation_id(value)).ok_or(error("INVALID_ARGUMENT"))?;
        let _guard = self.grants.lock().map_err(|_| error("INTEGRATION_UNAVAILABLE"))?;
        let current = self.conversation_settings(id)?;
        match body["action"].as_str() {
            Some("get") => return Ok(current),
            Some("configure") => {}
            _ => return Err(error("INVALID_ARGUMENT")),
        }
        let latest = self.runtime.call("events", json!({"conversationId":id}))?;
        if latest["deleted"] == true { return Err(error("CONVERSATION_DELETED")); }
        if matches!(latest["run"]["status"].as_str(), Some("queued" | "starting" | "running" | "cancelling")) {
            return Err(error("CONVERSATION_BUSY"));
        }
        let revision = current["revision"].as_u64().unwrap_or_default();
        if body["expectedRevision"].as_u64() != Some(revision) { return Err(error("REVISION_CONFLICT")); }
        let provider = body["provider"].as_str().filter(|value| matches!(*value, "local" | "codex")).ok_or(error("INVALID_ARGUMENT"))?;
        let access_mode = match body.get("accessMode") {
            Some(mode) => mode.as_str().filter(|mode| matches!(*mode, "read-only" | "full")).ok_or(error("INVALID_ARGUMENT"))?,
            None => current["accessMode"].as_str().ok_or(error("STORE_INVALID"))?,
        };
        let model = body["model"].as_str().unwrap_or_default();
        if !model.is_empty() && !conversation_id(model) { return Err(error("INVALID_ARGUMENT")); }
        let scope = if provider == "codex" && body["paperIds"] == "*" { json!("*") }
            else if provider == "local" && body["paperIds"].is_null() { json!([]) }
            else { json!(Self::scope_papers(&body["paperIds"])?) };
        let has_run = latest["run"].is_object();
        let promotion = has_run && current["provider"] == "codex" && provider == "codex"
            && current["paperIds"].is_array() && scope == "*";
        if promotion && (latest["scope"]["libraryId"] != self.library_id || latest["scope"]["paperIds"] != current["paperIds"]) {
            return Err(error("CONVERSATION_SCOPE_CHANGED"));
        }
        let preserve_local_scope = provider == "local" && scope.as_array().is_some_and(Vec::is_empty) && has_run;
        if has_run && !promotion && !preserve_local_scope && current["paperIds"] != scope {
            return Err(error("CONVERSATION_SCOPE_CHANGED"));
        }
        if let Some(papers) = scope.as_array() {
            for paper in papers { self.library.call("prt_get_paper", &json!({"paperId":paper}), &local_actor())?; }
        }
        let saved_papers = if preserve_local_scope { current["paperIds"].clone() } else { scope };
        let mut next = json!({"conversationId":id,"provider":provider,"model":model,"paperIds":saved_papers,
            "accessMode":if provider == "codex" { access_mode } else { "read-only" },
            "revision":revision.checked_add(1).ok_or(error("STORE_INVALID"))?});
        if promotion { next["scopePaperIds"] = current["paperIds"].clone(); }
        else if next["paperIds"] == "*" && current["scopePaperIds"].is_array() { next["scopePaperIds"] = current["scopePaperIds"].clone(); }
        std::fs::create_dir_all(&self.conversations).map_err(|_| error("STORE_IO_ERROR"))?;
        transport::atomic_json(&self.conversation_path(id), &next).map_err(|_| error("STORE_IO_ERROR"))?;
        // Explicit choices persist as the default for later conversations (all windows).
        if body["remember"] != false {
            let model = if provider == "codex" { model } else { "" };
            // The permission mode is remembered too: without it every new conversation dropped
            // back to read-only, which reads as "full access reverted by itself". Choosing the
            // original model connection keeps the remembered Codex permission for later.
            let access = if provider == "codex" { access_mode.to_owned() } else { self.preferred_connection().2 };
            let _ = transport::atomic_json(&self.conversations.join("default-connection.json"),
                &json!({"provider":provider,"model":model,"accessMode":access}));
        }
        Ok(next)
    }
    fn preferred_connection(&self) -> (String, String, String) {
        match transport::read_json(&self.conversations.join("default-connection.json"), 4096) {
            Ok(value) => {
                let provider = value["provider"].as_str().filter(|p| matches!(*p, "local" | "codex")).unwrap_or("local");
                let model = value["model"].as_str().filter(|m| provider == "codex" && (m.is_empty() || conversation_id(m))).unwrap_or("");
                let access = value["accessMode"].as_str().filter(|m| matches!(*m, "read-only" | "full")).unwrap_or("read-only");
                (provider.to_owned(), model.to_owned(), access.to_owned())
            }
            Err(_) => ("local".to_owned(), String::new(), "read-only".to_owned()),
        }
    }
    fn scope_papers(value: &Value) -> Result<Vec<&str>> {
        let requested = value.as_array().filter(|papers| papers.len() <= 100).ok_or(error("INVALID_SCOPE"))?;
        let mut papers = Vec::with_capacity(requested.len());
        for value in requested {
            let paper = value.as_str().filter(|paper| paper_id(paper)).ok_or(error("INVALID_SCOPE"))?;
            papers.push(paper);
        }
        papers.sort_unstable();
        papers.dedup();
        Ok(papers)
    }
    fn runtime_call(&self, method: &str, params: &Value) -> Result<Value> {
        if !matches!(method, "start" | "resume" | "delete") { return Ok(self.runtime.call(method, params.clone())?); }
        let conversation = params["conversationId"].as_str().filter(|value| conversation_id(value)).ok_or(error("INVALID_ARGUMENT"))?;
        let mut grants = self.grants.lock().map_err(|_| error("INTEGRATION_UNAVAILABLE"))?;
        if method == "delete" {
            let deleted = self.runtime.call(method, params.clone())?;
            if let Some(grant) = grants.remove(conversation) {
                let _ = self.connections.revoke(&json!({"connectionId":grant["connectionId"]}));
            }
            return Ok(deleted);
        }
        let settings = self.conversation_settings(conversation)?;
        if settings["provider"] != "codex" { return Err(error("PROVIDER_CONFLICT")); }
        if params.get("accessMode").is_some_and(|mode| mode != &settings["accessMode"]) { return Err(error("PERMISSION_DENIED")); }
        let latest = self.runtime.call("events", json!({"conversationId":conversation}))?;
        if latest["deleted"] == true { return Err(error("CONVERSATION_DELETED")); }
        let context = &params["context"];
        if context["libraryId"] != self.library_id { return Err(error("INVALID_SCOPE")); }
        let scope = if context["paperIds"] == "*" { json!("*") } else { json!(Self::scope_papers(&context["paperIds"])?) };
        let prior_scope = &settings["scopePaperIds"];
        let replay_scope_only = settings["paperIds"] == "*" && prior_scope.is_array() && scope == *prior_scope;
        if !replay_scope_only && settings["paperIds"] != scope { return Err(error("CONVERSATION_SCOPE_CHANGED")); }
        let mut scoped = params.clone();
        scoped["accessMode"] = settings["accessMode"].clone();
        scoped["context"] = json!({"libraryId":self.library_id,"paperIds":scope,"windowId":context["windowId"]});
        scoped["allowScopeExpansion"] = json!(scope == "*" && prior_scope.is_array());
        scoped["replayScopeOnly"] = json!(replay_scope_only);
        if settings["model"].as_str().is_some_and(|model| !model.is_empty()) {
            if !params["model"].is_null() && params["model"] != settings["model"] { return Err(error("PROVIDER_CONFLICT")); }
            scoped["model"] = settings["model"].clone();
        } else {
            scoped.as_object_mut().ok_or(error("INVALID_ARGUMENT"))?.remove("model");
        }
        if replay_scope_only || matches!(latest["run"]["status"].as_str(), Some("queued" | "starting" | "running" | "cancelling")) {
            return Ok(self.runtime.call(method, scoped)?);
        }
        let mut new_grant = false;
        let grant = if let Some(existing) = grants.get(conversation).filter(|grant| grant["paperIds"] == scope && grant["windowId"] == context["windowId"]
            && grant["expiresAt"].as_u64().unwrap_or_default() > transport::now() + 60_000) {
            existing.clone()
        } else {
            if let Some(papers) = scope.as_array() {
                for paper in papers { self.library.call("prt_get_paper", &json!({"paperId":paper}), &local_actor())?; }
            }
            if let Some(old) = grants.remove(conversation) {
                let _ = self.connections.revoke(&json!({"connectionId":old["connectionId"]}));
            }
            new_grant = true;
            let capabilities = if scope == "*" { CAPABILITIES } else { TASK_CAPABILITIES };
            let mut grant = self.connections.pair_internal(&json!({"conversationId":conversation,"paperIds":scope,"scopePaperIds":prior_scope,"capabilities":capabilities,
                "windowId":context["windowId"],"expiresAt":transport::now() + 12 * 60 * 60 * 1000}))?;
            grant["windowId"] = context["windowId"].clone();
            grant
        };
        let mut bridge_env = json!({});
        if let Some(settings) = std::env::var_os("PRT_INTEGRATION_SETTINGS_DIR").and_then(|path| path.into_string().ok()) {
            bridge_env["PRT_INTEGRATION_SETTINGS_DIR"] = json!(settings);
        }
        let outcome = (|| {
            self.runtime.set_bridge_config(conversation, json!({"command":grant["command"],"args":grant["args"],"env":bridge_env}))?;
            Ok(self.runtime.call(method, scoped)?)
        })();
        if new_grant {
            if outcome.is_ok() { grants.insert(conversation.to_owned(), grant); }
            else {
                let _ = self.connections.revoke(&json!({"connectionId":grant["connectionId"]}));
            }
        }
        outcome
    }
}

struct Worker {
    port: u16,
    lease: Mutex<WorkerLease>,
    broker: Arc<IntegrationBroker>,
}
struct WorkerLease {
    id: String,
    token: String,
    opened: Instant,
    last_poll: Option<Instant>,
    deadline: Option<u64>,
}
impl WorkerLease {
    fn new() -> Result<Self> {
        Ok(Self { id: format!("worker_{}", transport::random_hex(16)?), token: transport::random_hex(32)?,
            opened: Instant::now(), last_poll: None, deadline: None })
    }
    fn unhealthy(&self, now: Instant, clock_ms: u64) -> bool {
        let pulse_expired = self.last_poll.map_or_else(|| now.duration_since(self.opened) > Duration::from_secs(20),
            |seen| now.duration_since(seen) > Duration::from_secs(12));
        pulse_expired || self.deadline.is_some_and(|deadline| clock_ms > deadline.saturating_add(8000))
    }
}
impl Worker {
    fn start(broker: Arc<IntegrationBroker>) -> Result<Arc<Self>> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| error("WORKER_UNAVAILABLE"))?;
        let port = listener.local_addr().map_err(|_| error("WORKER_UNAVAILABLE"))?.port();
        let server = Server::from_listener(listener, None).map_err(|_| error("WORKER_UNAVAILABLE"))?;
        let worker = Arc::new(Self { port, lease: Mutex::new(WorkerLease::new()?), broker });
        let listener_worker = Arc::clone(&worker);
        thread::Builder::new().name("prt-pdf-worker".into()).spawn(move || {
            for request in server.incoming_requests() { listener_worker.handle(request); }
        }).map_err(|_| error("WORKER_UNAVAILABLE"))?;
        Ok(worker)
    }
    fn bootstrap(&self) -> Value {
        let Ok(lease) = self.lease.lock() else { return Value::Null; };
        let url = format!("http://127.0.0.1:{}/integration-worker.html#token={}&workerId={}", self.port, lease.token, lease.id);
        json!({"url":url,"workerId":lease.id,"native":true})
    }
    fn replace_lease(&self) -> Result<()> {
        let mut lease = self.lease.lock().map_err(|_| error("WORKER_UNAVAILABLE"))?;
        self.broker.worker_gone(&lease.id);
        *lease = WorkerLease::new()?;
        Ok(())
    }
    fn handle(&self, mut request: Request) {
        let host = format!("127.0.0.1:{}", self.port);
        let actual = request.headers().iter().find(|h| h.field.equiv("Host")).map(|h| h.value.as_str());
        if actual != Some(host.as_str()) || !matching_origin(&request, &host) {
            return send_error(request, error("PERMISSION_DENIED"));
        }
        let target = request.url().to_owned();
        let (path, query) = util::split_target(&target);
        let method = request.method().clone();
        if path.starts_with("/api/") {
            let supplied = request.headers().iter().find(|h| h.field.equiv("X-PRT-Worker")).map(|h| h.value.as_bytes()).unwrap_or_default();
            let worker_id = self.lease.lock().ok().and_then(|lease| {
                (supplied.len() == lease.token.len() && supplied.iter().zip(lease.token.as_bytes())
                    .fold(0u8, |diff, (a,b)| diff | (a ^ b)) == 0).then(|| lease.id.clone())
            });
            let Some(worker_id) = worker_id else { return send_error(request, error("PERMISSION_DENIED")); };
            if path == "/api/integration/worker/pdf" && matches!(method, Method::Get | Method::Head) {
                let worker = util::query_get(query, "workerId").unwrap_or_default();
                let ticket = util::query_get(query, "ticket").unwrap_or_default();
                if worker != worker_id { return send_error(request, error("PERMISSION_DENIED")); }
                let result = self.broker.worker_range(&worker, &ticket);
                return match result { Ok(bytes) => pdf(request, method == Method::Head, bytes),
                    Err(error) => send_error(request, error.into()) };
            }
            if !matches!(path, "/api/integration/worker/poll" | "/api/integration/worker/ack") {
                return send_error(request, error("NOT_FOUND"));
            }
            if method != Method::Post { return send_error(request, error("METHOD_NOT_ALLOWED")); }
            let body = match server::read_body(&mut request, 6 * 1024 * 1024) {
                Ok(bytes) => bytes,
                Err(()) => return send_error(request, error("PAYLOAD_TOO_LARGE")),
            };
            let value: Value = match serde_json::from_slice(&body) {
                Ok(value) => value,
                Err(_) => return send_error(request, error("INVALID_ARGUMENT")),
            };
            if value["workerId"] != worker_id { return send_error(request, error("PERMISSION_DENIED")); }
            let poll = path.ends_with("/poll");
            if poll {
                let Ok(mut lease) = self.lease.lock() else { return send_error(request, error("WORKER_UNAVAILABLE")); };
                if lease.id != worker_id { return send_error(request, error("PERMISSION_DENIED")); }
                lease.last_poll = Some(Instant::now());
            }
            let result = if poll { self.broker.worker_poll(&value) } else { self.broker.worker_ack(&value) };
            if let Ok(answer) = &result {
                if let Ok(mut lease) = self.lease.lock() {
                    if lease.id == worker_id {
                        if !poll { lease.deadline = None; }
                        else if let Some(deadline) = answer["job"]["deadlineAt"].as_u64() { lease.deadline = Some(deadline); }
                    }
                }
            }
            return match result { Ok(value) => server::send_json(request, 200, &value), Err(error) => send_error(request, error.into()) };
        }
        if method != Method::Get { return send_error(request, error("METHOD_NOT_ALLOWED")); }
        let key = path.strip_prefix('/').unwrap_or_default();
        let allowed = matches!(key, "integration-worker.html" | "js/integration-worker.js" | "js/pdfview.js"
            | "js/pdf-image-budget.js" | "js/pdf-worker.js" | "js/pdf-map-compat.js" | "js/pdf-lifecycle.js"
            | "js/i18n.js" | "js/util.js" | "js/reading-context.js" | "js/selection-reading-order.js" | "js/pdf-reading-theme.js"
            | "js/paper-titles.js" | "js/paper-access.js" | "js/task-deadline.js" | "js/paper-target.js"
            | "js/languages.js" | "js/locales/en.js" | "js/locales/de.js" | "js/locales/fil.js"
            | "vendor/page-flip.module.js" | "vendor/pdf.min.mjs" | "vendor/pdf.worker.min.mjs")
            || ["vendor/cmaps/", "vendor/standard_fonts/", "vendor/wasm/"].iter().any(|prefix|
                key.strip_prefix(prefix).is_some_and(|name| !name.is_empty() && name.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) && !name.starts_with('.')));
        let Some(asset) = allowed.then(|| assets::get(key)).flatten() else { return send_error(request, error("NOT_FOUND")); };
        let extension = util::extname(key);
        let mime = if extension == ".wasm" { "application/wasm" } else { util::mime_of(&extension) };
        server::send_raw(request, 200, Some(mime), asset.data.into_owned(), &[
            ("Cache-Control","no-store"), ("Content-Security-Policy",WORKER_CSP), ("Referrer-Policy","no-referrer"),
            ("Cross-Origin-Resource-Policy","same-origin"), ("X-Content-Type-Options","nosniff")]);
    }
}
struct RangeReader { bytes: Arc<Vec<u8>>, position: usize, limit: usize }
impl std::io::Read for RangeReader {
    fn read(&mut self, target: &mut [u8]) -> std::io::Result<usize> {
        let bytes = &self.bytes[self.position..self.limit];
        let size = bytes.len().min(target.len());
        target[..size].copy_from_slice(&bytes[..size]);
        self.position += size;
        Ok(size)
    }
}
fn pdf(request: Request, head: bool, bytes: Arc<Vec<u8>>) {
    let len = bytes.len();
    let range = request.headers().iter().find(|h| h.field.equiv("Range")).map(|h| h.value.as_str());
    let parsed = range.and_then(|range| {
        let (first, last) = range.strip_prefix("bytes=")?.split_once('-')?;
        let start = first.parse::<usize>().ok()?;
        let end = if last.is_empty() { len } else { last.parse::<usize>().ok()?.checked_add(1)? };
        (start < end && end <= len).then_some((start,end))
    });
    if range.is_some() && parsed.is_none() {
        return server::send_raw(request, 416, None, Vec::new(), &[("Content-Range", &format!("bytes */{len}"))]);
    }
    let (start, end) = parsed.unwrap_or((0,len));
    let mut extra = vec![("Accept-Ranges","bytes"),("Cache-Control","no-store"),("Cross-Origin-Resource-Policy","same-origin"),
        ("X-Content-Type-Options","nosniff")];
    let content_range;
    if parsed.is_some() {
        content_range = format!("bytes {start}-{}/{len}", end - 1);
        extra.push(("Content-Range", &content_range));
    }
    let status = if parsed.is_some() { 206 } else { 200 };
    server::send_reader(request, status, "application/pdf", &extra,
        RangeReader { bytes, position: start, limit: if head { start } else { end } }, end - start);
}
