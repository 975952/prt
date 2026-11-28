//! Experimental note-store contract; deliberately not wired to legacy notes APIs.
//! The caller must hold the library's single-writer lock and pass a trusted scope.
//! Idempotency is per (paper, scope, operation). No receipt is automatically pruned.
//! This module does not migrate legacy files, grant permissions, or lock a library.
//! Scope expiry is rechecked at commit/return; revocation requires the future grant
//! coordinator. This mutex is process-local and does not satisfy A27. No on-disk
//! lock is created. Crash-left .tmp files are ignored, never blindly replayed or
//! reaped. Tests establish process-crash recovery on Windows, not power-loss or
//! filesystem-failure durability. Receipt-capacity exhaustion fails closed.
//! Writes require both notes:read and notes:write, because receipts return content.

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_ITEMS: usize = 5000;
const MAX_OPERATIONS: usize = 10000;
const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_TEXT: usize = 65536;
const MAX_RECTS: usize = 4096;
const MAX_INTEGER: u64 = 9_007_199_254_740_991;
static STORE_LOCK: Mutex<()> = Mutex::new(());
static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone)]
pub struct NoteStoreError { pub code: &'static str, pub message: &'static str }
impl std::fmt::Display for NoteStoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "{}: {}", self.code, self.message) }
}
impl std::error::Error for NoteStoreError {}
type Result<T> = std::result::Result<T, NoteStoreError>;
fn error(code: &'static str) -> NoteStoreError { NoteStoreError { code, message: code } }
fn io<T>(result: std::io::Result<T>) -> Result<T> { result.map_err(|_| error("STORE_IO_ERROR")) }
fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 }
fn hash(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
fn receipt_key(scope: &str, operation: &str) -> String { hash(format!("{scope}\0{operation}").as_bytes()) }
fn field<'a>(value: &'a Value, key: &str) -> Result<&'a Value> { value.get(key).ok_or(error("INVALID_ARGUMENT")) }
fn string(value: &Value) -> Result<&str> { value.as_str().ok_or(error("INVALID_ARGUMENT")) }
fn object(value: &Value, allowed: &[&str]) -> Result<()> {
    let map = value.as_object().ok_or(error("INVALID_ARGUMENT"))?;
    if map.keys().any(|key| !allowed.contains(&key.as_str())) { return Err(error("INVALID_ARGUMENT")); }
    Ok(())
}
fn valid_id(text: &str) -> bool {
    !text.is_empty() && text.len() <= 96 && text.as_bytes()[0].is_ascii_alphanumeric()
        && text.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}
