use crate::integration_notes::{validate_legacy_items, NoteStore, NoteStoreError};
use crate::integration_registry::execute_registry_command;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

#[path = "integration_library_fs.rs"]
mod libfs;
#[path = "integration_library_changes.rs"]
mod changes;
#[path = "integration_library_folders.rs"]
mod folders;
#[path = "integration_library_import.rs"]
mod import;
#[path = "integration_download.rs"]
pub mod download;
use folders::folder_action;
use libfs::*;
pub use libfs::{lock_library, LibraryLock};

const ROOT: &str = "codex-integration-v1";
const LIMIT: usize = 20_000;
const MAX_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Debug)]
pub struct LibraryError {
    pub code: &'static str,
    pub message: &'static str,
}
impl LibraryError {
    pub fn new(code: &'static str) -> Self { Self { code, message: code } }
}
impl std::fmt::Display for LibraryError {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { out.write_str(self.message) }
}
impl std::error::Error for LibraryError {}
impl From<NoteStoreError> for LibraryError {
    fn from(error: NoteStoreError) -> Self { Self { code: error.code, message: error.message } }
}
type Result<T> = std::result::Result<T, LibraryError>;
type Check<'a> = &'a dyn Fn() -> Result<()>;
fn err(code: &'static str) -> LibraryError { LibraryError::new(code) }
fn unchecked() -> Result<()> { Ok(()) }
fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 }
fn text(value: &Value) -> Result<&str> { value.as_str().ok_or(err("INVALID_ARGUMENT")) }
fn number(value: &Value) -> Result<u64> {
    value.as_u64().filter(|num| *num <= MAX_INTEGER).ok_or(err("INVALID_ARGUMENT"))
}
fn id(value: &Value) -> Result<&str> {
    let text = text(value)?;
    let mut chars = text.bytes();
    if text.len() > 96 || !chars.next().is_some_and(|byte| byte.is_ascii_alphanumeric())
        || !chars.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(err("INVALID_ARGUMENT"));
    }
    Ok(text)
}
fn keys(value: &Value, allowed: &[&str]) -> Result<()> {
    if value.as_object().is_some_and(|fields| fields.keys().all(|key| allowed.contains(&key.as_str()))) { Ok(()) }
    else { Err(err("INVALID_ARGUMENT")) }
}
fn canonical(value: &Value) -> String {
    match value {
        Value::Number(number) => {
            let value = number.as_f64().unwrap_or_default();
            format!("n{:016x}", if value == 0.0 { 0 } else { value.to_bits() })
        },
        Value::Array(parts) => format!("[{}]", parts.iter().map(canonical).collect::<Vec<_>>().join(",")),
        Value::Object(fields) => {
            let mut fields: Vec<_> = fields.iter().collect();
            fields.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
            format!("{{{}}}", fields.into_iter().map(|(key, value)| {
                format!("{}:{}", serde_json::to_string(key).unwrap(), canonical(value))
            }).collect::<Vec<_>>().join(","))
        },
        _ => value.to_string(),
    }
}
fn digest(value: &Value) -> String { hash(canonical(value).as_bytes()) }
fn has_scope(actor: &Value, paper: &str) -> bool {
    actor["paperIds"] == "*" || actor["paperIds"].as_array().is_some_and(|ids| ids.iter().any(|id| id == paper))
}
fn authorize(actor: &Value, capability: &str, paper: Option<&str>, check: Check) -> Result<()> {
    let permits = actor["capabilities"].as_array().is_some_and(|caps| {
        caps.iter().any(|cap| cap == "read") && caps.iter().any(|cap| cap == capability)
    });
    if !permits || number(&actor["expiresAt"]).unwrap_or_default() <= now() || paper.is_some_and(|paper| !has_scope(actor, paper)) {
        return Err(err("PERMISSION_DENIED"));
    }
    id(&actor["scopeId"])?;
    check()
}
fn local_admin(actor: &Value, check: Check) -> Result<()> {
    authorize(actor, "read", None, check)?;
    if actor["localAdmin"] != true || actor["paperIds"] != "*" { return Err(err("PERMISSION_DENIED")); }
    Ok(())
}
fn full_internal(actor: &Value) -> bool {
    actor["internal"] == true && actor["paperIds"] == "*"
        && actor["capabilities"].as_array().is_some_and(|caps| caps.iter().any(|cap| cap == "library:write"))
}
fn note_actor(actor: &Value, paper: &Value, write: bool) -> Value {
    let capabilities = if write { vec!["notes:read", "notes:write"] } else { vec!["notes:read"] };
    json!({"scopeId": actor["scopeId"], "paperIds": [paper["paperId"]], "expiresAt": actor["expiresAt"], "capabilities": capabilities})
}
fn note_check(check: Check) -> std::result::Result<(), NoteStoreError> {
    check().map_err(|error| NoteStoreError { code: error.code, message: error.message })
}
fn execute(registry: &Value, command: &Value) -> Result<Value> {
    let response = execute_registry_command(registry, command);
    if response["ok"] == true { return Ok(response); }
    let code = match response["error"]["code"].as_str() {
        Some("CAPACITY_EXCEEDED") => "CAPACITY_EXCEEDED",
        Some("REVISION_EXHAUSTED") => "REVISION_EXHAUSTED",
        Some("PAPER_NOT_FOUND") => "PAPER_NOT_FOUND",
        Some("NEEDS_RECONCILIATION") => "NEEDS_RECONCILIATION",
        Some("AMBIGUOUS_LEGACY_ID") => "AMBIGUOUS_LEGACY_ID",
        Some("DUPLICATE_PATH") => "DUPLICATE_PATH",
        _ => "INVALID_ARGUMENT",
    };
    Err(err(code))
}
fn task_key(actor: &Value, operation: &Value) -> Result<String> {
    Ok(hash(format!("{}\0{}", id(&actor["scopeId"])?, id(operation)?).as_bytes()))
}
fn legacy_name(value: &str) -> Result<&str> {
    if value.is_empty() || value.len() > 256 || value.chars().any(|ch| "\\/:".contains(ch) || ch <= '\u{1f}' || ch == '\u{7f}') {
        return Err(err("INVALID_ARGUMENT"));
    }
    Ok(value)
}
fn revision(value: &Value) -> Result<&str> {
    let name = text(value)?;
    let digits = name.strip_prefix("rev_").ok_or(err("INVALID_ARGUMENT"))?;
    if digits.starts_with('0') || !digits.bytes().all(|digit| digit.is_ascii_digit())
        || !digits.parse::<u64>().is_ok_and(|number| number > 0 && number <= MAX_INTEGER)
    {
        return Err(err("INVALID_ARGUMENT"));
    }
    Ok(name)
}
fn next(value: &mut Value) -> Result<()> {
    let num = number(value)?;
    if num == MAX_INTEGER { return Err(err("REVISION_EXHAUSTED")); }
    *value = json!(num + 1);
    Ok(())
}
fn utf16_compare(a: &str, b: &str) -> std::cmp::Ordering { a.encode_utf16().cmp(b.encode_utf16()) }
fn is_annotation(item: &Value) -> bool {
    item.get("source").is_none() && item["page"].as_u64().is_some_and(|page| page >= 1)
        && item["rects"].as_array().is_some_and(|rects| !rects.is_empty())
}
fn extra_capabilities(method: &str, action: &str, item: &Value, previous: &Value, target_record: &Value) -> Result<Vec<&'static str>> {
    if action == "undo" {
        return Ok(target_record["extraCapabilities"].as_array().into_iter().flatten().filter_map(|value| {
            match value.as_str() { Some("annotations:write") => Some("annotations:write"), Some("notes:write") => Some("notes:write"), _ => None }
        }).collect());
    }
    if method.ends_with("_annotation") {
        if (action != "create" && !previous.is_null() && !is_annotation(previous)) || action != "delete" && !is_annotation(item) {
            return Err(err("INVALID_ARGUMENT"));
        }
        let before = previous["note"].as_str().unwrap_or("");
        let after = if action == "delete" { "" } else { text(&item["note"])? };
        if before != after { return Ok(vec!["notes:write"]); }
    } else if (is_annotation(previous) || is_annotation(item))
        && (action != "update" || !is_annotation(previous) || !is_annotation(item)
            || previous["page"] != item["page"] || canonical(&previous["rects"]) != canonical(&item["rects"]))
    {
        return Ok(vec!["annotations:write"]);
    }
    Ok(Vec::new())
}

