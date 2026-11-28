use crate::integration_transport::{atomic_json, now, random_hex, read_json, tool_definitions};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

const WINDOW_TTL: u64 = 7_000;
const COMMAND_TTL: u64 = 8_000;
const JOB_TTL: u64 = 45_000;
const RETENTION: u64 = 24 * 60 * 60 * 1000;
const MAX_JOB_FILES: usize = 256;
const MAX_JOB_STORE_BYTES: u64 = 128 * 1024 * 1024;
const JOB_RESERVATION: usize = 7 * 1024 * 1024;
const APP_QUEUE: usize = 8;
const APP_TIMEOUT: u64 = 45_000;
const APP_TIMEOUT_SLOW: u64 = 90_000;
pub const MAX_APP_RESULT: usize = 1024 * 1024;
/// Tools executed by a live prt window with its existing frontend code.
pub const APP_TOOLS: &[&str] = &["prt_search_web", "prt_discover_papers", "prt_search_library_text", "prt_search_in_paper", "prt_read_pages",
    "prt_get_outline", "prt_get_selection", "prt_read_memory", "prt_list_folders", "prt_create_folder", "prt_move_paper"];

#[derive(Debug)]
pub struct BrokerError {
    pub code: &'static str,
    pub details: Option<Value>,
}
impl BrokerError {
    pub fn new(code: &'static str) -> Self { Self { code, details: None } }
    fn hint(code: &'static str, message: String) -> Self { Self { code, details: Some(json!({"message":message})) } }
}

/// Error codes reported by a window are interned so they can be relayed unchanged; the set is bounded.
fn intern(code: &str) -> &'static str {
    static CODES: std::sync::OnceLock<Mutex<Vec<&'static str>>> = std::sync::OnceLock::new();
    let mut codes = CODES.get_or_init(|| Mutex::new(Vec::new())).lock().unwrap();
    if let Some(found) = codes.iter().find(|known| **known == code) { return found; }
    if codes.len() >= 256 { return "app_tool_failed"; }
    let leaked: &'static str = Box::leak(code.to_owned().into_boxed_str());
    codes.push(leaked);
    leaked
}

type Result<T> = std::result::Result<T, BrokerError>;
type Paper = dyn Fn(&Value, &Value) -> Result<Value> + Send + Sync;
type Pin = dyn Fn(&Value, &Value) -> Result<Vec<u8>> + Send + Sync;
type Check = dyn Fn(&Value) -> Result<()> + Send + Sync;

pub fn supports(method: &str) -> bool {
    APP_TOOLS.contains(&method) || matches!(method, "prt_get_context" | "prt_open_paper" | "prt_navigate" | "prt_locate_quote" |
        "prt_read_page_text" | "prt_render_page_image" | "prt_resolve_evidence" | "prt_get_job" | "prt_cancel_job")
}

/// Validates app-tool arguments against the shared catalog (same field types as the MCP schema).
fn app_arguments(method: &str, params: &Value) -> Result<(&'static str, Value)> {
    let definition = tool_definitions().iter().find(|tool| tool[0] == method).ok_or_else(|| BrokerError::new("unsupported_tool"))?;
    let capability = match definition[2].as_str() { Some("library:write") => "library:write", _ => "read" };
    let fields = definition[3].as_object().ok_or_else(|| BrokerError::new("unsupported_tool"))?;
    let bad = |field: &str| BrokerError { code: "invalid_arguments", details: Some(json!({"field":field,"message":format!("Invalid or missing argument \"{field}\" for {method}.")})) };
    let input = params.as_object().ok_or_else(|| bad("arguments"))?;
    if let Some(key) = input.keys().find(|key| !fields.contains_key(*key)) { return Err(bad(key)); }
    let mut args = serde_json::Map::new();
    for (key, spec) in fields {
        let spec = spec.as_str().unwrap_or_default();
        let value = &params[key.as_str()];
        if value.is_null() { if spec.ends_with('!') { return Err(bad(key)); } continue; }
        let ok = match spec.trim_end_matches('!') {
            "id" => id(value),
            "int" => page(value),
            "bool" => value.is_boolean(),
            "strings" => value.as_array().is_some_and(|items| items.len() <= 8 && items.iter().all(|item| item.as_str().is_some_and(|s| (1..=400).contains(&s.chars().count())))),
            _ => value.as_str().is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 4096 && match key.as_str() {
                "mode" => matches!(s, "auto" | "known" | "topic"),
                "scope" => matches!(s, "all" | "folder"),
                _ => true,
            }),
        };
        if !ok { return Err(bad(key)); }
        args.insert(key.clone(), value.clone());
    }
    let mut args = Value::Object(args);
    if method == "prt_read_pages" {
        let from = args["fromPage"].as_u64().unwrap_or(1);
        if let Some(to) = args["toPage"].as_u64() {
            if to < from || to - from >= 12 {
                return Err(BrokerError { code: "invalid_arguments", details: Some(json!({"field":"toPage","message":"toPage must be >= fromPage and at most 11 pages after it (12 pages per call)."})) });
            }
        }
        if args["maxChars"].as_u64().is_some_and(|n| n > 60_000) { args["maxChars"] = json!(60_000); }
    }
    if method == "prt_search_web" && args["limit"].as_u64().is_some_and(|n| n > 20) { args["limit"] = json!(20); }
    if method == "prt_search_library_text" && args["scope"] == "folder" && args["folder"].is_null() { return Err(bad("folder")); }
    Ok((capability, args))
}