fn id(value: &Value) -> Result<&str> { let text = string(value)?; if valid_id(text) { Ok(text) } else { Err(error("INVALID_ARGUMENT")) } }
fn version(value: &Value) -> Result<()> {
    let text = string(value)?;
    if text.is_empty() || text.len() > 128 || !text.as_bytes()[0].is_ascii_alphanumeric()
        || !text.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.:-".contains(&c)) { return Err(error("INVALID_ARGUMENT")); }
    Ok(())
}
fn integer(value: &Value, max: u64) -> Result<u64> {
    // Accept JSON 1.0 like JavaScript's Number.isSafeInteger, without truncation.
    let number = value.as_f64().ok_or(error("INVALID_ARGUMENT"))?;
    if !number.is_finite() || number < 0.0 || number.fract() != 0.0 || number > max as f64 { return Err(error("INVALID_ARGUMENT")); }
    Ok(number as u64)
}
fn canonical(value: &Value) -> Result<String> {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<_> = map.keys().collect(); keys.sort();
            let mut pieces = Vec::new();
            for key in keys { pieces.push(format!("{}:{}", serde_json::to_string(key).map_err(|_| error("INVALID_ARGUMENT"))?, canonical(&map[key])?)); }
            Ok(format!("{{{}}}", pieces.join(",")))
        },
        Value::Array(array) => Ok(format!("[{}]", array.iter().map(canonical).collect::<Result<Vec<_>>>()?.join(","))),
        Value::Number(number) => {
            let n = number.as_f64().ok_or(error("INVALID_ARGUMENT"))?;
            // Match JavaScript independent of decimal formatting or integer syntax.
            Ok(format!("n{:016x}", if n == 0.0 { 0 } else { n.to_bits() }))
        },
        _ => serde_json::to_string(value).map_err(|_| error("INVALID_ARGUMENT")),
    }
}
fn validate_item(value: &Value) -> Result<()> {
    object(value, &["id", "page", "rects", "text", "note", "ts", "source"])?;
    id(field(value, "id")?)?;
    integer(field(value, "page")?, 1_000_000)?;
    integer(field(value, "ts")?, MAX_INTEGER)?;
    for key in ["text", "note"] { if string(field(value, key)?)?.len() > MAX_TEXT { return Err(error("INVALID_ARGUMENT")); } }
    if value.get("source").is_some_and(|v| v != "answer") { return Err(error("INVALID_ARGUMENT")); }
    let rects = field(value, "rects")?.as_array().ok_or(error("INVALID_ARGUMENT"))?;
    if rects.len() > MAX_RECTS { return Err(error("INVALID_ARGUMENT")); }
    for rect in rects {
        object(rect, &["x", "y", "w", "h"])?;
        for key in ["x", "y", "w", "h"] {
            let n = field(rect, key)?.as_f64().ok_or(error("INVALID_ARGUMENT"))?;
            if !n.is_finite() || !(0.0..=1.0).contains(&n) { return Err(error("INVALID_ARGUMENT")); }
        }
        if rect["x"].as_f64().unwrap() + rect["w"].as_f64().unwrap() > 1.000001
            || rect["y"].as_f64().unwrap() + rect["h"].as_f64().unwrap() > 1.000001 { return Err(error("INVALID_ARGUMENT")); }
    }
    Ok(())
}
fn authorize(scope: &Value, paper_id: &str, capability: &str, timestamp: u64) -> Result<()> {
    object(scope, &["scopeId", "paperIds", "capabilities", "expiresAt"])?;
    id(field(scope, "scopeId")?)?;
    let papers = scope["paperIds"].as_array().ok_or(error("PERMISSION_DENIED"))?;
    let caps = scope["capabilities"].as_array().ok_or(error("PERMISSION_DENIED"))?;
    if papers.iter().any(|p| p.as_str().map(valid_id) != Some(true))
        || caps.iter().any(|c| c != "notes:read" && c != "notes:write")
        || integer(&scope["expiresAt"], MAX_INTEGER).map_err(|_| error("PERMISSION_DENIED"))? <= timestamp
        || !papers.iter().any(|p| p == paper_id) || !caps.iter().any(|c| c == capability)
        || (capability == "notes:write" && !caps.iter().any(|c| c == "notes:read")) { return Err(error("PERMISSION_DENIED")); }
    Ok(())
}
fn validate_request(value: &Value) -> Result<()> {
    object(value, &["operationId", "documentRevision", "action", "noteId", "expectedRevision", "item", "targetOperationId"])?;
    id(field(value, "operationId")?)?; id(field(value, "noteId")?)?; version(field(value, "documentRevision")?)?;
    let action = string(field(value, "action")?)?;
    if !["create", "update", "delete", "undo"].contains(&action) { return Err(error("INVALID_ARGUMENT")); }
    if action == "create" {
        validate_item(field(value, "item")?)?;
        if value.get("expectedRevision").is_some() || value.get("targetOperationId").is_some() || value["item"]["id"] != value["noteId"] { return Err(error("INVALID_ARGUMENT")); }
    } else {
        if integer(field(value, "expectedRevision")?, MAX_INTEGER)? < 1 { return Err(error("INVALID_ARGUMENT")); }
        if action == "update" {
            validate_item(field(value, "item")?)?;
            if value["item"]["id"] != value["noteId"] || value.get("targetOperationId").is_some() { return Err(error("INVALID_ARGUMENT")); }
        } else if value.get("item").is_some() { return Err(error("INVALID_ARGUMENT")); }
        if action == "undo" { id(field(value, "targetOperationId")?)?; }
        else if value.get("targetOperationId").is_some() { return Err(error("INVALID_ARGUMENT")); }
    }
    Ok(())
}
fn validate_entity(value: &Value) -> Result<()> {
    object(value, &["item", "revision", "deleted"])?;
    validate_item(field(value, "item")?)?;
    if integer(field(value, "revision")?, MAX_INTEGER)? < 1 || !value["deleted"].is_boolean() { return Err(error("INVALID_ARGUMENT")); }
    Ok(())
}
pub fn validate_legacy_items(value: &Value) -> Result<()> {
    let items = value.as_array().filter(|items| items.len() <= MAX_ITEMS).ok_or(error("INVALID_ARGUMENT"))?;
    let mut ids = std::collections::HashSet::new();
    for item in items {
        validate_item(item)?;
        if !ids.insert(id(&item["id"])?) { return Err(error("INVALID_ARGUMENT")); }
    }
    Ok(())
}
fn validate_snapshot(value: &Value, paper_id: &str) -> Result<()> {
    let validate = || -> Result<()> {
        object(value, &["format", "paperId", "documentRevision", "revision", "entities", "operations"])?;
        if value["format"] != 1 || value["paperId"] != paper_id { return Err(error("INVALID_ARGUMENT")); }
        version(&value["documentRevision"])?;
        let revision = integer(&value["revision"], MAX_INTEGER)?;
        let entities = value["entities"].as_object().ok_or(error("INVALID_ARGUMENT"))?;
        let ops = value["operations"].as_object().ok_or(error("INVALID_ARGUMENT"))?;
        if entities.len() > MAX_ITEMS || ops.len() > MAX_OPERATIONS || ops.len() as u64 != revision { return Err(error("INVALID_ARGUMENT")); }
        for (key, entity) in entities {
            validate_entity(entity)?;
            if entity["item"]["id"] != key.as_str() { return Err(error("INVALID_ARGUMENT")); }
        }
        for (key, receipt) in ops {
            object(receipt, &["scopeId", "operationId", "fingerprint", "result", "before"])?;
            let scope_id = id(&receipt["scopeId"])?; let operation_id = id(&receipt["operationId"])?;
            let fingerprint = string(&receipt["fingerprint"])?;
            if *key != receipt_key(scope_id, operation_id) || fingerprint.len() != 64 || !fingerprint.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) { return Err(error("INVALID_ARGUMENT")); }
            let result = &receipt["result"];
            object(result, &["status", "operationId", "paperId", "documentRevision", "storeRevision", "entity"])?;
            let op_revision = integer(&result["storeRevision"], MAX_INTEGER)?;
            if result["status"] != "applied" || result["operationId"] != operation_id || result["paperId"] != paper_id || result["documentRevision"] != value["documentRevision"] || op_revision < 1 || op_revision > revision { return Err(error("INVALID_ARGUMENT")); }
            validate_entity(&result["entity"])?;
            let note_id = string(&result["entity"]["item"]["id"])?;
            let current = entities.get(note_id).ok_or(error("INVALID_ARGUMENT"))?;
            if integer(&result["entity"]["revision"], MAX_INTEGER)? > integer(&current["revision"], MAX_INTEGER)? { return Err(error("INVALID_ARGUMENT")); }
            let before = field(receipt, "before")?;
            if !before.is_null() {
                validate_entity(before)?;
                if before["item"]["id"] != note_id || integer(&before["revision"], MAX_INTEGER)? + 1 != integer(&result["entity"]["revision"], MAX_INTEGER)? { return Err(error("INVALID_ARGUMENT")); }
            }
        }
        Ok(())
    };
    validate().map_err(|_| error("STORE_CORRUPT"))
}
fn public_snapshot(snapshot: &Value) -> Value {
    let mut keys: Vec<_> = snapshot["entities"].as_object().unwrap().keys().collect(); keys.sort();
    let items: Vec<_> = keys.into_iter().filter_map(|key| {
        let entity = &snapshot["entities"][key];
        if entity["deleted"] == true { return None; }
        let mut item = entity["item"].clone(); item["revision"] = entity["revision"].clone(); Some(item)
    }).collect();
    json!({"paperId": snapshot["paperId"], "documentRevision": snapshot["documentRevision"], "revision": snapshot["revision"], "items": items})
}
fn reject_links(path: &Path) -> Result<()> {
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) => {
                let mut linked = metadata.file_type().is_symlink();
                #[cfg(windows)] { use std::os::windows::fs::MetadataExt; linked |= metadata.file_attributes() & 0x400 != 0; }
                if linked { return Err(error("UNSAFE_PATH")); }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(_) => return Err(error("STORE_IO_ERROR")),
        }
    }
    Ok(())
}