pub struct IntegrationLibrary {
    data: PathBuf,
    papers: PathBuf,
    service: Mutex<Option<Service>>,
}
impl IntegrationLibrary {
    pub fn new(data: PathBuf, papers: PathBuf) -> Self { Self { data, papers, service: Mutex::new(None) } }
    fn run<T>(&self, task: impl FnOnce(&mut Service) -> Result<T>) -> Result<T> {
        let mut guard = self.service.lock().map_err(|_| err("LIBRARY_IO_ERROR"))?;
        if guard.is_none() { *guard = Some(Service::load(&self.data, &self.papers)?); }
        let service = guard.as_mut().unwrap();
        let result = service.recover(false).and_then(|_| task(service));
        if result.is_err() { *guard = None; }
        result
    }
    pub fn call(&self, method: &str, params: &Value, actor: &Value) -> Result<Value> {
        self.call_checked(method, params, actor, &unchecked)
    }
    pub fn call_checked(&self, method: &str, params: &Value, actor: &Value, check: Check) -> Result<Value> {
        authorize(actor, "read", None, check)?;
        self.run(|service| service.call(method, params, actor, check))
    }
    pub fn migration_enabled(&self) -> Result<bool> {
        self.run(|service| Ok(service.value["migration"]["enabled"] == true))
    }
    /// `/api/pdf` 用：返回已校验、已打开的 PDF 文件句柄与总长度，调用方按 Range 直接读磁盘。
    /// 不把整本读进内存，也不为每个请求重扫整库——封面和 pdf.js 的分块请求会同时来几十个，
    /// 排在同一把库锁后面，每个都扫描 / 读全文 / 重算哈希的话，书架空闲时就一直卡。
    pub fn open_pdf(&self, params: &Value, actor: &Value, check: Check) -> Result<(fs::File, u64)> {
        keys(params, &["paperId", "documentRevision"])?;
        let paper_id = id(&params["paperId"])?;
        let requested = revision(&params["documentRevision"])?;
        authorize(actor, "read", Some(paper_id), check)?;
        self.run(|service| {
            // 先走快路径：用上次扫描登记的路径和缓存的哈希，只 stat 一下身份戳。
            // 任何一步对不上（文件换了、被移动、版本变了）就扫描一次再按原规则完整校验。
            let opened = match service.open_registered_pdf(paper_id, &requested, false) {
                Ok(opened) => opened,
                Err(_) => service.open_registered_pdf(paper_id, &requested, true)?,
            };
            authorize(actor, "read", Some(paper_id), check)?;
            Ok(opened)
        })
    }
    pub fn import_pdf(&self, destination: &str, bytes: &[u8], operation_id: &str, actor: &Value) -> Result<Value> {
        local_admin(actor, &unchecked)?;
        self.run(|service| service.import_pdf(destination, bytes, operation_id, actor))
    }
    pub fn legacy_notes(&self, params: &Value, actor: &Value) -> Result<Value> {
        local_admin(actor, &unchecked)?;
        self.run(|service| service.legacy_notes(params, actor))
    }
    pub fn pin_pdf_checked(&self, params: &Value, actor: &Value, check: Check) -> Result<Vec<u8>> {
        keys(params, &["paperId", "documentRevision"])?;
        let paper_id = id(&params["paperId"])?;
        let requested = revision(&params["documentRevision"])?;
        authorize(actor, "read", Some(paper_id), check)?;
        self.run(|service| {
            service.scan()?;
            let paper = service.raw_paper(paper_id, false)?;
            if paper["documentRevision"] != requested { return Err(err("DOCUMENT_CHANGED")); }
            let path = service.papers.join(pdf_path(text(&paper["path"])?, false)?);
            let (verified, bytes) = read_verified(&path, MAX_PDF, true, true, None)?;
            if paper["contentHash"] != format!("sha256:{}", verified.hash) { return Err(err("DOCUMENT_CHANGED")); }
            authorize(actor, "read", Some(paper_id), check)?;
            Ok(bytes)
        })
    }
}

