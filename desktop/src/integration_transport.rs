use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_REQUEST: usize = 512 * 1024;
const MAX_RESPONSE: usize = 12 * 1024 * 1024;
const MAX_GRANT_TIME: u64 = 30 * 24 * 60 * 60 * 1000;
/// App tools may wait up to 90 s for a reader window, so a call may take longer than that.
const CALL_TIMEOUT_SECS: u64 = 122;

#[derive(Debug)]
pub struct TransportError {
    pub code: &'static str,
    pub details: Option<Value>,
}

impl TransportError {
    pub fn new(code: &'static str) -> Self { Self { code, details: None } }
}

type Result<T> = std::result::Result<T, TransportError>;
type Dispatch = dyn Fn(&str, &Value, &Value, &dyn Fn() -> Result<()>) -> Result<Value> + Send + Sync;

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

pub fn random_hex(bytes: usize) -> Result<String> {
    let mut buffer = vec![0_u8; bytes];
    #[cfg(windows)]
    {
        #[link(name = "advapi32")]
        extern "system" { #[link_name = "SystemFunction036"] fn rtl_gen_random(buf: *mut u8, len: u32) -> u8; }
        if unsafe { rtl_gen_random(buffer.as_mut_ptr(), bytes as u32) } == 0 {
            return Err(TransportError::new("random_unavailable"));
        }
    }
    #[cfg(not(windows))]
    {
        use std::io::Read;
        File::open("/dev/urandom").and_then(|mut file| file.read_exact(&mut buffer))
            .map_err(|_| TransportError::new("random_unavailable"))?;
    }
    Ok(buffer.iter().map(|b| format!("{b:02x}")).collect())
}

fn hex(value: &str, len: usize) -> bool {
    value.len() == len && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn valid_id(value: &str, prefix: &str) -> bool {
    value.strip_prefix(prefix).is_some_and(|rest| hex(rest, 32))
}

pub fn atomic_json(path: &Path, value: &Value) -> io::Result<()> {
    let extension = random_hex(16).map_err(io::Error::other)?;
    let temp = path.with_extension(format!("{extension}.tmp"));
    let result = (|| {
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        serde_json::to_writer(&mut file, value).map_err(io::Error::other)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() { let _ = fs::remove_file(temp); }
    result
}

impl std::fmt::Display for TransportError {
    fn fmt(&self, writer: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { writer.write_str(self.code) }
}
impl std::error::Error for TransportError {}

pub fn read_json(path: &Path, limit: usize) -> io::Result<Value> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || metadata.len() > limit as u64 { return Err(io::Error::other("invalid record")); }
    serde_json::from_reader(File::open(path)?).map_err(io::Error::other)
}

fn settings_root() -> Result<PathBuf> {
    if let Some(root) = std::env::var_os("PRT_INTEGRATION_SETTINGS_DIR") { return Ok(PathBuf::from(root)); }
    #[cfg(windows)]
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).or_else(dirs::data_local_dir);
    #[cfg(not(windows))]
    let base = std::env::var_os("XDG_STATE_HOME").map(PathBuf::from).or_else(|| dirs::home_dir().map(|p| p.join(".local/state")));
    Ok(base.ok_or_else(|| TransportError::new("settings_unavailable"))?.join("prt/integration-v1"))
}

pub fn tool_definitions() -> &'static Vec<Value> {
    static CATALOG: OnceLock<Vec<Value>> = OnceLock::new();
    CATALOG.get_or_init(|| serde_json::from_str(include_str!("../../integration/mcp-tools.json")).expect("valid MCP tool catalog"))
}

fn allowed_capability(value: &Value) -> bool {
    value.is_string() && tool_definitions().iter().any(|tool| tool[2] == *value)
}

fn allowed_papers(value: &Value, internal: bool) -> bool {
    value == "*" || value.as_array().is_some_and(|ids| {
        (internal || !ids.is_empty()) && ids.len() <= 250 && ids.iter().all(|id| id.as_str().is_some_and(|s| valid_id(s, "paper_")))
    })
}

fn public_grant(value: &Value) -> Value {
    let mut public = value.clone();
    if let Some(object) = public.as_object_mut() { object.remove("secret"); }
    public
}

fn read_grant(folder: &Path, library_id: &str, connection_id: &str) -> Result<Value> {
    if !valid_id(library_id, "lib_") || !valid_id(connection_id, "conn_") { return Err(TransportError::new("invalid_connection")); }
    let record = read_json(&folder.join("credentials").join(format!("{connection_id}.json")), MAX_REQUEST)
        .map_err(|e| TransportError::new(if e.kind() == io::ErrorKind::NotFound { "connection_not_found" } else { "connection_unavailable" }))?;
    if record["libraryId"] != library_id || record["connectionId"] != connection_id ||
        !record["secret"].as_str().is_some_and(|s| hex(s, 64)) || !allowed_papers(&record["paperIds"], record["internal"] == true) ||
        !record["capabilities"].as_array().is_some_and(|cap| cap.contains(&json!("read")) && cap.iter().all(allowed_capability)) ||
        record["expiresAt"].as_u64().is_none() {
        return Err(TransportError::new("invalid_connection"));
    }
    Ok(record)
}

fn active(record: &Value) -> Result<()> {
    if record["revokedAt"].as_u64().is_some() { return Err(TransportError::new("connection_revoked")); }
    if record["expiresAt"].as_u64().unwrap_or(0) <= now() { return Err(TransportError::new("connection_expired")); }
    Ok(())
}

struct Grant {
    value: Value,
    in_flight: usize,
    revoking: bool,
}

pub struct IntegrationTransport {
    library_id: String,
    command: String,
    folder: PathBuf,
    supported: Vec<String>,
    grants: Mutex<BTreeMap<String, Grant>>,
    drained: Condvar,
    dispatch: Box<Dispatch>,
    _settings_directories: Vec<File>,
}

impl IntegrationTransport {
    pub fn start(library_id: &str, command: &str, dispatch: impl Fn(&str, &Value, &Value, &dyn Fn() -> Result<()>) -> Result<Value> + Send + Sync + 'static) -> Result<Arc<Self>> {
        Self::start_supported(library_id, command, &[], dispatch)
    }

    pub fn start_supported(library_id: &str, command: &str, supported: &[&str], dispatch: impl Fn(&str, &Value, &Value, &dyn Fn() -> Result<()>) -> Result<Value> + Send + Sync + 'static) -> Result<Arc<Self>> {
        if !valid_id(library_id, "lib_") || command.is_empty() { return Err(TransportError::new("invalid_service")); }
        let root = settings_root()?;
        fs::create_dir_all(&root).map_err(|_| TransportError::new("settings_unavailable"))?;
        let root = canonical_settings(&root)?;
        let folder = root.join(library_id);
        let credentials = folder.join("credentials");
        fs::create_dir_all(&credentials).map_err(|_| TransportError::new("settings_unavailable"))?;
        let settings_directories = platform::secure_settings(&folder, &credentials)?;
        let mut grants = BTreeMap::new();
        let entries = fs::read_dir(&credentials).map_err(|_| TransportError::new("settings_unavailable"))?;
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(connection_id) = name.to_str().and_then(|s| s.strip_suffix(".json")) else { continue; };
            if let Ok(value) = read_grant(&folder, library_id, connection_id) {
                if value["internal"] == true { let _ = fs::remove_file(entry.path()); }
                else { grants.insert(connection_id.to_string(), Grant { value, in_flight: 0, revoking: false }); }
            }
        }
        let service = Arc::new(Self {
            library_id: library_id.into(), command: command.into(), folder,
            supported: tool_definitions().iter().filter_map(|tool| tool[0].as_str()).filter(|name| supported.is_empty() || supported.contains(name)).map(String::from).collect(),
            grants: Mutex::new(grants), drained: Condvar::new(), dispatch: Box::new(dispatch), _settings_directories: settings_directories,
        });
        let instance_id = random_hex(16)?;
        platform::listen(&address(&service.folder, library_id, &instance_id), Arc::clone(&service))?;
        atomic_json(&service.folder.join("instance.json"), &json!({"libraryId":library_id,"instanceId":instance_id,"pid":std::process::id()}))
            .map_err(|_| TransportError::new("settings_unavailable"))?;
        Ok(service)
    }

    pub fn pair(&self, body: &Value) -> Result<Value> {
        self.create_grant(body, false)
    }

    pub fn pair_internal(&self, body: &Value) -> Result<Value> {
        self.create_grant(body, true)
    }

    fn create_grant(&self, body: &Value, internal: bool) -> Result<Value> {
        if !allowed_papers(&body["paperIds"], internal) { return Err(TransportError::new("invalid_grant")); }
        let conversation_id = if internal {
            Some(body["conversationId"].as_str().filter(|id| (1..=192).contains(&id.len()) && id.as_bytes()[0].is_ascii_alphanumeric() &&
                id.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b)))
                .ok_or_else(|| TransportError::new("invalid_grant"))?)
        } else { None };
        let prior_scope = if internal && !body["scopePaperIds"].is_null() {
            let value = &body["scopePaperIds"];
            if body["paperIds"] != "*" || !value.is_array() || !allowed_papers(value, true) {
                return Err(TransportError::new("invalid_grant"));
            }
            Some(value)
        } else { None };
        let mut capabilities = vec![json!("read")];
        let window_id = if internal && !body["windowId"].is_null() {
            Some(body["windowId"].as_str().filter(|id| !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
                .ok_or_else(|| TransportError::new("invalid_grant"))?)
        } else { None };
        if !body["capabilities"].is_null() {
            for capability in body["capabilities"].as_array().filter(|list| list.len() <= 16).ok_or_else(|| TransportError::new("invalid_grant"))? {
                if !allowed_capability(capability) { return Err(TransportError::new("invalid_grant")); }
                if !capabilities.contains(capability) && (*capability != "window:control" || !internal || window_id.is_some()) { capabilities.push(capability.clone()); }
            }
        }
        let created_at = now();
        let expires_at = if body["expiresAt"].is_null() { created_at + 12 * 60 * 60 * 1000 }
            else { body["expiresAt"].as_u64().ok_or_else(|| TransportError::new("invalid_expiration"))? };
        if expires_at < created_at + 60_000 || expires_at > created_at + MAX_GRANT_TIME {
            return Err(TransportError::new("invalid_expiration"));
        }
        let mut grants = self.grants.lock().unwrap();
        if grants.values().filter(|grant| active(&grant.value).is_ok()).count() >= 256 { return Err(TransportError::new("too_many_connections")); }
        let connection_id = format!("conn_{}", random_hex(16)?);
        let normalized = |items: &[Value]| {
            let mut items = items.iter().filter_map(Value::as_str).collect::<Vec<_>>();
            items.sort_unstable();
            items.dedup();
            json!(items)
        };
        let papers = body["paperIds"].as_array().map(|items| normalized(items)).unwrap_or_else(|| json!("*"));
        let mut value = json!({"libraryId": self.library_id, "connectionId": connection_id, "createdAt": created_at,
            "expiresAt": expires_at, "paperIds": papers, "capabilities": capabilities, "secret": random_hex(32)? });
        if let Some(conversation_id) = conversation_id {
            let owner = prior_scope.and_then(Value::as_array).map(|items| normalized(items));
            let identity = json!([self.library_id, conversation_id, owner.as_ref().unwrap_or(&papers)]).to_string();
            value["internal"] = json!(true);
            value["windowId"] = json!(window_id);
            value["scopeId"] = json!(format!("task_{:x}", Sha256::digest(identity.as_bytes())));
            value["conversationId"] = json!(conversation_id);
        }
        atomic_json(&self.folder.join("credentials").join(format!("{connection_id}.json")), &value)
            .map_err(|_| TransportError::new("settings_unavailable"))?;
        let mut public = public_grant(&value);
        let args = json!(["--mcp", "--library-id", self.library_id, "--connection-id", connection_id]);
        let name = format!("prt_{}", &self.library_id[4..]);
        public["config"] = json!(format!("[mcp_servers.{name}]\ncommand = {}\nargs = {args}\n", json!(self.command)));
        public["serverName"] = json!(name);
        public["command"] = json!(self.command);
        public["claudeCommand"] = json!(claude_command(&self.command, &args));
        let mut t3_servers = serde_json::Map::new();
        t3_servers.insert(name.clone(), json!({ "command": self.command, "args": args }));
        public["t3Config"] = json!(serde_json::to_string_pretty(&json!({ "mcpServers": t3_servers })).unwrap_or_default());
        public["args"] = args;
        grants.insert(connection_id, Grant { value, in_flight: 0, revoking: false });
        Ok(public)
    }

    pub fn list(&self) -> Value {
        let connections = self.grants.lock().unwrap().values().filter(|grant| grant.value["internal"] != true).map(|grant| public_grant(&grant.value)).collect::<Vec<_>>();
        json!({"connections":connections})
    }

    pub fn revoke(&self, body: &Value) -> Result<Value> {
        let id = body["connectionId"].as_str().filter(|id| valid_id(id, "conn_")).ok_or_else(|| TransportError::new("invalid_connection"))?;
        let mut grants = self.grants.lock().unwrap();
        let grant = grants.get_mut(id).ok_or_else(|| TransportError::new("connection_not_found"))?;
        if !grant.value["revokedAt"].is_null() { return Ok(public_grant(&grant.value)); }
        grant.revoking = true;
        grants = self.drained.wait_while(grants, |grants| grants[id].in_flight > 0).unwrap();
        let grant = grants.get_mut(id).unwrap();
        if !grant.value["revokedAt"].is_null() { return Ok(public_grant(&grant.value)); }
        let mut revoked = grant.value.clone();
        revoked["revokedAt"] = json!(now());
        let result = atomic_json(&self.folder.join("credentials").join(format!("{id}.json")), &revoked);
        grant.revoking = false;
        result.map_err(|_| TransportError::new("settings_unavailable"))?;
        grant.value = revoked;
        Ok(public_grant(&grant.value))
    }

    pub fn check_actor(&self, actor: &Value) -> Result<()> {
        if actor["libraryId"] != self.library_id { return Err(TransportError::new("invalid_connection")); }
        let id = actor["connectionId"].as_str().ok_or_else(|| TransportError::new("invalid_connection"))?;
        let grants = self.grants.lock().unwrap();
        let grant = grants.get(id).ok_or_else(|| TransportError::new("connection_not_found"))?;
        if grant.revoking { return Err(TransportError::new("connection_revoked")); }
        active(&grant.value)
    }

    fn handle(&self, input: &Value) -> Result<Value> {
        if input["libraryId"] != self.library_id { return Err(TransportError::new("invalid_connection")); }
        let connection_id = input["connectionId"].as_str().filter(|id| valid_id(id, "conn_")).ok_or_else(|| TransportError::new("invalid_connection"))?;
        let secret = input["secret"].as_str().filter(|s| hex(s, 64)).ok_or_else(|| TransportError::new("invalid_connection"))?;
        let method = input["method"].as_str().ok_or_else(|| TransportError::new("unsupported_tool"))?;
        let (actor, _lease) = {
            let mut grants = self.grants.lock().unwrap();
            let grant = grants.get_mut(connection_id).ok_or_else(|| TransportError::new("connection_not_found"))?;
            let expected = grant.value["secret"].as_str().unwrap_or_default();
            if secret.bytes().zip(expected.bytes()).fold(0_u8, |difference, (a, b)| difference | (a ^ b)) != 0 {
                return Err(TransportError::new("invalid_connection"));
            }
            active(&grant.value)?;
            if grant.revoking { return Err(TransportError::new("connection_revoked")); }
            let has = |capability: &Value| grant.value["capabilities"].as_array().is_some_and(|values| values.contains(capability));
            let tools = tool_definitions().iter().filter(|tool| self.supported.iter().any(|name| tool[0] == *name)
                && !(grant.value["internal"] == true && tool[0] == "prt_search_web"));
            if method == "$tools" {
                return Ok(Value::Array(tools.filter(|tool| has(&tool[2])).map(|tool| tool[0].clone()).collect()));
            }
            let tool = tools.into_iter().find(|tool| tool[0] == method).ok_or_else(|| TransportError::new("unsupported_tool"))?;
            if !has(&tool[2]) { return Err(TransportError::new("permission_denied")); }
            if let Some(paper_id) = input["params"]["paperId"].as_str() {
                if grant.value["paperIds"] != "*" && !grant.value["paperIds"].as_array().is_some_and(|items| items.contains(&json!(paper_id))) {
                    return Err(TransportError::new("permission_denied"));
                }
            }
            let mut actor = public_grant(&grant.value);
            if actor["scopeId"].is_null() { actor["scopeId"] = json!(connection_id); }
            grant.in_flight += 1;
            (actor, Lease { transport: self, connection_id })
        };
        let check = || self.check_actor(&actor);
        let empty = json!({});
        let params = if input["params"].is_null() { &empty } else { &input["params"] };
        if !params.is_object() { return Err(TransportError::new("invalid_arguments")); }
        check()?;
        let value = (self.dispatch)(method, params, &actor, &check)?;
        check()?;
        Ok(value)
    }
}

fn canonical_settings(path: &Path) -> Result<PathBuf> {
    for part in path.ancestors().filter(|p| !p.as_os_str().is_empty()) {
        let metadata = fs::symlink_metadata(part).map_err(|error| TransportError::new(if error.kind() == io::ErrorKind::NotFound { "connection_not_found" } else { "settings_unavailable" }))?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT != 0 { return Err(TransportError::new("settings_permissions")); }
        }
        if !metadata.is_dir() || metadata.is_symlink() { return Err(TransportError::new("settings_permissions")); }
    }
    fs::canonicalize(path).map_err(|_| TransportError::new("settings_unavailable"))
}