fn id(value: &Value) -> bool {
    value.as_str().is_some_and(|v| !v.is_empty() && v.len() <= 128 && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
}
fn new_id(prefix: &str) -> Result<String> {
    Ok(format!("{prefix}_{}", random_hex(16).map_err(|err| BrokerError::new(err.code))?))
}
fn page(value: &Value) -> bool { value.as_u64().is_some_and(|v| (1..=1_000_000).contains(&v)) }
fn revision(value: &Value) -> bool { id(value) || value.as_u64().is_some_and(|n| n <= (1 << 53) - 1) }
fn permitted(actor: &Value, paper: &Value) -> bool {
    paper.is_null() || actor["localAdmin"] == true || actor["paperIds"] == "*" || actor["paperIds"].as_array().is_some_and(|ids| ids.contains(paper))
}
fn same_view(a: &Value, b: &Value) -> bool {
    ["windowId", "tabId", "paperId", "documentRevision", "viewRevision", "pdfPage", "selection"].iter().all(|key| a[*key] == b[*key])
}
fn selection(value: &Value) -> Result<Value> {
    let selected = &value["selection"];
    if selected.is_null() { return Ok(Value::Null); }
    let bad = || BrokerError::new("invalid_context");
    if value["paperId"].is_null() || value["documentRevision"].is_null() || !page(&selected["pdfPage"]) ||
        !selected["text"].as_str().is_some_and(|text| !text.trim().is_empty() && text.len() <= 8192) { return Err(bad()); }
    let mut result = json!({"text":selected["text"],"pdfPage":selected["pdfPage"]});
    if !selected["rects"].is_null() {
        let rects = selected["rects"].as_array().filter(|rows| rows.len() <= 128).ok_or_else(bad)?;
        let mut clean = Vec::new();
        for row in rects {
            let number = |key: &str| row[key].as_f64().filter(|value| (0.0..=1.0).contains(value)).ok_or_else(bad);
            let (x, y, w, h) = (number("x")?, number("y")?, number("w")?, number("h")?);
            if w == 0.0 || h == 0.0 || x + w > 1.000001 || y + h > 1.000001 { return Err(bad()); }
            clean.push(json!({"x":x,"y":y,"w":w,"h":h}));
        }
        result["rects"] = json!(clean);
    }
    Ok(result)
}
fn context(value: &Value) -> Result<Value> {
    if !id(&value["windowId"]) || !revision(&value["viewRevision"]) ||
        !["tabId", "paperId", "documentRevision"].iter().all(|key| value[*key].is_null() || id(&value[*key])) ||
        !(value["pdfPage"].is_null() || value["pdfPage"] == 0 || page(&value["pdfPage"])) {
        return Err(BrokerError::new("invalid_context"));
    }
    Ok(json!({ "windowId":value["windowId"], "tabId":value["tabId"], "paperId":value["paperId"],
        "documentRevision":value["documentRevision"],"viewRevision":value["viewRevision"], "pdfPage":value["pdfPage"],
        "selection":selection(value)?, "focused":value["focused"]==true,"updatedAt":now() }))
}
fn fresh(view: &Value) -> bool { view["updatedAt"].as_u64().unwrap_or_default() + WINDOW_TTL > now() }
fn job_id(value: &str) -> bool {
    value.len() == 36 && value.strip_prefix("job_").is_some_and(|hex| hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}
fn retained(metadata: &std::fs::Metadata) -> std::io::Result<bool> {
    let modified = metadata.modified()?.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    Ok(modified.saturating_add(RETENTION) > now())
}

struct Command {
    wire: Value,
    expected: Value,
    actor: Value,
    result: Option<Value>,
    dispatched: bool,
    deadline: u64,
}

struct AppCall {
    id: String,
    tool: String,
    args: Value,
    actor: Value,
    capability: &'static str,
    deadline: u64,
    access: Value,
    dispatched: bool,
    outcome: Option<Value>,
}
impl AppCall {
    fn wire(&self) -> Value {
        json!({"callId":self.id,"tool":self.tool,"args":self.args,"deadlineAt":self.deadline,"access":self.access})
    }
}

struct Job {
    id: String,
    method: &'static str,
    params: Value,
    actor: Value,
    created: u64,
    deadline: u64,
    worker_id: Option<String>,
    ticket: Option<String>,
    bytes: Option<Arc<Vec<u8>>>,
    result: Option<Value>,
    acknowledging: bool,
    waiting: bool,
}
impl Job {
    fn record(&self) -> Value {
        json!({"jobId":self.id,"paperId":self.params["paperId"],"documentRevision":self.params["documentRevision"],
            "pdfPage":self.params["pdfPage"],"scopeId":self.actor["scopeId"],"createdAt":self.created,"outcome":self.result})
    }
    fn outcome_record(&self) -> Value {
        let mut value = self.record();
        value["outcome"] = self.result.clone().unwrap_or_else(|| json!({"status":if self.worker_id.is_some() {"running"} else {"queued"}}));
        value
    }
}

#[derive(Default)]
struct State {
    windows: BTreeMap<String, Value>,
    commands: BTreeMap<String, Command>,
    app_calls: BTreeMap<String, Vec<AppCall>>,
    jobs: BTreeMap<String, Job>,
    running: Option<String>,
}

pub struct IntegrationBroker {
    state_dir: PathBuf,
    state: Mutex<State>,
    changed: Condvar,
    get_paper: Box<Paper>,
    pin_pdf: Box<Pin>,
    check: Box<Check>,
}

impl IntegrationBroker {
    pub fn new(state_dir: PathBuf, get_paper: impl Fn(&Value, &Value) -> Result<Value> + Send + Sync + 'static,
        pin_pdf: impl Fn(&Value, &Value) -> Result<Vec<u8>> + Send + Sync + 'static,
        check_actor: impl Fn(&Value) -> Result<()> + Send + Sync + 'static) -> Result<Self> {
        std::fs::create_dir_all(&state_dir).map_err(|_| BrokerError::new("job_store_failed"))?;
        let state = State::default();
        Self::prune_job_store(&state_dir, &state)?;
        Ok(Self { state_dir, state: Mutex::new(state), changed: Condvar::new(), get_paper: Box::new(get_paper),
            pin_pdf: Box::new(pin_pdf), check: Box::new(check_actor) })
    }

    fn prune_job_store(state_dir: &std::path::Path, state: &State) -> Result<(usize, u64)> {
        let failure = |_| BrokerError::new("job_store_failed");
        let mut count = 0;
        let mut bytes = 0_u64;
        for entry in std::fs::read_dir(state_dir).map_err(failure)? {
            let entry = entry.map_err(failure)?;
            let name = entry.file_name();
            let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".json")).filter(|id| job_id(id)) else { continue; };
            let metadata = std::fs::symlink_metadata(entry.path()).map_err(failure)?;
            if !metadata.is_file() { continue; }
            let running = state.jobs.get(id);
            if running.is_none() && !retained(&metadata).map_err(failure)? {
                std::fs::remove_file(entry.path()).map_err(failure)?;
                continue;
            }
            if running.is_some_and(|job| job.result.is_none()) { bytes = bytes.saturating_add(JOB_RESERVATION as u64); }
            count += 1;
            bytes = bytes.saturating_add(metadata.len());
        }
        Ok((count, bytes))
    }

    fn release_job(state: &mut State, id: &str) {
        if state.running.as_deref() != Some(id) && state.jobs.get(id).is_some_and(|job| !job.waiting) { state.jobs.remove(id); }
    }

    fn guard(&self, actor: &Value, capability: &str, paper: &Value) -> Result<()> {
        if actor["expiresAt"].as_u64().unwrap_or(0) <= now() { return Err(BrokerError::new("connection_expired")); }
        (self.check)(actor)?;
        let caps = actor["capabilities"].as_array();
        if actor["localAdmin"] != true && !(permitted(actor, paper) && caps.is_some_and(|caps| caps.contains(&json!("read")) && caps.contains(&json!(capability)))) {
            return Err(BrokerError::new("permission_denied"));
        }
        Ok(())
    }

    pub fn window_poll(&self, body: &Value) -> Result<Value> {
        let context = context(body)?;
        let window_id = context["windowId"].as_str().unwrap();
        let mut state = self.state.lock().unwrap();
        state.windows.retain(|_, view| fresh(view));
        if state.windows.len() >= 64 && !state.windows.contains_key(window_id) { return Err(BrokerError::new("too_many_windows")); }
        state.windows.insert(window_id.into(), context.clone());
        let app_call = self.dispatch_app_call(&mut state, window_id);
        let Some(command) = state.commands.get_mut(window_id) else { return Ok(json!({"command":null,"appCall":app_call})); };
        if command.dispatched || command.result.is_some() || command.deadline <= now() { return Ok(json!({"command":null,"appCall":app_call})); }
        let denial = self.guard(&command.actor, "window:control", &command.wire["paperId"]).err().map(|_| "permission_denied");
        if let Some(status) = denial.or_else(|| (!same_view(&command.expected, &context)).then_some("conflict")) {
            command.result = Some(json!({"status":status}));
            self.changed.notify_all();
            return Ok(json!({"command":null,"appCall":app_call}));
        }
        command.dispatched = true;
        Ok(json!({"command":command.wire,"appCall":app_call}))
    }

    /// An internal actor's bound window (if it has one), else the focused or most recently updated live window.
    fn pick_window(state: &State, actor: &Value) -> Option<Value> {
        if actor["internal"] == true && !actor["windowId"].is_null() {
            return actor["windowId"].as_str().and_then(|id| state.windows.get(id)).filter(|view| fresh(view)).cloned();
        }
        state.windows.values().filter(|view| fresh(view))
            .max_by_key(|view| (view["focused"] == true, view["updatedAt"].as_u64().unwrap_or_default())).cloned()
    }

    fn dispatch_app_call(&self, state: &mut State, window_id: &str) -> Value {
        let Some(queue) = state.app_calls.get_mut(window_id) else { return Value::Null; };
        let current = now();
        let mut notify = false;
        for call in queue.iter_mut().filter(|call| call.outcome.is_none() && call.deadline <= current) {
            call.outcome = Some(json!({"ok":false,"error":{"code":"app_call_expired"}}));
            notify = true;
        }
        let mut wire = Value::Null;
        if !queue.iter().any(|call| call.outcome.is_none() && call.dispatched) {
            for call in queue.iter_mut().filter(|call| call.outcome.is_none()) {
                if let Err(error) = self.guard(&call.actor, call.capability, &call.args["paperId"]) {
                    call.outcome = Some(json!({"ok":false,"error":{"code":error.code}}));
                    notify = true;
                    continue;
                }
                call.dispatched = true;
                wire = call.wire();
                break;
            }
        }
        if notify { self.changed.notify_all(); }
        wire
    }

    pub fn window_app_result(&self, body: &Value) -> Result<Value> {
        let window_id = body["windowId"].as_str().unwrap_or_default();
        let mut state = self.state.lock().unwrap();
        let call = state.app_calls.get_mut(window_id).and_then(|queue| queue.iter_mut().find(|call| id(&body["callId"]) && body["callId"] == call.id.as_str()))
            .filter(|call| call.dispatched && call.outcome.is_none() && call.deadline > now()).ok_or_else(|| BrokerError::new("command_expired"))?;
        let ok = body["ok"].as_bool().ok_or_else(|| BrokerError::new("invalid_command_result"))?;
        call.outcome = Some(if ok {
            let value = body.get("value").cloned().unwrap_or(Value::Null);
            if serde_json::to_vec(&value).map_or(true, |bytes| bytes.len() > MAX_APP_RESULT) { return Err(BrokerError::new("result_too_large")); }
            json!({"ok":true,"value":value})
        } else {
            let code = body["error"]["code"].as_str().filter(|code| (1..=64).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphabetic() || b == b'_')).unwrap_or("app_tool_failed");
            let mut error = json!({"code":code});
            if let Some(message) = body["error"]["message"].as_str().filter(|m| !m.is_empty()) { error["message"] = json!(message.chars().take(1000).collect::<String>()); }
            json!({"ok":false,"error":error})
        });
        self.changed.notify_all();
        Ok(json!({"accepted":true}))
    }

    fn app_call(&self, method: &str, params: &Value, actor: &Value) -> Result<Value> {
        let (capability, args) = app_arguments(method, params)?;
        self.guard(actor, capability, &params["paperId"])?;
        let slow = matches!(method, "prt_search_web" | "prt_discover_papers" | "prt_search_library_text");
        let deadline = (now() + if slow { APP_TIMEOUT_SLOW } else { APP_TIMEOUT }).min(actor["expiresAt"].as_u64().unwrap_or_default());
        let call_id = new_id("appcall")?;
        let mut state = self.state.lock().unwrap();
        let view = Self::pick_window(&state, actor).ok_or_else(|| BrokerError::hint("app_window_offline", "No prt reader window is open. Ask the user to open prt and retry.".into()))?;
        let window_id = view["windowId"].as_str().unwrap_or_default().to_owned();
        let queue = state.app_calls.entry(window_id.clone()).or_default();
        if queue.iter().filter(|call| call.outcome.is_none()).count() >= APP_QUEUE { return Err(BrokerError::new("app_queue_full")); }
        let access = json!({"paperIds":if actor["localAdmin"] == true { json!("*") } else { actor["paperIds"].clone() },
            "capabilities":actor["capabilities"],"internal":actor["internal"] == true,"conversationId":actor["conversationId"]});
        queue.push(AppCall { id: call_id.clone(), tool: method.into(), args, actor: actor.clone(), capability, deadline, access, dispatched: false, outcome: None });
        let finished = |state: &State| state.app_calls.get(&window_id).and_then(|queue| queue.iter().find(|call| call.id == call_id)).map_or(true, |call| call.outcome.is_some());
        while !finished(&state) && now() < deadline {
            // A window that stops polling cannot answer; fail before the deadline.
            if !state.windows.get(&window_id).is_some_and(fresh) { break; }
            state = self.changed.wait_timeout(state, Duration::from_millis(deadline.saturating_sub(now()).clamp(1, 1000))).unwrap().0;
        }
        let window_live = state.windows.get(&window_id).is_some_and(fresh);
        let outcome = state.app_calls.get_mut(&window_id).and_then(|queue| {
            let index = queue.iter().position(|call| call.id == call_id)?;
            Some(queue.remove(index).outcome)
        }).flatten();
        if state.app_calls.get(&window_id).is_some_and(Vec::is_empty) { state.app_calls.remove(&window_id); }
        drop(state);
        let outcome = outcome.unwrap_or_else(|| json!({"ok":false,"error":{"code":if window_live { "app_call_expired" } else { "app_window_offline" }}}));
        self.guard(actor, capability, &params["paperId"])?;
        if outcome["ok"] == true { return Ok(outcome["value"].clone()); }
        let code = intern(outcome["error"]["code"].as_str().unwrap_or("app_tool_failed"));
        Err(BrokerError { code, details: outcome["error"]["message"].as_str().map(|message| json!({"message":message})) })
    }

    pub fn window_authorize(&self, body: &Value) -> Result<Value> {
        let window = body["windowId"].as_str().unwrap_or_default();
        let active = |command: &&Command| command.dispatched && command.wire["commandId"] == body["commandId"] && command.result.is_none() && command.deadline > now();
        let (wire, actor) = {
            let state = self.state.lock().unwrap();
            let command = state.commands.get(window).filter(active).ok_or_else(|| BrokerError::new("command_expired"))?;
            if !body["context"].is_null() && !same_view(&command.expected, &context(&body["context"] )?) { return Err(BrokerError::new("command_conflict")); }
            (command.wire.clone(), command.actor.clone())
        };
        self.guard(&actor, "window:control", &wire["paperId"])?;
        (self.get_paper)(&wire, &actor)?;
        self.guard(&actor, "window:control", &wire["paperId"])?;
        if self.state.lock().unwrap().commands.get(window).filter(active).is_none() { return Err(BrokerError::new("command_expired")); }
        Ok(json!({"authorized":true}))
    }

    pub fn window_ack(&self, body: &Value) -> Result<Value> {
        let window_id = body["windowId"].as_str().unwrap_or_default();
        let mut state = self.state.lock().unwrap();
        let command = state.commands.get_mut(window_id).filter(|c| c.dispatched && c.result.is_none() && c.deadline > now() && c.wire["commandId"] == body["commandId"])
            .ok_or_else(|| BrokerError::new("command_expired"))?;
        let mut status = body["status"].as_str().filter(|s| ["applied", "conflict", "failed"].contains(s)).ok_or_else(|| BrokerError::new("invalid_command_result"))?;
        let actual = context(&body["context"])?;
        if actual["windowId"] != window_id { return Err(BrokerError::new("invalid_command_result")); }
        if status == "applied" && (["paperId", "documentRevision", "pdfPage"].iter().any(|key| actual[*key] != command.wire[*key]) ||
            (command.wire["method"] != "paper.open" && actual["tabId"] != command.expected["tabId"])) { status = "conflict"; }
        command.result = Some(if status == "applied" { json!({"status":status,"context":actual}) } else { json!({"status":status}) });
        state.windows.insert(window_id.into(), actual);
        self.changed.notify_all();
        Ok(json!({"accepted":true}))
    }

    fn navigate(&self, method: &str, params: &Value, actor: &Value) -> Result<Value> {
        self.guard(actor, "window:control", &params["paperId"])?;
        if actor["internal"] == true && params["windowId"] != actor["windowId"] { return Err(BrokerError::new("permission_denied")); }
        let open = method == "paper.open";
        if !id(&params["windowId"]) || !revision(&params["viewRevision"]) || (!open || !params["pdfPage"].is_null()) && !page(&params["pdfPage"]) ||
            method == "paper.locate" && !params["quote"].as_str().is_some_and(|q| !q.trim().is_empty() && q.len() <= 4096) { return Err(BrokerError::new("invalid_arguments")); }
        let window_id = params["windowId"].as_str().unwrap();
        let expected = self.state.lock().unwrap().windows.get(window_id).filter(|v| fresh(v)).cloned().ok_or_else(|| BrokerError::new("window_offline"))?;
        if params["viewRevision"] != expected["viewRevision"] || params["tabId"] != expected["tabId"] ||
            !open && (params["paperId"] != expected["paperId"] || params["documentRevision"] != expected["documentRevision"]) { return Ok(json!({"status":"conflict"})); }
        self.guard(actor, "window:control", &expected["paperId"])?;
        let paper = (self.get_paper)(params, actor)?;
        self.guard(actor, "window:control", &params["paperId"])?;
        let mut state = self.state.lock().unwrap();
        if !state.windows.get(window_id).is_some_and(|current| fresh(current) && same_view(current, &expected)) { return Ok(json!({"status":"conflict"})); }
        if state.commands.contains_key(window_id) { return Err(BrokerError::new("window_busy")); }
        let command_id = new_id("command")?;
        let deadline = (now() + COMMAND_TTL).min(actor["expiresAt"].as_u64().unwrap_or_default());
        let mut wire = json!({"commandId":command_id,"method":method,"windowId":window_id,"tabId":expected["tabId"],"viewRevision":expected["viewRevision"],
            "expectedPaperId":expected["paperId"],"expectedDocumentRevision":expected["documentRevision"],"expectedPdfPage":expected["pdfPage"],
            "paperId":params["paperId"],"documentRevision":params["documentRevision"],"pdfPage":params["pdfPage"].as_u64().unwrap_or(1),"deadlineAt":deadline,
            "relativePath":paper["relativePath"].as_str().or_else(|| paper["path"].as_str())});
        if method == "paper.locate" { wire["quote"] = params["quote"].clone(); }
        state.commands.insert(window_id.into(), Command { wire, expected, deadline, actor: actor.clone(), result: None, dispatched: false });
        while state.commands[window_id].result.is_none() && now() < deadline {
            state = self.changed.wait_timeout(state, Duration::from_millis(deadline.saturating_sub(now()))).unwrap().0;
        }
        let command = state.commands.remove(window_id).unwrap();
        drop(state);
        self.guard(actor, "window:control", &params["paperId"])?;
        let mut result = command.result.unwrap_or_else(|| json!({"status":if command.dispatched { "outcome_unknown" } else { "expired" }}));
        if result["status"] == "applied" { (self.get_paper)(params, actor)?; }
        self.guard(actor, "window:control", &params["paperId"])?;
        result["commandId"] = json!(command_id);
        Ok(result)
    }

    fn save(&self, job: &Job) -> Result<()> {
        atomic_json(&self.state_dir.join(format!("{}.json", job.id)), &job.record()).map_err(|_| BrokerError::new("job_store_failed"))
    }

    fn finish(&self, job: &mut Job, value: Value) {
        if job.result.is_some() { return; }
        self.set_result(job, value);
    }

    fn set_result(&self, job: &mut Job, value: Value) {
        job.result = Some(value);
        if self.save(job).is_err() { job.result = Some(json!({"status":"failed","code":"job_store_failed"})); }
        self.changed.notify_all();
    }

    pub fn worker_poll(&self, body: &Value) -> Result<Value> {
        if !id(&body["workerId"]) { return Err(BrokerError::new("invalid_worker")); }
        let worker_id = body["workerId"].as_str().unwrap();
        let (job_id, params, actor) = {
            let mut state = self.state.lock().unwrap();
            if let Some(job_id) = &state.running {
                let job = &state.jobs[job_id];
                let stop = job.worker_id.as_deref() == Some(worker_id) && (job.result.is_some() || job.deadline <= now() || self.guard(&job.actor,"read",&job.params["paperId"]).is_err());
                return Ok(json!({"job":null,"cancel":if stop {vec![job_id]} else {vec![]}}));
            }
            let next = state.jobs.values_mut().filter(|job| job.result.is_none() && job.worker_id.is_none()).min_by_key(|job| job.created);
            let Some(job) = next else { return Ok(json!({"job":null,"cancel":[]})); };
            if job.deadline <= now() { self.finish(job, json!({"status":"expired"})); return Ok(json!({"job":null,"cancel":[]})); }
            job.worker_id = Some(worker_id.into());
            let values = (job.id.clone(), job.params.clone(), job.actor.clone());
            state.running = Some(values.0.clone());
            values
        };
        let bytes = (|| {
            self.guard(&actor, "read", &params["paperId"])?;
            let bytes = (self.pin_pdf)(&params, &actor)?;
            self.guard(&actor, "read", &params["paperId"])?;
            if bytes.len() > 256 * 1024 * 1024 { return Err(BrokerError::new("pdf_too_large")); }
            Ok(bytes)
        })();
        let mut state = self.state.lock().unwrap();
        let job = state.jobs.get_mut(&job_id).unwrap();
        let ready = bytes.and_then(|bytes| {
            if job.result.is_some() || job.deadline <= now() { Err(BrokerError::new("job_expired")) } else { Ok(bytes) }
        }).and_then(|bytes| new_id("ticket").map(|ticket| (bytes, ticket)));
        match ready {
            Ok((bytes, ticket)) => {
                job.ticket = Some(ticket.clone());
                job.bytes = Some(Arc::new(bytes));
                Ok(json!({"job":{"jobId":job.id,"method":job.method,"paperId":params["paperId"],"documentRevision":params["documentRevision"],
                    "pdfPage":params["pdfPage"],"maxDim":params["maxDim"],"ticket":ticket,"deadlineAt":job.deadline},"cancel":[]}))
            }
            Err(error) => {
                if job.result.as_ref().is_some_and(|v| v["status"] == "cancelling") { self.set_result(job,json!({"status":"cancelled"})); }
                else { self.finish(job, json!({"status":"failed","code":error.code})); }
                state.running = None;
                Self::release_job(&mut state, &job_id);
                Ok(json!({"job":null,"cancel":[]}))
            }
        }
    }

    pub fn worker_range(&self, worker_id: &str, ticket: &str) -> Result<Arc<Vec<u8>>> {
        let state = self.state.lock().unwrap();
        let job = state.running.as_ref().and_then(|id| state.jobs.get(id)).filter(|job| job.worker_id.as_deref() == Some(worker_id) &&
            job.ticket.as_deref() == Some(ticket) && job.result.is_none() && job.deadline > now()).ok_or_else(|| BrokerError::new("invalid_pdf_ticket"))?;
        self.guard(&job.actor, "read", &job.params["paperId"])?;
        job.bytes.clone().ok_or_else(|| BrokerError::new("invalid_pdf_ticket"))
    }

    pub fn worker_ack(&self, body: &Value) -> Result<Value> {
        let job_id = body["jobId"].as_str().unwrap_or_default();
        let worker_id = body["workerId"].as_str().unwrap_or_default();
        let status = body["status"].as_str().filter(|s| ["completed", "failed", "cancelled"].contains(s)).ok_or_else(|| BrokerError::new("invalid_worker_result"))?;
        let (params, actor, method, deadline, already_outcome) = {
            let mut state = self.state.lock().unwrap();
            if state.running.as_deref() != Some(job_id) { return Err(BrokerError::new("job_not_found")); }
            let job = state.jobs.get_mut(job_id).filter(|job| job.ticket.is_some() && job.worker_id.as_deref() == Some(worker_id) && !job.acknowledging).ok_or_else(|| BrokerError::new("job_not_found"))?;
            job.acknowledging = true;
            (job.params.clone(), job.actor.clone(), job.method, job.deadline, job.result.is_some())
        };
        let outcome = if already_outcome { Value::Null } else {
            (|| -> Result<Value> {
                if deadline <= now() { return Ok(json!({"status":"expired"})); }
                self.guard(&actor, "read", &params["paperId"])?;
                if status == "completed" {
                    (self.get_paper)(&params, &actor)?;
                    self.guard(&actor, "read", &params["paperId"])?;
                    let mut value = result_payload(method, &body["result"])?;
                    value["status"] = json!("completed");
                    value["evidenceId"] = json!(job_id);
                    Ok(value)
                } else {
                    let mut value = json!({"status":status});
                    if let Some(code) = body["result"]["code"].as_str().filter(|s| s.len() <= 64 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')) { value["code"] = json!(code); }
                    Ok(value)
                }
            })().unwrap_or_else(|error| json!({"status":"failed","code":error.code}))
        };
        let mut state = self.state.lock().unwrap();
        if state.running.as_deref() == Some(job_id) {
            let job = state.jobs.get_mut(job_id).unwrap();
            if job.result.as_ref().is_some_and(|v| v["status"] == "cancelling") { self.set_result(job,json!({"status":"cancelled"})); }
            else if !outcome.is_null() {
                let outcome = if deadline <= now() { json!({"status":"expired"}) } else { outcome };
                self.finish(job, outcome);
            }
            job.bytes = None;
            state.running = None;
            Self::release_job(&mut state, job_id);
        }
        Ok(json!({"accepted":true}))
    }

    pub fn worker_gone(&self, worker_id: &str) {
        let mut state = self.state.lock().unwrap();
        let Some(id) = state.running.clone() else { return; };
        let job = state.jobs.get_mut(&id).unwrap();
        if job.worker_id.as_deref() != Some(worker_id) { return; }
        job.bytes = None;
        if job.result.as_ref().is_some_and(|v| v["status"] == "cancelling") { self.set_result(job,json!({"status":"cancelled"})); }
        else { self.finish(job, json!({"status":"failed","code":"worker_lost"})); }
        if job.ticket.is_some() { state.running = None; Self::release_job(&mut state, &id); }
    }

    fn result_record(mut value: Value) -> Value {
        let mut result = if value["outcome"].is_object() { value["outcome"].take() } else { json!({"status":"interrupted","code":"app_restarted"}) };
        for key in ["jobId", "paperId", "documentRevision", "pdfPage"] { result[key] = value[key].take(); }
        result
    }

    fn enqueue(&self, method: &'static str, params: &Value, actor: &Value) -> Result<Value> {
        self.guard(actor, "read", &params["paperId"])?;
        if !page(&params["pdfPage"]) || !params["maxDim"].is_null() && !params["maxDim"].as_u64().is_some_and(|n| (1..=4096).contains(&n)) { return Err(BrokerError::new("invalid_arguments")); }
        (self.get_paper)(params, actor)?;
        self.guard(actor, "read", &params["paperId"])?;
        let mut state = self.state.lock().unwrap();
        let current = now();
        if state.jobs.len() >= 64 || state.jobs.values().filter(|job| job.result.is_none()).count() >= 8 { return Err(BrokerError::new("job_queue_full")); }
        let (count, bytes) = Self::prune_job_store(&self.state_dir, &state)?;
        if count >= MAX_JOB_FILES || bytes.saturating_add(JOB_RESERVATION as u64) > MAX_JOB_STORE_BYTES { return Err(BrokerError::new("job_store_full")); }
        let id = new_id("job")?;
        let deadline = (current + JOB_TTL).min(actor["expiresAt"].as_u64().unwrap_or_default());
        let job = Job { id:id.clone(), method, params:params.clone(), actor:actor.clone(), created:current, deadline,
            worker_id:None, ticket:None, bytes:None, result:None, acknowledging:false, waiting:true };
        self.save(&job)?;
        state.jobs.insert(id.clone(), job);
        while state.jobs[&id].result.is_none() && now() < deadline {
            state = self.changed.wait_timeout(state, Duration::from_millis(deadline.saturating_sub(now()))).unwrap().0;
        }
        let job = state.jobs.get_mut(&id).unwrap();
        if job.result.is_none() { self.finish(job,json!({"status":"expired"})); }
        let result = Self::result_record(job.outcome_record());
        job.waiting = false;
        Self::release_job(&mut state, &id);
        drop(state);
        self.validate_result(&result, actor)?;
        Ok(result)
    }

    fn validate_result(&self, result: &Value, actor: &Value) -> Result<()> {
        self.guard(actor, "read", &result["paperId"])?;
        if result["status"] == "completed" { (self.get_paper)(result, actor)?; }
        self.guard(actor, "read", &result["paperId"])
    }

    fn lookup(&self, method: &str, params: &Value, actor: &Value) -> Result<Value> {
        let job_id = params[if method == "prt_resolve_evidence" {"evidenceId"} else {"jobId"}].as_str().filter(|v| job_id(v))
            .ok_or_else(|| BrokerError::new("job_not_found"))?;
        let allowed = |record: &Value| record["scopeId"] == actor["scopeId"] && record["createdAt"].as_u64().unwrap_or(0) + RETENTION > now();
        let mut state = self.state.lock().unwrap();
        let record = if let Some(job) = state.jobs.get_mut(job_id) {
            if !allowed(&job.record()) { return Err(BrokerError::new("job_not_found")); }
            self.guard(actor, "read", &job.params["paperId"])?;
            if method == "prt_cancel_job" && job.result.is_none() {
                let status = if job.worker_id.is_some() { "cancelling" } else { "cancelled" };
                self.finish(job, json!({"status":status}));
            }
            job.outcome_record()
        } else {
            let path = self.state_dir.join(format!("{job_id}.json"));
            let metadata = std::fs::symlink_metadata(&path).map_err(|_| BrokerError::new("job_not_found"))?;
            if !retained(&metadata).unwrap_or(false) { return Err(BrokerError::new("job_not_found")); }
            let mut record = read_json(&path, JOB_RESERVATION).map_err(|_| BrokerError::new("job_not_found"))?;
            if !allowed(&record) { return Err(BrokerError::new("job_not_found")); }
            if record["outcome"]["status"] == "cancelling" { record["outcome"] = Value::Null; }
            record
        };
        drop(state);
        let result = Self::result_record(record);
        self.validate_result(&result, actor)?;
        Ok(result)
    }

    pub fn call(&self, method: &str, params: &Value, actor: &Value) -> Result<Value> {
        self.guard(actor, "read", &Value::Null)?;
        match method {
            "prt_get_context" => {
                let state = self.state.lock().unwrap();
                let candidates = state.windows.values().filter(|view| fresh(view) &&
                    (actor["internal"] != true || view["windowId"] == actor["windowId"]) &&
                    (params["windowId"].is_null() || params["windowId"] == view["windowId"])).collect::<Vec<_>>();
                let windows = candidates.iter().copied().filter(|view| permitted(actor, &view["paperId"])).collect::<Vec<_>>();
                // Redacted status is available only for this internal chat's
                // bound reader. Other restricted windows remain undisclosed.
                let reader_status = if windows.iter().any(|view| !view["paperId"].is_null()) { "ready" }
                    else if !windows.is_empty() { "no_paper" }
                    else if actor["internal"] == true { if candidates.is_empty() { "window_unavailable" } else { "paper_not_authorized" } }
                    else { "no_authorized_window" };
                let paper_access = if actor["localAdmin"] == true || actor["paperIds"] == "*" { "all" }
                    else if actor["paperIds"].as_array().is_some_and(|ids| !ids.is_empty()) { "selected" } else { "none" };
                self.guard(actor, "read", &Value::Null)?;
                return Ok(json!({"windows":windows,"readerStatus":reader_status,"paperAccess":paper_access}));
            }
            "prt_get_job" | "prt_cancel_job" | "prt_resolve_evidence" => return self.lookup(method, params, actor),
            _ if APP_TOOLS.contains(&method) => return self.app_call(method, params, actor),
            _ => {}
        }
        if !id(&params["paperId"]) {
            return Err(BrokerError::hint("invalid_paper", "paperId is required; get it from prt_search_papers, prt_list_papers or prt_get_context.".into()));
        }
        let window = matches!(method, "prt_open_paper" | "prt_navigate" | "prt_locate_quote");
        let mut params = params.clone();
        if params["documentRevision"].is_null() {
            // Default to the current revision; callers may still pin one.
            self.guard(actor, if window { "window:control" } else { "read" }, &params["paperId"])?;
            let current = (self.get_paper)(&json!({"paperId":params["paperId"]}), actor)?;
            params["documentRevision"] = current["documentRevision"].clone();
        }
        if !id(&params["documentRevision"]) {
            return Err(BrokerError::hint("invalid_paper", "Invalid documentRevision; call prt_get_paper for the current one.".into()));
        }
        if window {
            self.guard(actor, "window:control", &params["paperId"])?;
            let state = self.state.lock().unwrap();
            if params["windowId"].is_null() {
                let view = Self::pick_window(&state, actor)
                    .ok_or_else(|| BrokerError::hint("window_offline", "No live prt reader window. Ask the user to open prt, then call prt_get_context.".into()))?;
                params["windowId"] = view["windowId"].clone();
            }
            if params["viewRevision"].is_null() {
                let view = params["windowId"].as_str().and_then(|id| state.windows.get(id)).filter(|view| fresh(view))
                    .ok_or_else(|| BrokerError::hint("window_offline", "That reader window is not reporting. Call prt_get_context for live windows.".into()))?;
                params["viewRevision"] = view["viewRevision"].clone();
                if params["tabId"].is_null() { params["tabId"] = view["tabId"].clone(); }
            }
        }
        let params = &params;
        match method {
            "prt_open_paper" => self.navigate("paper.open", params, actor),
            "prt_navigate" => self.navigate("paper.navigate", params, actor),
            "prt_locate_quote" => self.navigate("paper.locate", params, actor),
            "prt_read_page_text" => self.enqueue("paper.text", params, actor),
            "prt_render_page_image" => self.enqueue("paper.image", params, actor),
            _ => Err(BrokerError::new("unsupported_tool")),
        }
    }
}