struct Service {
    data: PathBuf,
    papers: PathBuf,
    root: PathBuf,
    file: PathBuf,
    value: Value,
    cache: HashMap<PathBuf, VerifiedPdf>,
}
impl Service {
    /// 打开 `paper_id` 对应的 PDF 并核对身份：`rescan=false` 用已登记的路径与缓存的哈希，
    /// 只 stat 一次；`rescan=true` 先扫描整库，行为与改动前完全一致。
    fn open_registered_pdf(&mut self, paper_id: &str, requested: &str, rescan: bool) -> Result<(fs::File, u64)> {
        if rescan { self.scan()?; }
        let (path, expected) = {
            let paper = self.raw_paper(paper_id, false)?;
            if paper["documentRevision"] != requested { return Err(err("DOCUMENT_CHANGED")); }
            (self.papers.join(pdf_path(text(&paper["path"])?, false)?), paper["contentHash"].clone())
        };
        let (verified, _) = read_verified(&path, MAX_PDF, false, true, self.cache.get(&path))?;
        if expected != format!("sha256:{}", verified.hash) { return Err(err("DOCUMENT_CHANGED")); }
        let total = verified.stamp.length;
        self.cache.insert(path.clone(), verified.clone());
        Ok((open_verified(&path, MAX_PDF, &verified)?, total))
    }
    fn legacy_notes(&mut self, params: &Value, actor: &Value) -> Result<Value> {
        local_admin(actor, &unchecked)?;
        keys(params, &["legacyDocId", "paperId", "action", "items"])?;
        let alias = legacy_name(text(&params["legacyDocId"])?)?;
        let action = text(&params["action"])?;
        if !matches!(action, "read" | "write" | "delete") { return Err(err("INVALID_ARGUMENT")); }
        let migration = &self.value["migration"];
        if migration["enabled"] == true {
            let aliases = self.alias_owners();
            let paper_id = params["paperId"].as_str().or_else(|| aliases.get(alias).and_then(Value::as_str));
            if let Some(paper_id) = paper_id {
                if action != "read" { return Err(err("ENTITY_WRITE_REQUIRED")); }
                self.scan()?;
                let paper = self.raw_paper(paper_id, false)?;
                return Ok(self.prepare_notes(paper, actor, "read", &unchecked)?.2);
            }
            if aliases.contains_key(alias) { return Err(err("AMBIGUOUS_LEGACY_ID")); }
        } else {
            if params.get("paperId").is_some() { return Err(err("MIGRATION_REQUIRED")); }
            if !migration.is_null() && action != "read" { return Err(err("MIGRATION_PENDING")); }
        }
        let file = self.data.join(format!("notes-{alias}.json"));
        let metadata = optional_metadata(&file)?;
        if action == "read" {
            let items = if metadata.is_none() { json!([]) } else { read_json(&file)?.0 };
            return Ok(json!({"items": items}));
        }
        let check = || local_admin(actor, &unchecked);
        if action == "write" {
            if !params["items"].is_array() { return Err(err("INVALID_ARGUMENT")); }
            write_json(&file, &params["items"], &check)?;
        } else if let Some(metadata) = metadata {
            let chain = directory(&self.data)?;
            let stamp = stat(&file, &metadata)?;
            regular(&metadata, &stamp, MAX_JSON, 1)?;
            validate_chain(&chain)?;
            check()?;
            io_error(fs::remove_file(file))?;
        }
        Ok(json!({"ok": true}))
    }
    fn load(data: &Path, papers: &Path) -> Result<Self> {
        let data = root_path(data)?;
        let papers = root_path(papers)?;
        if data == papers { return Err(err("UNSAFE_PATH")); }
        let root = subdirectory(&data, ROOT)?;
        let file = root.join("library.json");
        let cache = load_hash_cache(&root, &papers);
        let mut service = Self { data, papers, root, file, value: Value::Null, cache };
        if optional_metadata(&service.file)?.is_some() {
            let (value, _) = read_json(&service.file)?;
            if value["format"] != 1 || !value["plans"].is_object() || !value["removed"].is_object() || !value["operations"].is_object()
                || value.get("migration").is_none() || value.get("pending").is_none()
                || execute(&value["registry"], &json!({"type": "migrationPlan", "legacyDocIds": []})).is_err()
            {
                return Err(err("STORE_CORRUPT"));
            }
            service.value = value;
        } else {
            let registry = execute(&Value::Null, &json!({"type": "init", "libraryId": new_id("lib_")?}))?["registry"].clone();
            service.save(json!({"format": 1, "registry": registry, "migration": null, "plans": {}, "removed": {}, "operations": {}, "pending": null}),
                &unchecked)?;
        }
        Ok(service)
    }
    fn save(&mut self, state: Value, check: Check) -> Result<()> {
        write_json(&self.file, &state, check)?;
        self.value = state;
        Ok(())
    }
    fn papers(&self) -> &[Value] { self.value["registry"]["papers"].as_array().unwrap() }
    fn scan(&mut self) -> Result<Value> {
        let mut scan = Scanner { papers: &self.papers, known: &self.cache, cache: HashMap::new(), visited: 0, entries: Vec::new(), skipped: Vec::new() };
        scan.walk("")?;
        let Scanner { cache, mut entries, skipped, .. } = scan;
        if !same_hash_cache(&self.cache, &cache) { save_hash_cache(&self.root, &self.papers, &cache); }
        self.cache = cache;
        let known: BTreeSet<_> = self.papers().iter().map(|paper| paper["pathKey"].as_str().unwrap()).collect();
        for item in &mut entries {
            if !known.contains(text(&item["pathKey"])?) { item["newPaperId"] = json!(new_id("paper_")?); }
        }
        let registry = &self.value["registry"];
        let result = execute(registry, &json!({"type": "reconcile", "expectedRegistryRevision": registry["revision"], "complete": true, "entries": entries}))?;
        if result["result"]["changed"] == true {
            let mut state = self.value.clone();
            state["registry"] = result["registry"].clone();
            self.save(state, &unchecked)?;
        }
        Ok(json!(skipped))
    }
    fn raw_paper(&self, paper_id: &str, allow_removed: bool) -> Result<&Value> {
        let paper = self.papers().iter().find(|paper| paper["paperId"] == paper_id).ok_or(err("PAPER_NOT_FOUND"))?;
        if paper["status"] != "active" && !(allow_removed && self.value["removed"].get(paper_id).is_some()) {
            return Err(err("NEEDS_RECONCILIATION"));
        }
        Ok(paper)
    }
    fn alias_owners(&self) -> Map<String, Value> {
        let mut aliases = Map::new();
        if let Some(frozen) = self.value["migration"]["aliases"].as_object().filter(|_| self.value["migration"]["enabled"] == true) {
            aliases = frozen.clone();
        } else {
            for paper in self.papers() {
                for alias in paper["legacyDocIds"].as_array().unwrap() {
                    let alias = alias.as_str().unwrap();
                    let owner = if aliases.contains_key(alias) { Value::Null } else { paper["paperId"].clone() };
                    aliases.insert(alias.to_owned(), owner);
                }
            }
        }
        if let Some(assigned) = self.value["migration"]["assignments"].as_object() {
            for (alias, paper_id) in assigned { aliases.insert(alias.clone(), paper_id.clone()); }
        }
        aliases
    }
    fn public_paper_with(&self, paper: &Value, aliases: &Map<String, Value>) -> Value {
        let path = paper["path"].as_str().unwrap();
        let paper_id = paper["paperId"].as_str().unwrap();
        let name = path.rsplit('/').next().unwrap();
        let alias = paper["legacyDocIds"][0].as_str().unwrap();
        let legacy = if aliases.get(alias) == Some(&paper["paperId"]) { json!(alias) } else { Value::Null };
        let ready = self.value["migration"]["enabled"] == true && paper["status"] == "active"
            && !self.value["migration"]["blockedPaperIds"].as_array().is_some_and(|blocked| blocked.contains(&paper["paperId"]));
        let status = if self.value["removed"].get(paper_id).is_some() { json!("removed") } else { paper["status"].clone() };
        json!({"libraryId": self.value["registry"]["libraryId"], "paperId": paper_id, "path": path, "relativePath": path,
            "name": name, "title": &name[..name.len()-4], "documentRevision": paper["documentRevision"],
            "locationRevision": paper["locationRevision"], "legacyDocIds": paper["legacyDocIds"], "legacyDocId": legacy,
            "notesReady": ready, "status": status})
    }
    fn public_paper(&self, paper: &Value) -> Value { self.public_paper_with(paper, &self.alias_owners()) }
    fn status(&self, skipped: Value) -> Value {
        let blocked = self.value["migration"]["blockedPaperIds"].as_array().cloned().unwrap_or_default();
        json!({"libraryId": self.value["registry"]["libraryId"], "registryRevision": self.value["registry"]["revision"],
            "migrationEnabled": self.value["migration"]["enabled"] == true, "migrationPending": self.value["migration"]["enabled"] == false,
            "blockedPaperIds": blocked, "aliasOwners": self.alias_owners(), "skipped": skipped})
    }
    fn journal(&self, actor: &Value, params: &Value, method: &str) -> Result<(String, String, bool)> {
        let key = task_key(actor, &params["operationId"])?;
        let fingerprint = digest(&json!({"method": method, "params": params}));
        let operations = self.value["operations"].as_object().unwrap();
        if let Some(record) = operations.get(&key) {
            if record["fingerprint"] != fingerprint { return Err(err("OPERATION_MISMATCH")); }
        } else if operations.len() >= LIMIT { return Err(err("STORE_CAPACITY")); }
        let exists = operations.contains_key(&key);
        Ok((key, fingerprint, exists))
    }
    fn note_store(&self, version: &Value, existing: bool) -> Result<NoteStore> {
        let version = revision(version)?;
        let root = if existing { self.root.join("notes").join(version) } else { subdirectory(&subdirectory(&self.root, "notes")?, version)? };
        Ok(NoteStore::new(root)?)
    }
    fn prepare_notes(&self, paper: &Value, actor: &Value, capability: &str, check: Check) -> Result<(NoteStore, Value, Value)> {
        if self.public_paper(paper)["notesReady"] != true {
            return Err(err(if self.value["migration"]["enabled"] == true { "AMBIGUOUS_LEGACY_ID" } else { "MIGRATION_REQUIRED" }));
        }
        let paper_id = text(&paper["paperId"])?;
        let write = capability != "read";
        let assert = || authorize(actor, capability, Some(paper_id), check);
        assert()?;
        let notes = self.note_store(&paper["documentRevision"], !write)?;
        let scope = note_actor(actor, paper, write);
        let snapshot = match notes.read(paper_id, &scope) {
            Ok(snapshot) => snapshot,
            Err(error) if error.code == "NOT_INITIALIZED" && !write => {
                json!({"paperId": paper_id, "documentRevision": paper["documentRevision"], "revision": 0, "items": []})
            },
            Err(error) if error.code == "NOT_INITIALIZED" => notes.initialize_checked(
                &json!({"paperId": paper_id, "documentRevision": paper["documentRevision"]}), &scope, &|| note_check(&assert))?,
            Err(error) => return Err(error.into()),
        };
        Ok((notes, scope, snapshot))
    }
    fn operation(&self, params: &Value, actor: &Value, check: Check) -> Result<Value> {
        let key = task_key(actor, &params["operationId"])?;
        let record = self.value["operations"].get(&key).ok_or(err("OPERATION_NOT_FOUND"))?;
        if params.get("paperId").is_some_and(|paper| paper != &record["paperId"]) { return Err(err("OPERATION_NOT_FOUND")); }
        let paper_id = record["paperId"].as_str();
        if paper_id.is_none() && actor["paperIds"] != "*" { return Err(err("PERMISSION_DENIED")); }
        authorize(actor, "read", paper_id, check)?;
        if record["kind"] == "library" && record.get("result").is_some() { return Ok(record["result"].clone()); }
        if record["kind"] != "note" { return Err(err("OPERATION_NOT_FOUND")); }
        let notes = self.note_store(&record["documentRevision"], true)?;
        let result = notes.get_operation(paper_id.ok_or(err("STORE_CORRUPT"))?, id(&params["operationId"])?, &note_actor(actor, record, false))?;
        authorize(actor, "read", paper_id, check)?;
        Ok(result)
    }
    fn admin_operation(&self, params: &Value, actor: &Value, check: Check) -> Result<Value> {
        keys(params, &["scopeId", "operationId", "paperId"])?;
        local_admin(actor, check)?;
        let mut actor = actor.clone();
        actor["scopeId"] = json!(id(&params["scopeId"])?);
        self.operation(params, &actor, check)
    }
    fn list_operations(&self, params: &Value, actor: &Value, check: Check) -> Result<Value> {
        keys(params, &["limit"])?;
        local_admin(actor, check)?;
        let limit = params.get("limit").map(number).transpose()?.unwrap_or(50) as usize;
        if !(1..=100).contains(&limit) { return Err(err("INVALID_ARGUMENT")); }
        let mut records: Vec<_> = self.value["operations"].as_object().unwrap().values().filter(|record| {
            record["scopeId"].is_string() && record["operationId"].is_string() && record["createdAt"].is_number()
        }).collect();
        records.sort_by(|a, b| b["createdAt"].as_u64().cmp(&a["createdAt"].as_u64()).then_with(|| {
            b["operationId"].as_str().cmp(&a["operationId"].as_str())
        }));
        let mut operations = Vec::new();
        let mut read_actor = actor.clone();
        for record in records.into_iter().take(limit) {
            read_actor["scopeId"] = record["scopeId"].clone();
            let status = match self.operation(record, &read_actor, check) {
                Ok(result) => result["status"].clone(),
                Err(error) if matches!(error.code, "OPERATION_NOT_FOUND" | "NOT_INITIALIZED") => json!("pending"),
                Err(error) => return Err(error),
            };
            operations.push(json!({"scopeId": record["scopeId"], "operationId": record["operationId"], "paperId": record["paperId"],
                "documentRevision": record["documentRevision"], "kind": record["kind"], "createdAt": record["createdAt"],
                "method": record["method"], "status": status}));
        }
        local_admin(actor, check)?;
        Ok(json!({"operations": operations}))
    }
    fn note_mutation(&mut self, method: &str, action: &str, params: &Value, actor: &Value, check: Check, skipped: Value) -> Result<Value> {
        let admin = method == "undo_operation";
        let mut fields = vec!["paperId", "documentRevision", "operationId", "noteId", "expectedRevision", "item", "targetOperationId"];
        if admin { fields.push("scopeId"); local_admin(actor, check)?; }
        keys(params, &fields)?;
        let paper_id = id(&params["paperId"])?;
        let mut target_actor = actor.clone();
        if admin { target_actor["scopeId"] = json!(id(&params["scopeId"])?); }
        let target_record = if action == "undo" { self.value["operations"][task_key(&target_actor, &params["targetOperationId"])?].clone() }
            else { Value::Null };
        let capability = if method.ends_with("_annotation") || target_record["capability"] == "annotations:write" {
            "annotations:write"
        } else { "notes:write" };
        let assert = || authorize(actor, capability, Some(paper_id), check);
        assert()?;
        let (key, fingerprint, exists) = self.journal(actor, params, method)?;
        if exists {
            match self.operation(params, actor, check) {
                Ok(result) => return Ok(result),
                Err(error) if error.code != "OPERATION_NOT_FOUND" => return Err(error),
                _ => {},
            }
        }
        let paper = self.raw_paper(paper_id, false)?.clone();
        if params["documentRevision"] != paper["documentRevision"] { return Err(err("DOCUMENT_CHANGED")); }
        self.ensure_codex_migration(actor, check, skipped)?;
        let (notes, scope, snapshot) = self.prepare_notes(&paper, actor, capability, check)?;
        let existing = snapshot["items"].as_array().unwrap().iter().find(|item| item["id"] == params["noteId"]).unwrap_or(&Value::Null);
        if action == "undo" && (target_record["paperId"] != paper_id || target_record["kind"] != "note") {
            return Err(err("OPERATION_NOT_FOUND"));
        }
        let extra = extra_capabilities(method, action, &params["item"], existing, &target_record)?;
        let assert = || {
            assert()?;
            for capability in &extra { authorize(actor, capability, Some(paper_id), check)?; }
            Ok(())
        };
        assert()?;
        if !exists {
            let mut state = self.value.clone();
            state["operations"][key] = json!({"kind": "note", "paperId": paper_id, "documentRevision": paper["documentRevision"], "fingerprint": fingerprint,
                "scopeId": actor["scopeId"], "operationId": params["operationId"], "createdAt": now(), "method": method, "capability": capability,
                "extraCapabilities": extra});
            self.save(state, &assert)?;
        }
        let mut request = params.clone();
        request.as_object_mut().unwrap().remove("paperId");
        request.as_object_mut().unwrap().remove("scopeId");
        request["action"] = json!(action);
        let result = notes.apply_checked_with_undo_scope(paper_id, &request, &scope, &|| note_check(&assert), target_actor["scopeId"].as_str())?;
        assert().map_err(|_| err("COMMITTED_PERMISSION_DENIED"))?;
        Ok(result)
    }
    fn preview_migration(&self, skipped: &Value) -> Result<(Value, BTreeMap<String, Value>)> {
        let mut names = Vec::new();
        for entry in io_error(fs::read_dir(&self.data))? {
            let name = io_error(entry)?.file_name();
            if let Some(name) = name.to_str().filter(|name| name.starts_with("notes-") && name.ends_with(".json")) {
                names.push(name.to_owned());
            }
        }
        if names.len() > LIMIT { return Err(err("CAPACITY_EXCEEDED")); }
        names.sort_by(|a, b| utf16_compare(a, b));
        let mut entries = Vec::new();
        let mut candidates: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        let mut imports = BTreeMap::new();
        let mut aliases: BTreeMap<&str, Vec<&Value>> = BTreeMap::new();
        for paper in self.papers() {
            for alias in paper["legacyDocIds"].as_array().unwrap() {
                aliases.entry(alias.as_str().unwrap()).or_default().push(paper);
            }
        }
        for name in names {
            let alias = legacy_name(&name[6..name.len()-5])?;
            let pages = aliases.get(alias).map(Vec::as_slice).unwrap_or(&[]);
            let candidate_ids: Vec<_> = pages.iter().map(|paper| &paper["paperId"]).collect();
            let mut source = Value::Null;
            let mut status = match pages {
                [] => "unresolved",
                [paper] if paper["status"] == "active" => "mapped",
                _ => "needs_reconciliation",
            };
            if status == "mapped" || status == "needs_reconciliation" {
                match read_json(&self.data.join(&name)) {
                    Ok((value, hash)) if validate_legacy_items(&value).is_ok() => {
                        source = json!(hash);
                        imports.insert(alias.to_owned(), value);
                        if status == "mapped" {
                            candidates.entry(text(&pages[0]["paperId"])?).or_default().push(entries.len());
                        }
                    },
                    Ok(_) => status = "invalid_source",
                    Err(error) if matches!(error.code, "UNSAFE_PATH" | "STORE_CORRUPT" | "FILE_TOO_LARGE") => status = "invalid_source",
                    Err(error) => return Err(error),
                }
            }
            entries.push(json!({"legacyDocId": alias, "status": status, "candidatePaperIds": candidate_ids, "sourceHash": source}));
        }
        for indexes in candidates.values().filter(|indexes| indexes.len() > 1) {
            for &i in indexes { entries[i]["status"] = json!("needs_reconciliation"); }
        }
        let blocked: BTreeSet<_> = entries.iter().filter(|entry| entry["status"] != "mapped").flat_map(|entry| {
            entry["candidatePaperIds"].as_array().unwrap().iter().map(|id| id.as_str().unwrap())
        }).collect();
        let mut summary = json!({"libraryId": self.value["registry"]["libraryId"], "registryRevision": self.value["registry"]["revision"],
            "entries": entries, "blockedPaperIds": blocked, "skipped": skipped});
        summary["digest"] = json!(digest(&summary));
        summary["migrationEnabled"] = json!(self.value["migration"]["enabled"] == true);
        Ok((summary, imports))
    }
    fn ensure_codex_migration(&mut self, actor: &Value, check: Check, skipped: Value) -> Result<()> {
        if self.value["migration"]["enabled"] == true || !full_internal(actor) { return Ok(()); }
        let (preview, _) = self.preview_migration(&skipped)?;
        let entries = preview["entries"].as_array().unwrap();
        if entries.iter().any(|entry| entry["status"] == "invalid_source") { return Err(err("INVALID_LEGACY_NOTE_SOURCE")); }
        if entries.iter().any(|entry| entry["status"] == "unresolved") { return Err(err("UNMAPPED_LEGACY_NOTES")); }
        if !preview["blockedPaperIds"].as_array().unwrap().is_empty() { return Err(err("AMBIGUOUS_LEGACY_ID")); }
        if !entries.is_empty() && !skipped.as_array().unwrap().is_empty() { return Err(err("INCOMPLETE_MIGRATION_SCAN")); }
        self.enable_migration(&json!({"digest": preview["digest"]}), actor, check, skipped, true)?;
        Ok(())
    }
    fn check_migrated_snapshot(notes: &NoteStore, paper: &Value, scope: &Value, items: &Value, required: bool) -> Result<()> {
        let snapshot = match notes.read(text(&paper["paperId"])?, scope) {
            Ok(snapshot) => snapshot,
            Err(error) if error.code == "NOT_INITIALIZED" && !required => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        let mut expected = items.as_array().unwrap().clone();
        for item in &mut expected { item["revision"] = json!(1); }
        expected.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        if snapshot["documentRevision"] != paper["documentRevision"] || snapshot["revision"] != 0
            || digest(&snapshot["items"]) != digest(&json!(expected)) { return Err(err("LEGACY_NOTE_SNAPSHOT_CONFLICT")); }
        Ok(())
    }
    fn enable_migration(&mut self, params: &Value, actor: &Value, check: Check, skipped: Value, automatic: bool) -> Result<Value> {
        if self.value["migration"]["enabled"] == true {
            if self.value["migration"]["digest"] != params["digest"] { return Err(err("MIGRATION_ALREADY_ENABLED")); }
            return Ok(self.status(skipped));
        }
        let (preview, imports) = self.preview_migration(&skipped)?;
        if preview["digest"] != params["digest"] || !self.value["migration"].is_null() && self.value["migration"]["digest"] != params["digest"] {
            return Err(err("MIGRATION_PREVIEW_CHANGED"));
        }
        let assert = || {
            if !automatic { return local_admin(actor, check); }
            if !full_internal(actor) { return Err(err("PERMISSION_DENIED")); }
            authorize(actor, "library:write", None, check)
        };
        if automatic {
            for entry in preview["entries"].as_array().unwrap() {
                let paper = self.raw_paper(text(&entry["candidatePaperIds"][0])?, false)?;
                let notes = self.note_store(&paper["documentRevision"], true)?;
                let items = &imports[text(&entry["legacyDocId"])?];
                Self::check_migrated_snapshot(&notes, paper, &note_actor(actor, paper, false), items, false)?;
            }
        }
        let mut migration = json!({"digest": preview["digest"], "blockedPaperIds": preview["blockedPaperIds"], "enabled": false,
            "aliases": self.alias_owners(), "assignments": {}});
        if self.value["migration"].is_null() {
            let mut state = self.value.clone();
            state["migration"] = migration.clone();
            self.save(state, &assert)?;
        }
        for entry in preview["entries"].as_array().unwrap() {
            if entry["status"] != "mapped" || preview["blockedPaperIds"].as_array().unwrap().contains(&entry["candidatePaperIds"][0]) { continue; }
            let paper = self.raw_paper(text(&entry["candidatePaperIds"][0])?, false)?;
            let notes = self.note_store(&paper["documentRevision"], false)?;
            let items = &imports[text(&entry["legacyDocId"])?];
            let scope = note_actor(actor, paper, true);
            let result = notes.initialize_checked(&json!({"paperId": paper["paperId"], "documentRevision": paper["documentRevision"], "legacyItems": items}),
                &scope, &|| note_check(&assert));
            if let Err(error) = result {
                if error.code != "ALREADY_INITIALIZED" { return Err(error.into()); }
                if automatic { Self::check_migrated_snapshot(&notes, paper, &scope, items, true)?; }
            }
        }
        if automatic {
            let current_skipped = self.scan()?;
            if self.preview_migration(&current_skipped)?.0["digest"] != preview["digest"] { return Err(err("MIGRATION_PREVIEW_CHANGED")); }
        }
        let mut state = self.value.clone();
        migration["enabled"] = json!(true);
        state["migration"] = migration;
        self.save(state, &assert)?;
        Ok(self.status(skipped))
    }
    fn resolve_legacy(&self, params: &Value) -> Result<Value> {
        keys(params, &["path", "legacyDocId"])?;
        if params.get("path").is_some() == params.get("legacyDocId").is_some() { return Err(err("INVALID_ARGUMENT")); }
        let paper = if let Some(path) = params.get("path") {
            let key = path_key(pdf_path(text(path)?, false)?);
            self.papers().iter().find(|paper| paper["pathKey"] == key).ok_or(err("PAPER_NOT_FOUND"))?
        } else {
            let alias = legacy_name(text(&params["legacyDocId"])?)?;
            let aliases = self.alias_owners();
            let owner = aliases.get(alias).ok_or(err("PAPER_NOT_FOUND"))?;
            let owner = owner.as_str().ok_or(err("AMBIGUOUS_LEGACY_ID"))?;
            self.raw_paper(owner, false)?
        };
        Ok(self.public_paper(self.raw_paper(text(&paper["paperId"])?, false)?))
    }
    fn list_papers(&self, method: &str, params: &Value, actor: &Value, skipped: &Value) -> Result<Value> {
        keys(params, &["query", "folder", "limit", "cursor", "includeRemoved"])?;
        let query = params.get("query").map(text).transpose()?.unwrap_or("").to_lowercase();
        let folder = params.get("folder").map(text).transpose()?.unwrap_or("");
        let limit = params.get("limit").map(number).transpose()?.unwrap_or(100) as usize;
        let include_removed = params.get("includeRemoved").map(|value| value.as_bool().ok_or(err("INVALID_ARGUMENT"))).transpose()?.unwrap_or(false);
        let max_results = if actor["localAdmin"] == true && actor["paperIds"] == "*" { LIMIT } else { 500 };
        if query.len() > 1000 || !(1..=max_results).contains(&limit) || method == "prt_search_papers" && query.is_empty() {
            return Err(err("INVALID_ARGUMENT"));
        }
        if !folder.is_empty() { pdf_path(&format!("{folder}/placeholder.pdf"), false)?; }
        let registry = &self.value["registry"];
        let filters = digest(&json!({"libraryId": registry["libraryId"], "revision": registry["revision"], "scopeId": actor["scopeId"],
            "query": query, "folder": folder, "includeRemoved": include_removed}));
        let offset = if let Some(cursor) = params.get("cursor") {
            let (actual, offset) = text(cursor)?.split_once(':').ok_or(err("INVALID_ARGUMENT"))?;
            if actual != filters { return Err(err("CURSOR_STALE")); }
            offset.parse::<usize>().ok().filter(|offset| *offset <= LIMIT).ok_or(err("INVALID_ARGUMENT"))?
        } else { 0 };
        let aliases = self.alias_owners();
        let mut papers: Vec<_> = self.papers().iter().filter(|paper| {
            let paper_id = paper["paperId"].as_str().unwrap();
            let path = paper["path"].as_str().unwrap();
            let current_folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
            has_scope(actor, paper_id) && (paper["status"] == "active" || include_removed && self.value["removed"].get(paper_id).is_some())
                && (folder.is_empty() || path_key(current_folder) == path_key(folder)) && path.to_lowercase().contains(&query)
        }).collect();
        papers.sort_by(|a, b| utf16_compare(a["path"].as_str().unwrap(), b["path"].as_str().unwrap()));
        let total = papers.len();
        let cursor = (offset + limit < total).then(|| format!("{filters}:{}", offset + limit));
        let papers: Vec<_> = papers.into_iter().skip(offset).take(limit).map(|paper| self.public_paper_with(paper, &aliases)).collect();
        let skipped = skipped.as_array().unwrap().len();
        let full = actor["paperIds"] == "*";
        Ok(json!({"libraryId": registry["libraryId"], "registryRevision": registry["revision"],
            "migrationEnabled": self.value["migration"]["enabled"] == true, "total": total, "papers": papers,
            "searchMode": "path", "scope": if full { "library" } else { "granted_papers" },
            "coverage": {"matched": total, "returned": papers.len(), "skipped": full.then_some(skipped),
                "complete": skipped == 0, "truncated": cursor.is_some()}, "nextCursor": cursor}))
    }
    fn call(&mut self, method: &str, params: &Value, actor: &Value, check: Check) -> Result<Value> {
        authorize(actor, "read", None, check)?;
        if !params.is_object() { return Err(err("INVALID_ARGUMENT")); }
        if method == "prt_get_operation" {
            keys(params, &["paperId", "operationId"])?;
            return self.operation(params, actor, check);
        }
        if method == "get_operation" { return self.admin_operation(params, actor, check); }
        if method == "list_operations" { return self.list_operations(params, actor, check); }
        if matches!(method, "status" | "preview_migration" | "enable_migration" | "resolve_legacy" | "approve_library_change" | "assign_legacy" | "list_library_plans") {
            local_admin(actor, check)?;
        }
        let skipped = self.scan()?;
        authorize(actor, "read", None, check)?;
        match method {
            "status" => { keys(params, &[])?; Ok(self.status(skipped)) },
            "preview_migration" => { keys(params, &[])?; Ok(self.preview_migration(&skipped)?.0) },
            "enable_migration" => { keys(params, &["digest"])?; self.enable_migration(params, actor, check, skipped, false) },
            "approve_library_change" => { keys(params, &["planId", "digest"])?; self.approve(params, actor, check) },
            "assign_legacy" => self.assign_legacy(params, actor, check, skipped),
            "list_library_plans" => {
                keys(params, &[])?;
                let plans: Vec<_> = self.value["plans"].as_object().unwrap().values().filter(|saved| {
                    saved["plan"]["expiresAt"].as_u64().is_some_and(|expires| expires > now())
                }).map(import::public_plan).collect();
                Ok(json!({"plans": plans}))
            },
            "resolve_legacy" => self.resolve_legacy(params),
            "prt_list_papers" | "prt_search_papers" => self.list_papers(method, params, actor, &skipped),
            "paper.get" | "prt_get_paper" | "prt_list_notes" | "prt_list_annotations" => {
                keys(params, &["paperId", "documentRevision"])?;
                let paper_id = id(&params["paperId"])?;
                authorize(actor, "read", Some(paper_id), check)?;
                let paper = self.raw_paper(paper_id, false)?.clone();
                if params.get("documentRevision").is_some_and(|requested| requested != &paper["documentRevision"]) { return Err(err("DOCUMENT_CHANGED")); }
                if matches!(method, "paper.get" | "prt_get_paper") { return Ok(self.public_paper(&paper)); }
                self.ensure_codex_migration(actor, check, skipped)?;
                let (_, _, mut snapshot) = self.prepare_notes(&paper, actor, "read", check)?;
                authorize(actor, "read", Some(paper_id), check)?;
                if method == "prt_list_annotations" { snapshot["items"].as_array_mut().unwrap().retain(is_annotation); }
                Ok(snapshot)
            },
            "prt_create_note" | "prt_create_annotation" => self.note_mutation(method, "create", params, actor, check, skipped),
            "prt_update_note" | "prt_update_annotation" => self.note_mutation(method, "update", params, actor, check, skipped),
            "prt_delete_note" | "prt_delete_annotation" => self.note_mutation(method, "delete", params, actor, check, skipped),
            "prt_undo_operation" | "undo_operation" => self.note_mutation(method, "undo", params, actor, check, skipped),
            "prt_plan_library_change" => self.plan(params, actor, check),
            "prt_apply_library_change" => self.apply_change(params, actor, check),
            _ => Err(err("METHOD_NOT_FOUND")),
        }
    }
}

struct Scanner<'a> {
    papers: &'a Path,
    known: &'a HashMap<PathBuf, VerifiedPdf>,
    cache: HashMap<PathBuf, VerifiedPdf>,
    visited: usize,
    entries: Vec<Value>,
    skipped: Vec<Value>,
}
impl Scanner<'_> {
    fn walk(&mut self, folder: &str) -> Result<()> {
        if folder.matches('/').count() > 62 { return Err(err("CAPACITY_EXCEEDED")); }
        let path = if folder.is_empty() { self.papers.to_path_buf() } else { self.papers.join(folder) };
        let chain = directory(&path)?;
        let mut names = Vec::new();
        for entry in io_error(fs::read_dir(&path))? {
            names.push(io_error(entry)?.file_name().into_string().map_err(|_| err("UNSAFE_PATH"))?);
        }
        names.sort_by(|a, b| utf16_compare(a, b));
        for name in names {
            self.visited += 1;
            if self.visited > LIMIT * 4 { return Err(err("CAPACITY_EXCEEDED")); }
            if folder.is_empty() && path_key(&name) == path_key(TRASH) { continue; }
            let relative = if folder.is_empty() { name.clone() } else { format!("{folder}/{name}") };
            let absolute = self.papers.join(&relative);
            let metadata = optional_metadata(&absolute)?.ok_or(err("FILE_CHANGED"))?;
            if linked(&metadata) {
                self.skipped.push(json!({"path": relative, "code": "UNSAFE_PATH"}));
                continue;
            }
            if metadata.is_dir() { self.walk(&relative)?; continue; }
            if !name.to_ascii_lowercase().ends_with(".pdf") { continue; }
            let verified = pdf_path(&relative, false).and_then(|_| read_verified(&absolute, MAX_PDF, false, true, self.known.get(&absolute)));
            match verified {
                Ok((verified, _)) => {
                    self.entries.push(json!({"path": relative, "pathKey": path_key(&relative), "legacyDocId": legacy_id(&name),
                        "contentHash": format!("sha256:{}", verified.hash)}));
                    self.cache.insert(absolute, verified);
                },
                Err(error) if matches!(error.code, "INVALID_PDF" | "FILE_TOO_LARGE" | "UNSAFE_PATH") => {
                    self.skipped.push(json!({"path": relative, "code": error.code}));
                },
                Err(error) => return Err(error),
            }
        }
        validate_chain(&chain)
    }
}