struct Lease<'a> { transport: &'a IntegrationTransport, connection_id: &'a str }
impl Drop for Lease<'_> {
    fn drop(&mut self) {
        let mut grants = self.transport.grants.lock().unwrap();
        if let Some(grant) = grants.get_mut(self.connection_id) {
            grant.in_flight -= 1;
            if grant.in_flight == 0 { self.transport.drained.notify_all(); }
        }
    }
}

fn address(folder: &Path, library_id: &str, instance_id: &str) -> PathBuf {
    #[cfg(windows)]
    { let _ = folder; PathBuf::from(format!(r"\\.\pipe\prt-mcp-v1-{library_id}-{instance_id}")) }
    #[cfg(not(windows))]
    { let _ = library_id; folder.join(format!("{instance_id}.sock")) }
}

fn error_obj(error: TransportError) -> Value {
    let mut value = json!({"code":error.code});
    if let Some(details) = error.details { value["details"] = details; }
    value
}

fn handle_request(service: &IntegrationTransport, bytes: &[u8]) -> Vec<u8> {
    let response = match serde_json::from_slice::<Value>(bytes).map_err(|_| TransportError::new("invalid_request")).and_then(|value| service.handle(&value)) {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(error) => json!({"ok":false,"error":error_obj(error)}),
    };
    let mut output = serde_json::to_vec(&response).unwrap_or_default();
    if output.len() > MAX_RESPONSE { output = br#"{"ok":false,"error":{"code":"result_too_large"}}"#.to_vec(); }
    output.push(b'\n');
    output
}

fn call_connection(folder: &Path, library_id: &str, connection_id: &str, method: &str, params: &Value) -> Value {
    let connect = || -> Result<Vec<u8>> {
        let folder = canonical_settings(folder)?;
        canonical_settings(&folder.join("credentials"))?;
        let grant = read_grant(&folder, library_id, connection_id)?;
        active(&grant)?;
        let metadata = read_json(&folder.join("instance.json"), MAX_REQUEST).map_err(|_| TransportError::new("app_not_running"))?;
        let instance = metadata["instanceId"].as_str().filter(|id| hex(id, 32)).ok_or_else(|| TransportError::new("app_not_running"))?;
        if metadata["libraryId"] != library_id { return Err(TransportError::new("app_not_running")); }
        let mut request = serde_json::to_vec(&json!({"libraryId":library_id,"connectionId":connection_id,"secret":grant["secret"],"method":method,"params":params})).unwrap();
        if request.len() >= MAX_REQUEST { return Err(TransportError::new("request_too_large")); }
        request.push(b'\n');
        platform::call(&address(&folder, library_id, instance), &request)
    };
    match connect() {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({"ok":false,"error":{"code":"outcome_unknown"}})),
        Err(error) => json!({"ok":false,"error":error_obj(error)}),
    }
}