fn result_payload(method: &str, result: &Value) -> Result<Value> {
    let bad = || BrokerError::new("invalid_worker_result");
    let mut value = json!({});
    let count = result["numPages"].as_u64().or_else(|| result["pageCount"].as_u64());
    if let Some(count) = count.filter(|n| (1..=1_000_000).contains(n)) { value["numPages"] = json!(count); }
    if method == "paper.text" {
        let text = result["text"].as_str().filter(|s| s.len() <= 262_144).ok_or_else(bad)?;
        value["text"] = json!(text);
        value["textStatus"] = json!(if text.trim().is_empty() { "no_text" } else { "available" });
        return Ok(value);
    }
    let data = result["data"].as_str().filter(|s| (12..=5_592_408).contains(&s.len()) && s.len() % 4 == 0 &&
        s.trim_end_matches('=').len() + 2 >= s.len() && s.trim_end_matches('=').bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')).ok_or_else(bad)?;
    let mime = result["mimeType"].as_str().filter(|mime| (*mime == "image/png" && data.starts_with("iVBORw0KGg")) ||
        (*mime == "image/jpeg" && data.starts_with("/9j/"))).ok_or_else(bad)?;
    let dimension = |key: &str| result[key].as_u64().filter(|n| (1..=4096).contains(n)).ok_or_else(bad);
    let (width, height) = (dimension("width")?, dimension("height")?);
    if width * height > 4_000_000 { return Err(bad()); }
    value["width"] = json!(width);
    value["height"] = json!(height);
    value["image"] = json!({"mimeType":mime,"data":data});
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, FileTimes, OpenOptions};
    use std::time::SystemTime;

    static REVOKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    fn relay_broker(root: &std::path::Path) -> Arc<IntegrationBroker> {
        Arc::new(IntegrationBroker::new(root.to_path_buf(),
            |_, _| Ok(json!({"paperId":format!("paper_{}", "a".repeat(32)),"documentRevision":"rev_1","relativePath":"a.pdf"})),
            |_, _| Ok(Vec::new()), |actor| if actor["revocable"] == true && REVOKED.load(std::sync::atomic::Ordering::SeqCst) { Err(BrokerError::new("connection_revoked")) } else { Ok(()) }).unwrap())
    }

    fn next_app_call(broker: &IntegrationBroker, window: &str) -> Value {
        for _ in 0..400 {
            let polled = broker.window_poll(&json!({"windowId":window,"viewRevision":1})).unwrap();
            if !polled["appCall"].is_null() { return polled["appCall"].clone(); }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!("no appCall for {window}");
    }

    #[test]
    fn app_tool_relay_dispatches_resolves_and_rechecks_grants() {
        let root = std::env::temp_dir().join(new_id("prt-relay-test").unwrap());
        let broker = relay_broker(&root);
        let actor = json!({"scopeId":"s","paperIds":"*","capabilities":["read","library:write"],"expiresAt":now() + 3_600_000});
        assert_eq!(broker.call("prt_list_folders", &json!({}), &actor).unwrap_err().code, "app_window_offline");
        broker.window_poll(&json!({"windowId":"w_old","viewRevision":1})).unwrap();
        std::thread::sleep(Duration::from_millis(5));
        broker.window_poll(&json!({"windowId":"w_new","viewRevision":1})).unwrap();
        assert_eq!(broker.call("prt_read_pages", &json!({"paperId":format!("paper_{}", "a".repeat(32)),"fromPage":1,"toPage":20}), &actor).unwrap_err().code, "invalid_arguments");
        assert_eq!(broker.call("prt_discover_papers", &json!({"query":"x","keywords":vec!["a"; 9]}), &actor).unwrap_err().code, "invalid_arguments");
        assert_eq!(broker.call("prt_list_folders", &json!({"extra":true}), &actor).unwrap_err().code, "invalid_arguments");

        let (b, a) = (Arc::clone(&broker), actor.clone());
        let task = std::thread::spawn(move || b.call("prt_search_web", &json!({"query":"attention","limit":99}), &a));
        let call = next_app_call(&broker, "w_new");
        assert_eq!(call["tool"], "prt_search_web");
        assert_eq!(call["args"], json!({"query":"attention","limit":20}));
        assert_eq!(call["access"], json!({"paperIds":"*","capabilities":["read","library:write"],"internal":false,"conversationId":null}));
        assert!(broker.window_poll(&json!({"windowId":"w_new","viewRevision":1})).unwrap()["appCall"].is_null());
        assert_eq!(broker.window_app_result(&json!({"windowId":"w_old","callId":call["callId"],"ok":true})).unwrap_err().code, "command_expired");
        assert_eq!(broker.window_app_result(&json!({"windowId":"w_new","callId":"appcall_x","ok":true})).unwrap_err().code, "command_expired");
        broker.window_app_result(&json!({"windowId":"w_new","callId":call["callId"],"ok":true,"value":{"results":[]}})).unwrap();
        assert_eq!(task.join().unwrap().unwrap(), json!({"results":[]}));

        let (b, a) = (Arc::clone(&broker), actor.clone());
        let task = std::thread::spawn(move || b.call("prt_create_folder", &json!({"path":"A"}), &a));
        let call = next_app_call(&broker, "w_new");
        broker.window_app_result(&json!({"windowId":"w_new","callId":call["callId"],"ok":false,"error":{"code":"PATH_CONFLICT","message":"exists"}})).unwrap();
        let failure = task.join().unwrap().unwrap_err();
        assert_eq!((failure.code, failure.details), ("PATH_CONFLICT", Some(json!({"message":"exists"}))));

        let reader = json!({"scopeId":"s","paperIds":[],"capabilities":["read"],"expiresAt":now() + 3_600_000});
        assert_eq!(broker.call("prt_create_folder", &json!({"path":"A"}), &reader).unwrap_err().code, "permission_denied");
        let internal = json!({"scopeId":"s","paperIds":"*","capabilities":["read"],"internal":true,"windowId":"w_old","conversationId":"c1","expiresAt":now() + 3_600_000});
        let (b, a) = (Arc::clone(&broker), internal.clone());
        let task = std::thread::spawn(move || b.call("prt_get_selection", &json!({}), &a));
        let call = next_app_call(&broker, "w_old");
        assert_eq!(call["access"]["conversationId"], "c1");
        assert_eq!(call["access"]["internal"], true);
        broker.window_app_result(&json!({"windowId":"w_old","callId":call["callId"],"ok":true,"value":{"text":null}})).unwrap();
        assert_eq!(task.join().unwrap().unwrap(), json!({"text":null}));
        // A grant revoked while the window works is re-checked when the result arrives.
        let mut revocable = internal.clone();
        revocable["revocable"] = json!(true);
        let (b, a) = (Arc::clone(&broker), revocable);
        let task = std::thread::spawn(move || b.call("prt_get_selection", &json!({}), &a));
        let call = next_app_call(&broker, "w_old");
        REVOKED.store(true, std::sync::atomic::Ordering::SeqCst);
        broker.window_app_result(&json!({"windowId":"w_old","callId":call["callId"],"ok":true,"value":{"text":"secret"}})).unwrap();
        assert_eq!(task.join().unwrap().unwrap_err().code, "connection_revoked");
        std::thread::sleep(Duration::from_millis(5));
        broker.window_poll(&json!({"windowId":"w_new","viewRevision":1})).unwrap();
        let mut handles = Vec::new();
        for index in 0..APP_QUEUE {
            let (b, a) = (Arc::clone(&broker), actor.clone());
            handles.push(std::thread::spawn(move || b.call("prt_read_memory", &json!({"topic":format!("t{index}")}), &a)));
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(broker.call("prt_read_memory", &json!({"topic":"overflow"}), &actor).unwrap_err().code, "app_queue_full");
        for index in 0..APP_QUEUE {
            let call = next_app_call(&broker, "w_new");
            assert_eq!(call["args"]["topic"], format!("t{index}"));
            broker.window_app_result(&json!({"windowId":"w_new","callId":call["callId"],"ok":true,"value":index})).unwrap();
        }
        for (index, handle) in handles.into_iter().enumerate() { assert_eq!(handle.join().unwrap().unwrap(), json!(index)); }

        let (b, a) = (Arc::clone(&broker), actor.clone());
        let task = std::thread::spawn(move || b.call("prt_get_outline", &json!({"paperId":format!("paper_{}", "a".repeat(32))}), &a));
        let call = next_app_call(&broker, "w_new");
        broker.state.lock().unwrap().app_calls.get_mut("w_new").unwrap()[0].deadline = now();
        broker.window_poll(&json!({"windowId":"w_new","viewRevision":1})).unwrap();
        assert_eq!(task.join().unwrap().unwrap_err().code, "app_call_expired");
        assert_eq!(broker.window_app_result(&json!({"windowId":"w_new","callId":call["callId"],"ok":true})).unwrap_err().code, "command_expired");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn job_retention_preserves_pending_work_and_unrelated_receipts() {
        let root = std::env::temp_dir().join(new_id("prt-job-test").unwrap());
        fs::create_dir(&root).unwrap();
        let names = (0..MAX_JOB_FILES).map(|index| root.join(format!("job_{index:032x}.json"))).collect::<Vec<_>>();
        for path in &names { fs::write(path, "{}").unwrap(); }
        let receipt = root.join("operation-receipts.json");
        fs::write(&receipt, "{}" ).unwrap();
        let old = SystemTime::now() - Duration::from_millis(RETENTION + 1_000);
        for path in [&names[0], &names[1], &receipt] { OpenOptions::new().write(true).open(path).unwrap().set_times(FileTimes::new().set_modified(old)).unwrap(); }
        let active_id = names[1].file_stem().unwrap().to_str().unwrap().to_string();
        let mut state = State::default();
        state.running = Some(active_id.clone());
        state.jobs.insert(active_id.clone(), Job { id: active_id, method: "paper.text", params: Value::Null, actor: Value::Null,
            created: now(), deadline: now() + JOB_TTL, worker_id: Some("worker".into()), ticket: None, bytes: None, result: None,
            acknowledging: false, waiting: true });
        let (count, bytes) = IntegrationBroker::prune_job_store(&root, &state).unwrap();
        assert_eq!(count, MAX_JOB_FILES - 1);
        assert_eq!(bytes, 2 * count as u64 + JOB_RESERVATION as u64);
        assert!(!names[0].exists() && names[1].exists() && receipt.exists());
        fs::remove_dir_all(root).unwrap();
    }
}