pub struct NoteStore { root: PathBuf, clock: fn() -> u64 }
impl NoteStore {
    pub fn new(root: impl AsRef<Path>) -> Result<Self> {
        Self::with_clock(root, now)
    }
    /// Trusted clock dependency, used by deterministic expiry-boundary tests.
    /// This must never be selected from tool/request arguments in production.
    pub fn with_clock(root: impl AsRef<Path>, clock: fn() -> u64) -> Result<Self> {
        let root = root.as_ref();
        if !root.is_absolute() || root.components().any(|p| matches!(p, std::path::Component::ParentDir)) { return Err(error("INVALID_ARGUMENT")); }
        Ok(Self { root: root.to_path_buf(), clock })
    }
    fn file(&self, paper_id: &str) -> Result<PathBuf> {
        if !valid_id(paper_id) { return Err(error("INVALID_ARGUMENT")); }
        reject_links(&self.root)?;
        let file = self.root.join(format!("notes-{paper_id}.json")); reject_links(&file)?; Ok(file)
    }
    fn load(&self, file: &Path, paper_id: &str) -> Result<Value> {
        let mut handle = match fs::File::open(file) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(error("NOT_INITIALIZED")),
            Err(_) => return Err(error("STORE_IO_ERROR")),
        };
        let metadata = io(handle.metadata())?;
        if !metadata.is_file() || metadata.len() > MAX_BYTES as u64 { return Err(error("STORE_CORRUPT")); }
        let mut bytes = Vec::new(); io((&mut handle).take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes))?;
        if bytes.len() > MAX_BYTES { return Err(error("STORE_CORRUPT")); }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| error("STORE_CORRUPT"))?;
        validate_snapshot(&value, paper_id)?; Ok(value)
    }
    fn commit(&self, file: &Path, snapshot: &Value, scope: &Value, check: &dyn Fn() -> Result<()>) -> Result<()> {
        let bytes = serde_json::to_vec(snapshot).map_err(|_| error("INVALID_ARGUMENT"))?;
        if bytes.len() > MAX_BYTES { return Err(error("STORE_CAPACITY")); }
        let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let name = format!("{}.{}.{}.{}.tmp", file.file_name().unwrap().to_string_lossy(), std::process::id(), now(), sequence);
        let tmp = self.root.join(name);
        let commit = || -> Result<()> {
            let mut handle = io(OpenOptions::new().write(true).create_new(true).open(&tmp))?;
            io(handle.write_all(&bytes))?; io(handle.sync_all())?; drop(handle);
            authorize(scope, string(&snapshot["paperId"])?, "notes:write", (self.clock)())?;
            reject_links(file)?;
            check()?;
            io(fs::rename(&tmp, file)) // Never delete the previous snapshot first.
        };
        let result = commit();
        if result.is_err() { let _ = fs::remove_file(&tmp); }
        result
    }
    fn authorize_committed_result(&self, scope: &Value, paper_id: &str) -> Result<()> {
        authorize(scope, paper_id, "notes:write", (self.clock)()).map_err(|_| NoteStoreError {
            code: "COMMITTED_PERMISSION_DENIED",
            message: "The commit was saved, but its data cannot be returned after scope expiry. Reauthorize and query the original operation or initialized snapshot.",
        })
    }
    pub fn initialize(&self, input: &Value, scope: &Value) -> Result<Value> {
        self.initialize_checked(input, scope, &|| Ok(()))
    }
    pub fn initialize_checked(&self, input: &Value, scope: &Value, check: &dyn Fn() -> Result<()>) -> Result<Value> {
        object(input, &["paperId", "documentRevision", "legacyItems"])?;
        let paper_id = id(&input["paperId"])?; version(&input["documentRevision"])?;
        authorize(scope, paper_id, "notes:write", (self.clock)())?;
        let empty = vec![];
        let legacy = match input.get("legacyItems") { Some(items) => items.as_array().ok_or(error("INVALID_ARGUMENT"))?, None => &empty };
        if legacy.len() > MAX_ITEMS { return Err(error("INVALID_ARGUMENT")); }
        let mut entities = Map::new();
        for item in legacy {
            validate_item(item)?; let note_id = string(&item["id"])?;
            if entities.contains_key(note_id) { return Err(error("INVALID_ARGUMENT")); }
            entities.insert(note_id.to_string(), json!({"item": item, "revision":1, "deleted":false}));
        }
        let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        authorize(scope, paper_id, "notes:write", (self.clock)())?;
        reject_links(&self.root)?; io(fs::create_dir_all(&self.root))?;
        let file = self.file(paper_id)?;
        match fs::symlink_metadata(&file) {
            Ok(_) => return Err(error("ALREADY_INITIALIZED")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
            Err(_) => return Err(error("STORE_IO_ERROR")),
        }
        let snapshot = json!({"format":1,"paperId":paper_id,"documentRevision":input["documentRevision"],"revision":0,"entities":entities,"operations":{}});
        self.commit(&file, &snapshot, scope, check)?;
        self.authorize_committed_result(scope, paper_id)?;
        Ok(public_snapshot(&snapshot))
    }
    pub fn read(&self, paper_id: &str, scope: &Value) -> Result<Value> {
        if !valid_id(paper_id) { return Err(error("INVALID_ARGUMENT")); }
        authorize(scope, paper_id, "notes:read", (self.clock)())?;
        let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let snapshot = self.load(&self.file(paper_id)?, paper_id)?;
        authorize(scope, paper_id, "notes:read", (self.clock)())?; Ok(public_snapshot(&snapshot))
    }
    pub fn get_operation(&self, paper_id: &str, operation_id: &str, scope: &Value) -> Result<Value> {
        if !valid_id(paper_id) || !valid_id(operation_id) { return Err(error("INVALID_ARGUMENT")); }
        authorize(scope, paper_id, "notes:read", (self.clock)())?;
        let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let snapshot = self.load(&self.file(paper_id)?, paper_id)?;
        authorize(scope, paper_id, "notes:read", (self.clock)())?;
        let key = receipt_key(string(&scope["scopeId"])?, operation_id);
        snapshot["operations"].get(key).map(|receipt| receipt["result"].clone()).ok_or(error("OPERATION_NOT_FOUND"))
    }
    pub fn apply(&self, paper_id: &str, input: &Value, scope: &Value) -> Result<Value> {
        self.apply_checked(paper_id, input, scope, &|| Ok(()))
    }
    pub fn apply_checked(&self, paper_id: &str, input: &Value, scope: &Value, check: &dyn Fn() -> Result<()>) -> Result<Value> {
        self.apply_checked_with_undo_scope(paper_id, input, scope, check, None)
    }
    pub fn apply_checked_with_undo_scope(&self, paper_id: &str, input: &Value, scope: &Value, check: &dyn Fn() -> Result<()>,
        target_scope: Option<&str>) -> Result<Value>
    {
        if !valid_id(paper_id) { return Err(error("INVALID_ARGUMENT")); }
        validate_request(input)?; authorize(scope, paper_id, "notes:write", (self.clock)())?;
        let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        authorize(scope, paper_id, "notes:write", (self.clock)())?;
        let file = self.file(paper_id)?; let mut snapshot = self.load(&file, paper_id)?;
        let fingerprint = hash(canonical(input)?.as_bytes());
        let scope_id = string(&scope["scopeId"])?; let operation_id = string(&input["operationId"])?;
        let target_scope = target_scope.unwrap_or(scope_id);
        if !valid_id(target_scope) { return Err(error("INVALID_ARGUMENT")); }
        let key = receipt_key(scope_id, operation_id);
        if let Some(receipt) = snapshot["operations"].get(&key) {
            authorize(scope, paper_id, "notes:write", (self.clock)())?;
            if receipt["fingerprint"] != fingerprint { return Err(error("OPERATION_MISMATCH")); }
            return Ok(receipt["result"].clone());
        }
        if snapshot["documentRevision"] != input["documentRevision"] { return Err(error("DOCUMENT_CHANGED")); }
        let store_revision = integer(&snapshot["revision"], MAX_INTEGER)?;
        if snapshot["operations"].as_object().unwrap().len() >= MAX_OPERATIONS || store_revision == MAX_INTEGER { return Err(error("STORE_CAPACITY")); }
        let note_id = string(&input["noteId"])?; let action = string(&input["action"])?;
        let before = snapshot["entities"].get(note_id).cloned().unwrap_or(Value::Null);
        let after = if action == "create" {
            if !before.is_null() { return Err(error("ENTITY_EXISTS")); }
            if snapshot["entities"].as_object().unwrap().len() >= MAX_ITEMS { return Err(error("STORE_CAPACITY")); }
            json!({"item":input["item"],"revision":1,"deleted":false})
        } else {
            if before.is_null() { return Err(error("ENTITY_NOT_FOUND")); }
            let revision = integer(&before["revision"], MAX_INTEGER)?;
            if revision != integer(&input["expectedRevision"], MAX_INTEGER)? { return Err(error("REVISION_CONFLICT")); }
            if revision == MAX_INTEGER { return Err(error("STORE_CAPACITY")); }
            if action == "undo" {
                let target = receipt_key(target_scope, string(&input["targetOperationId"])?);
                let original = snapshot["operations"].get(target).ok_or(error("OPERATION_NOT_FOUND"))?;
                if original["result"]["entity"]["item"]["id"] != note_id || canonical(&original["result"]["entity"])? != canonical(&before)? { return Err(error("REVISION_CONFLICT")); }
                let mut restored = if original["before"].is_null() { let mut deleted = before.clone(); deleted["deleted"] = json!(true); deleted } else { original["before"].clone() };
                restored["revision"] = json!(revision + 1); restored
            } else {
                if before["deleted"] == true { return Err(error("ENTITY_DELETED")); }
                json!({"item":if action == "update" { &input["item"] } else { &before["item"] }, "revision":revision+1,"deleted":action == "delete"})
            }
        };
        snapshot["revision"] = json!(store_revision + 1);
        snapshot["entities"][note_id] = after.clone();
        let result = json!({"status":"applied","operationId":operation_id,"paperId":paper_id,"documentRevision":snapshot["documentRevision"],"storeRevision":store_revision+1,"entity":after});
        snapshot["operations"][&key] = json!({"scopeId":scope_id,"operationId":operation_id,"fingerprint":fingerprint,"result":result,"before":before});
        self.commit(&file, &snapshot, scope, check)?;
        self.authorize_committed_result(scope, paper_id)?;
        Ok(result)
    }
}