fn bounded_line(reader: &mut impl BufRead, limit: usize) -> io::Result<Option<Vec<u8>>> {
    let mut output = Vec::new();
    let mut oversized = false;
    loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() { return Ok(None); }
        let newline = buffer.iter().position(|byte| *byte == b'\n');
        let length = newline.unwrap_or(buffer.len());
        oversized |= output.len().saturating_add(length) > limit;
        if !oversized { output.extend_from_slice(&buffer[..length]); }
        reader.consume(length + usize::from(newline.is_some()));
        if newline.is_some() {
            return if oversized { Err(io::Error::new(io::ErrorKind::InvalidData, "message too large")) } else { Ok(Some(output)) };
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::{AsRawHandle, FromRawHandle}};
    use std::ptr::{null, null_mut};
    use std::thread;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, ERROR_PIPE_CONNECTED, ERROR_NO_DATA, ERROR_PIPE_LISTENING, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Security::{GetSecurityDescriptorDacl, GetTokenInformation, TokenUser, TOKEN_USER, TOKEN_QUERY, SECURITY_ATTRIBUTES, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION};
    use windows_sys::Win32::Security::Authorization::{ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SetSecurityInfo, SE_FILE_OBJECT};
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ATTRIBUTE_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE, READ_CONTROL, WRITE_DAC};
    use windows_sys::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PeekNamedPipe, PIPE_NOWAIT, PIPE_REJECT_REMOTE_CLIENTS};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    fn wide(value: &std::ffi::OsStr) -> Vec<u16> { value.encode_wide().chain(Some(0)).collect() }

    fn current_user_sid() -> Result<String> {
        let mut token = null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 { return Err(TransportError::new("pipe_security_failed")); }
        let mut needed = 0;
        unsafe { GetTokenInformation(token, TokenUser, null_mut(), 0, &mut needed); }
        let mut buffer = vec![0_usize; (needed as usize).div_ceil(std::mem::size_of::<usize>())];
        let valid = needed as usize >= std::mem::size_of::<TOKEN_USER>() && unsafe { GetTokenInformation(token, TokenUser, buffer.as_mut_ptr().cast(), needed, &mut needed) } != 0;
        unsafe { CloseHandle(token); }
        if !valid { return Err(TransportError::new("pipe_security_failed")); }
        let mut sid = null_mut();
        if unsafe { ConvertSidToStringSidW((*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid, &mut sid) } == 0 {
            return Err(TransportError::new("pipe_security_failed"));
        }
        let mut len = 0;
        while unsafe { *sid.add(len) } != 0 { len += 1; }
        let value = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(sid, len) });
        unsafe { LocalFree(sid.cast()); }
        Ok(value)
    }

    fn secure_entry(path: &Path, sid: &str, directory: bool) -> Result<File> {
        use std::os::windows::fs::MetadataExt;
        let fail = |_| TransportError::new("settings_permissions");
        let file = OpenOptions::new().access_mode(READ_CONTROL | WRITE_DAC).share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS).open(path).map_err(fail)?;
        let metadata = file.metadata().map_err(fail)?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || metadata.is_dir() != directory { return Err(TransportError::new("settings_permissions")); }
        let inherit = if directory { "OICI" } else { "" };
        let acl = wide(std::ffi::OsStr::new(&format!("D:P(A;{inherit};FA;;;{sid})")));
        let mut descriptor = null_mut();
        if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(acl.as_ptr(), 1, &mut descriptor, null_mut()) } == 0 { return Err(TransportError::new("settings_permissions")); }
        let mut present = 0;
        let mut dacl = null_mut();
        let mut defaulted = 0;
        let ok = unsafe {
            let verified = GetSecurityDescriptorDacl(descriptor, &mut present, &mut dacl, &mut defaulted) != 0 && present != 0 && !dacl.is_null();
            let success = verified && SetSecurityInfo(file.as_raw_handle(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                null_mut(), null_mut(), dacl, null()) == 0;
            LocalFree(descriptor);
            success
        };
        if !ok { return Err(TransportError::new("settings_permissions")); }
        Ok(file)
    }

    pub(super) fn secure_settings(folder: &Path, credentials: &Path) -> Result<Vec<File>> {
        let sid = current_user_sid()?;
        let handles = vec![secure_entry(folder, &sid, true)?, secure_entry(credentials, &sid, true)?];
        for entry in fs::read_dir(credentials).map_err(|_| TransportError::new("settings_permissions"))? {
            let entry = entry.map_err(|_| TransportError::new("settings_permissions"))?;
            let _ = secure_entry(&entry.path(), &sid, false)?;
        }
        Ok(handles)
    }

    fn open_named_pipe(address: &[u16], sddl: &[u16], first: bool) -> Result<File> {
        let mut descriptor = null_mut();
        if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), 1, &mut descriptor, null_mut()) } == 0 {
            return Err(TransportError::new("pipe_security_failed"));
        }
        let security = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: descriptor, bInheritHandle: 0 };
        let flags = PIPE_ACCESS_DUPLEX | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
        let handle = unsafe { CreateNamedPipeW(address.as_ptr(), flags, PIPE_REJECT_REMOTE_CLIENTS | PIPE_NOWAIT, 25, 65536, 65536, 0, &security) };
        unsafe { LocalFree(descriptor); }
        if handle == INVALID_HANDLE_VALUE { return Err(TransportError::new("pipe_unavailable")); }
        Ok(unsafe { File::from_raw_handle(handle.cast()) })
    }

    fn read_line(file: &mut File, limit: usize, deadline: Instant) -> io::Result<Vec<u8>> {
        use std::io::Read;
        let mut result = Vec::new();
        let mut buffer = [0_u8; 65536];
        let handle = file.as_raw_handle();
        loop {
            if Instant::now() >= deadline { return Err(io::Error::new(io::ErrorKind::TimedOut, "pipe deadline")); }
            let mut available = 0;
            if unsafe { PeekNamedPipe(handle, null_mut(), 0, null_mut(), &mut available, null_mut()) } == 0 { return Err(io::Error::last_os_error()); }
            if available == 0 { thread::sleep(Duration::from_millis(10)); continue; }
            let len = buffer.len().min(available as usize);
            let len = file.read(&mut buffer[..len])?;
            let newline = buffer[..len].iter().position(|byte| *byte == b'\n');
            let end = newline.unwrap_or(len);
            if result.len() + end > limit { return Err(io::Error::new(io::ErrorKind::InvalidData, "oversized pipe message")); }
            result.extend_from_slice(&buffer[..end]);
            if newline.is_some() { return Ok(result); }
        }
    }

    fn write_line(file: &mut File, bytes: &[u8], deadline: Instant) -> io::Result<()> {
        let mut offset = 0;
        while offset < bytes.len() {
            if Instant::now() >= deadline { return Err(io::Error::new(io::ErrorKind::TimedOut, "pipe deadline")); }
            match file.write(&bytes[offset..(offset + 32768).min(bytes.len())]) {
                Ok(0) => thread::sleep(Duration::from_millis(10)),
                Ok(n) => offset += n,
                Err(error) if error.raw_os_error() == Some(ERROR_NO_DATA as i32) => thread::sleep(Duration::from_millis(10)),
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    pub(super) fn listen(address: &Path, service: Arc<IntegrationTransport>) -> Result<()> {
        let address = wide(address.as_os_str());
        let sid = current_user_sid()?;
        let acl = wide(std::ffi::OsStr::new(&format!("D:P(A;;GA;;;{sid})")));
        let mut pending = open_named_pipe(&address, &acl, true)?;
        thread::Builder::new().name("prt-mcp-pipe".into()).spawn(move || loop {
            let handle = pending.as_raw_handle();
            if unsafe { ConnectNamedPipe(handle, null_mut()) } == 0 {
                let code = io::Error::last_os_error().raw_os_error().unwrap_or_default() as u32;
                if code != ERROR_PIPE_CONNECTED {
                    if code != ERROR_PIPE_LISTENING { unsafe { DisconnectNamedPipe(handle); } }
                    thread::sleep(Duration::from_millis(15));
                    continue;
                }
            }
            let next = loop {
                if let Ok(next) = open_named_pipe(&address, &acl, false) { break next; }
                thread::sleep(Duration::from_millis(25));
            };
            let mut connected = std::mem::replace(&mut pending, next);
            let service = Arc::clone(&service);
            let _ = thread::Builder::new().name("prt-mcp-request".into()).spawn(move || {
                let Ok(bytes) = read_line(&mut connected, MAX_REQUEST, Instant::now() + Duration::from_secs(5)) else { return; };
                let reply = handle_request(&service, &bytes);
                let _ = write_line(&mut connected, &reply, Instant::now() + Duration::from_secs(5));
                // The requesting client closes after consuming the response. Hold buffered bytes until then.
                let _ = read_line(&mut connected, 1, Instant::now() + Duration::from_secs(2));
            });
        }).map_err(|_| TransportError::new("pipe_unavailable"))?;
        Ok(())
    }

    pub(super) fn call(address: &Path, request: &[u8]) -> Result<Vec<u8>> {
        let mut options = OpenOptions::new();
        options.read(true).write(true).custom_flags(SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION);
        let mut file = options.open(address).map_err(|error| TransportError::new(if error.raw_os_error() == Some(231) { "server_busy" } else { "app_not_running" }))?;
        let mode = PIPE_NOWAIT;
        if unsafe { windows_sys::Win32::System::Pipes::SetNamedPipeHandleState(file.as_raw_handle(), &mode, null(), null()) } == 0 {
            return Err(TransportError::new("connection_unavailable"));
        }
        let deadline = Instant::now() + Duration::from_secs(CALL_TIMEOUT_SECS);
        write_line(&mut file, request, deadline).and_then(|()| read_line(&mut file, MAX_RESPONSE, deadline))
            .map_err(|_| TransportError::new("outcome_unknown"))
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::{io::BufReader, os::unix::{fs::PermissionsExt, net::{UnixListener, UnixStream}}, thread, time::Duration};

    pub(super) fn secure_settings(folder: &Path, credentials: &Path) -> Result<Vec<File>> {
        let error = |_| TransportError::new("settings_permissions");
        for dir in [folder, credentials] {
            if !fs::symlink_metadata(dir).map_err(error)?.is_dir() { return Err(TransportError::new("settings_permissions")); }
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(error)?;
        }
        for entry in fs::read_dir(credentials).map_err(error)? {
            let entry = entry.map_err(error)?;
            if !entry.file_type().map_err(error)?.is_file() { return Err(TransportError::new("settings_permissions")); }
            fs::set_permissions(entry.path(), fs::Permissions::from_mode(0o600)).map_err(error)?;
        }
        Ok(Vec::new())
    }

    pub(super) fn listen(address: &Path, service: Arc<IntegrationTransport>) -> Result<()> {
        let listener = UnixListener::bind(address).map_err(|_| TransportError::new("pipe_unavailable"))?;
        fs::set_permissions(address, fs::Permissions::from_mode(0o600)).map_err(|_| TransportError::new("pipe_security_failed"))?;
        let active = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        thread::spawn(move || {
            use std::sync::atomic::Ordering::AcqRel;
            for mut stream in listener.incoming().flatten() {
                if active.fetch_add(1, AcqRel) >= 24 { active.fetch_sub(1, AcqRel); continue; }
                let (service, active) = (Arc::clone(&service), Arc::clone(&active));
                thread::spawn(move || {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                    if let Ok(Some(bytes)) = bounded_line(&mut BufReader::new(&stream), MAX_REQUEST) {
                        let _ = stream.write_all(&handle_request(&service, &bytes));
                    }
                    active.fetch_sub(1, AcqRel);
                });
            }
        });
        Ok(())
    }

    pub(super) fn call(address: &Path, request: &[u8]) -> Result<Vec<u8>> {
        let mut stream = UnixStream::connect(address).map_err(|_| TransportError::new("app_not_running"))?;
        stream.set_read_timeout(Some(Duration::from_secs(CALL_TIMEOUT_SECS))).and_then(|()| stream.set_write_timeout(Some(Duration::from_secs(5))))
            .and_then(|()| stream.write_all(request)).map_err(|_| TransportError::new("outcome_unknown"))?;
        bounded_line(&mut BufReader::new(stream), MAX_RESPONSE).ok().flatten().ok_or_else(|| TransportError::new("outcome_unknown"))
    }
}

fn tool_schema(definition: &Value) -> Value {
    let mut properties = serde_json::Map::new();
    let mut required = Vec::new();
    for (key, value) in definition[3].as_object().unwrap() {
        let value = value.as_str().unwrap();
        if value.ends_with('!') { required.push(key); }
        properties.insert(key.clone(), match value.trim_end_matches('!') {
            "revision" => json!({"anyOf":[{"type":"integer","minimum":0},{"type":"string","minLength":1}]}),
            "int" => json!({"type":"integer","minimum":1}),
            "bool" => json!({"type":"boolean"}),
            "object" => json!({"type":"object"}),
            "strings" => json!({"type":"array","maxItems":8,"items":{"type":"string","minLength":1,"maxLength":400}}),
            kind => json!({"type":"string","minLength":1,"maxLength":if kind == "id" {128} else {4096}}),
        });
    }
    let name = definition[0].as_str().unwrap();
    json!({"name":name,"description":definition[1],"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},
        "annotations":{"readOnlyHint":definition[2]=="read" && !["prt_undo_operation","prt_cancel_job"].contains(&name),
            "destructiveHint":name.contains("apply_library") || name.contains("delete_") || name.contains("undo_"),
            "openWorldHint":matches!(name, "prt_search_web" | "prt_discover_papers")}})
}

/// A `claude mcp add` line; arguments are quoted for both POSIX shells and PowerShell.
fn claude_command(command: &str, args: &Value) -> String {
    let quote = |value: &str| if !value.is_empty() && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"_./:=@-".contains(&b)) { value.to_owned() }
        else if cfg!(windows) { format!("\"{}\"", value.replace('"', "\\\"")) } else { format!("'{}'", value.replace('\'', "'\\''")) };
    let mut parts = ["claude", "mcp", "add", "prt", "-s", "user", "--", command].iter().map(|part| quote(part)).collect::<Vec<_>>();
    parts.extend(args.as_array().into_iter().flatten().filter_map(Value::as_str).map(quote));
    parts.join(" ")
}

fn error_hints() -> &'static Value {
    static HINTS: OnceLock<Value> = OnceLock::new();
    HINTS.get_or_init(|| serde_json::from_str(include_str!("../../integration/mcp-error-hints.json")).expect("valid MCP error hints"))
}

fn tool_result(mut value: Value, error: bool) -> Value {
    if !value.is_object() { value = json!({"value":value}); }
    if error && value["message"].is_null() {
        // Tool errors say what to call next, matching the Node bridge.
        let message = value["details"]["message"].as_str().map(str::to_owned)
            .or_else(|| value["code"].as_str().and_then(|code| error_hints()[code].as_str()).map(str::to_owned));
        if let Some(message) = message { value["message"] = json!(message); }
    }
    let image = value.as_object_mut().and_then(|object| object.remove("image"));
    let mut content = vec![json!({"type":"text","text":value.to_string()})];
    if let Some(image) = image.filter(|image| !error && image["data"].is_string() && ["image/png", "image/jpeg"].iter().any(|mime| image["mimeType"] == *mime)) {
        content.push(json!({"type":"image","data":image["data"],"mimeType":image["mimeType"]}));
    }
    let mut result = json!({"content":content,"structuredContent":value});
    if error { result["isError"] = json!(true); }
    result
}

pub fn run_mcp_mode(args: &[String]) -> i32 {
    use std::sync::atomic::{AtomicBool, Ordering};
    const PROTOCOLS: [&str; 4] = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
    let args = args.strip_prefix(&[String::from("--mcp")]).unwrap_or(args);
    let parsed = if args.len() == 4 {
        let entries = args.chunks_exact(2).map(|item| (item[0].as_str(), item[1].as_str())).collect::<BTreeMap<_, _>>();
        entries.get("--library-id").filter(|id| valid_id(id, "lib_")).zip(entries.get("--connection-id").filter(|id| valid_id(id, "conn_"))).map(|(lib, conn)| ((*lib).to_string(), (*conn).to_string()))
    } else { None };
    let Some((library_id, connection_id)) = parsed else {
        let _ = writeln!(io::stderr(), "Usage: prt --mcp --library-id ID --connection-id ID");
        return 2;
    };
    let folder = match settings_root() { Ok(root) => root.join(&library_id), Err(_) => return 2 };
    let outstanding = Arc::new(Mutex::new(BTreeMap::<String, Arc<AtomicBool>>::new()));
    let mut initialized = false;
    let output = Arc::new(Mutex::new(io::stdout()));
    let reply = |output: &Mutex<io::Stdout>, id: &Value, payload: Value, ok: bool| {
        let mut output = output.lock().unwrap();
        let value = if ok { json!({"jsonrpc":"2.0","id":id,"result":payload}) } else { json!({"jsonrpc":"2.0","id":id,"error":payload}) };
        let _ = serde_json::to_writer(&mut *output, &value);
        let _ = output.write_all(b"\n").and_then(|()| output.flush());
    };
    let mut input = io::stdin().lock();
    loop {
        let line = match bounded_line(&mut input, MAX_REQUEST) {
            Ok(Some(line)) if line.is_empty() => continue,
            Ok(Some(line)) => line,
            Ok(None) => break,
            Err(error) if error.kind() == io::ErrorKind::InvalidData => {
                reply(&output, &Value::Null, json!({"code":-32700,"message":"Message too large"}), false);
                continue;
            }
            Err(_) => return 1,
        };
        let Ok(message) = serde_json::from_slice::<Value>(&line) else {
            reply(&output, &Value::Null, json!({"code":-32700,"message":"Parse error"}), false);
            continue;
        };
        let method = message["method"].as_str();
        if message["jsonrpc"] != "2.0" || method.is_none() {
            reply(&output, &Value::Null, json!({"code":-32600,"message":"Invalid Request"}), false);
            continue;
        }
        let method = method.unwrap();
        let params = &message["params"];
        if method == "notifications/cancelled" {
            if let Some(cancel) = outstanding.lock().unwrap().get(&params["requestId"].to_string()) { cancel.store(true, Ordering::Release); }
            continue;
        }
        let Some(id) = message.get("id") else { continue; };
        if !(id.is_string() || id.as_i64().is_some()) {
            reply(&output, &Value::Null, json!({"code":-32600,"message":"Invalid Request"}), false);
        } else if method == "initialize" {
            if initialized || !params["protocolVersion"].is_string() {
                reply(&output, id, json!({"code":-32602,"message":"Invalid initialization"}), false);
            } else {
                initialized = true;
                let requested = params["protocolVersion"].as_str().unwrap();
                let version = if PROTOCOLS.contains(&requested) { requested } else { PROTOCOLS[3] };
                reply(&output, id, json!({"protocolVersion":version,"capabilities":{"tools":{}},"serverInfo":{"name":"prt","version":"1.0.0"}}), true);
            }
        } else if method == "ping" {
            reply(&output, id, json!({}), true);
        } else if !initialized {
            reply(&output, id, json!({"code":-32002,"message":"Server not initialized"}), false);
        } else if !["tools/list", "tools/call"].contains(&method) {
            reply(&output, id, json!({"code":-32601,"message":"Method not found"}), false);
        } else {
            let list = method == "tools/list";
            let tool = if list { "$tools" } else { params["name"].as_str().unwrap_or_default() };
            let args = &params["arguments"];
            if !list && (!tool_definitions().iter().any(|def| def[0] == tool) || !(args.is_null() || args.is_object())) {
                reply(&output, id, json!({"code":-32602,"message":"Invalid tool or arguments"}), false);
                continue;
            }
            let key = id.to_string();
            let cancel = Arc::new(AtomicBool::new(false));
            {
                let mut pending = outstanding.lock().unwrap();
                if pending.len() >= 16 || pending.contains_key(&key) {
                    reply(&output, id, json!({"code":-32001,"message":"Server busy"}), false);
                    continue;
                }
                pending.insert(key.clone(), Arc::clone(&cancel));
            }
            let (folder, library_id, connection_id, tool, args, id, output, outstanding) =
                (folder.clone(), library_id.clone(), connection_id.clone(), tool.to_owned(), args.clone(), id.clone(), Arc::clone(&output), Arc::clone(&outstanding));
            std::thread::spawn(move || {
                let response = call_connection(&folder, &library_id, &connection_id, &tool, &args);
                let success = response["ok"] == true;
                let result = if list {
                    let names = response["value"].as_array().cloned().unwrap_or_else(|| vec![json!("prt_get_status")]);
                    json!({"tools":tool_definitions().iter().filter(|def| names.contains(&def[0])).map(tool_schema).collect::<Vec<_>>()})
                } else if success { tool_result(response["value"].clone(), false) }
                else { tool_result(response["error"].clone(), true) };
                if !cancel.load(Ordering::Acquire) { reply(&output, &id, result, true); }
                outstanding.lock().unwrap().remove(&key);
            });
        }
    }
    0
}
