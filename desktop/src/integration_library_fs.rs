use super::{err, LibraryError, Result};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Write};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub(super) const MAX_PDF: u64 = 256 * 1024 * 1024;
pub(super) const MAX_JSON: u64 = 32 * 1024 * 1024;
pub(super) const TRASH: &str = ".__prt_integration_trash";

pub(super) fn io_error<T>(result: io::Result<T>) -> Result<T> {
    result.map_err(|_| err("LIBRARY_IO_ERROR"))
}
pub(super) fn hash(value: &[u8]) -> String {
    format!("{:x}", Sha256::digest(value))
}
pub(super) fn new_id(prefix: &str) -> Result<String> {
    let mut bytes = [0u8; 16];
    #[cfg(not(windows))]
    io_error(File::open("/dev/urandom").and_then(|mut file| file.read_exact(&mut bytes)))?;
    #[cfg(windows)]
    {
        #[link(name = "bcrypt")]
        extern "system" {
            fn BCryptGenRandom(provider: isize, buffer: *mut u8, length: u32, flags: u32) -> i32;
        }
        if unsafe { BCryptGenRandom(0, bytes.as_mut_ptr(), bytes.len() as u32, 2) } != 0 {
            return Err(err("LIBRARY_IO_ERROR"));
        }
    }
    Ok(prefix.to_owned() + &bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>())
}
pub(super) fn path_key(value: &str) -> String {
    if cfg!(windows) { value.to_lowercase() } else { value.to_owned() }
}
fn canonical_key(path: &Path) -> String {
    let display = path.to_string_lossy();
    if cfg!(windows) {
        if let Some(unc) = display.strip_prefix(r"\\?\UNC\") {
            return path_key(&format!(r"\\{unc}"));
        }
        return path_key(display.strip_prefix(r"\\?\").unwrap_or(&display));
    }
    display.into_owned()
}
pub(super) fn pdf_path(value: &str, internal: bool) -> Result<&str> {
    if value.len() > 4096 || !value.to_ascii_lowercase().ends_with(".pdf") {
        return Err(err("INVALID_ARGUMENT"));
    }
    let parts: Vec<_> = value.split('/').collect();
    if parts.len() > 64 || !internal && parts[0].eq_ignore_ascii_case(TRASH) {
        return Err(err("UNSAFE_PATH"));
    }
    for part in parts {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        let device = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
            || ["COM", "LPT"].iter().any(|prefix| {
                stem.strip_prefix(prefix).is_some_and(|suffix| {
                    let mut chars = suffix.chars();
                    chars.next().is_some_and(|ch| ch.is_ascii_digit() || matches!(ch, '\u{b9}' | '\u{b2}' | '\u{b3}'))
                        && chars.next().is_none()
                })
            });
        if part.is_empty() || part.ends_with(['.', ' ']) || device
            || part.chars().any(|ch| ch <= '\u{1f}' || ch == '\u{7f}' || "<>:\"\\|?*".contains(ch))
        {
            return Err(err("UNSAFE_PATH"));
        }
    }
    Ok(value)
}
pub(super) fn legacy_id(name: &str) -> String {
    let hash = name.encode_utf16().fold(5381u32, |value, ch| value.wrapping_mul(33) ^ u32::from(ch));
    let stem = name.rsplit_once('.').filter(|(_, ext)| !ext.is_empty()).map_or(name, |(stem, _)| stem);
    let mut slug = String::new();
    let mut bad = false;
    let mut length = 0;
    for ch in stem.chars() {
        let valid = ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-') || ('\u{4e00}'..='\u{9fa5}').contains(&ch);
        if valid || !bad {
            if length == 48 { break; }
            slug.push(if valid { ch } else { '_' });
            length += 1;
        }
        bad = !valid;
    }
    format!("{slug}-{hash:x}")
}
pub(super) fn linked(metadata: &Metadata) -> bool {
    #[cfg(windows)] {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))] { metadata.file_type().is_symlink() }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct FileStamp {
    pub(super) id: String,
    pub(super) links: u64,
    pub(super) length: u64,
    changed: (u64, u64),
}
pub(super) fn optional_metadata(path: &Path) -> Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(err("LIBRARY_IO_ERROR")),
    }
}
#[cfg(windows)]
fn open_metadata(path: &Path) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    io_error(OpenOptions::new().access_mode(0x80).custom_flags(0x0220_0000).open(path))
}
#[cfg(windows)]
fn windows_stamp(handle: &File) -> Result<FileStamp> {
    use std::os::windows::io::AsRawHandle;
    #[repr(C)]
    struct FileTime { low: u32, high: u32 }
    #[repr(C)]
    struct Information {
        attributes: u32, creation: FileTime, access: FileTime, write: FileTime,
        volume: u32, size_high: u32, size_low: u32, links: u32, index_high: u32, index_low: u32,
    }
    #[repr(C)]
    struct BasicInformation {
        creation: i64, access: i64, write: i64, change: i64, attributes: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(file: *mut std::ffi::c_void, information: *mut Information) -> i32;
        fn GetFileInformationByHandleEx(file: *mut std::ffi::c_void, kind: i32, out: *mut BasicInformation, size: u32) -> i32;
    }
    let mut info = std::mem::MaybeUninit::<Information>::uninit();
    let mut basic = std::mem::MaybeUninit::<BasicInformation>::uninit();
    if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), info.as_mut_ptr()) } == 0
        || unsafe { GetFileInformationByHandleEx(handle.as_raw_handle(), 0, basic.as_mut_ptr(), std::mem::size_of::<BasicInformation>() as u32) } == 0
    {
        return Err(err("LIBRARY_IO_ERROR"));
    }
    let info = unsafe { info.assume_init() };
    let basic = unsafe { basic.assume_init() };
    let index = (u64::from(info.index_high) << 32) | u64::from(info.index_low);
    if index == 0 || info.attributes & 0x400 != 0 { return Err(err("UNSAFE_PATH")); }
    Ok(FileStamp {
        id: format!("{:x}:{index:x}", info.volume),
        links: u64::from(info.links),
        length: (u64::from(info.size_high) << 32) | u64::from(info.size_low),
        changed: (basic.write as u64, basic.change as u64),
    })
}
#[cfg(not(windows))]
fn unix_stamp(metadata: &Metadata) -> Result<FileStamp> {
    use std::os::unix::fs::MetadataExt;
    if metadata.ino() == 0 || linked(metadata) { return Err(err("UNSAFE_PATH")); }
    Ok(FileStamp {
        id: format!("{:x}:{:x}", metadata.dev(), metadata.ino()),
        links: metadata.nlink(),
        length: metadata.len(),
        changed: ((metadata.mtime() as u64).wrapping_mul(1_000_000_000).wrapping_add(metadata.mtime_nsec() as u64),
            (metadata.ctime() as u64).wrapping_mul(1_000_000_000).wrapping_add(metadata.ctime_nsec() as u64)),
    })
}
pub(super) fn stat(path: &Path, metadata: &Metadata) -> Result<FileStamp> {
    if linked(metadata) { return Err(err("UNSAFE_PATH")); }
    #[cfg(windows)] { windows_stamp(&open_metadata(path)?) }
    #[cfg(not(windows))] { let _ = path; unix_stamp(metadata) }
}
fn file_stamp(handle: &File) -> Result<FileStamp> {
    #[cfg(windows)] { windows_stamp(handle) }
    #[cfg(not(windows))] { unix_stamp(&io_error(handle.metadata())?) }
}
pub(super) fn regular(metadata: &Metadata, stamp: &FileStamp, limit: u64, links: u64) -> Result<()> {
    if !metadata.is_file() || linked(metadata) || stamp.links != links { return Err(err("UNSAFE_PATH")); }
    if stamp.length > limit { return Err(err("FILE_TOO_LARGE")); }
    Ok(())
}
pub(super) type Chain = Vec<(PathBuf, String)>;
fn directory_with_alias(path: &Path, alias: bool) -> Result<Chain> {
    let mut chain = Vec::new();
    for ancestor in path.ancestors() {
        let metadata = io_error(fs::symlink_metadata(ancestor))?;
        if !metadata.is_dir() || linked(&metadata) { return Err(err("UNSAFE_PATH")); }
        chain.push((ancestor.to_path_buf(), stat(ancestor, &metadata)?.id));
    }
    let canonical = io_error(path.canonicalize())?;
    let actual = stat(&canonical, &io_error(fs::symlink_metadata(&canonical))?)?;
    if (!alias && canonical_key(&canonical) != canonical_key(path)) || actual.id != chain[0].1 {
        return Err(err("UNSAFE_PATH"));
    }
    Ok(chain)
}
pub(super) fn directory(path: &Path) -> Result<Chain> { directory_with_alias(path, false) }
pub(super) fn validate_chain(chain: &Chain) -> Result<()> {
    for (path, expected) in chain {
        let metadata = io_error(fs::symlink_metadata(path))?;
        if !metadata.is_dir() || stat(path, &metadata)?.id != *expected { return Err(err("UNSAFE_PATH")); }
    }
    Ok(())
}
pub(super) fn root_path(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute() { return Err(err("INVALID_ARGUMENT")); }
    let canonical = io_error(path.canonicalize())?;
    directory_with_alias(path, true)?;
    directory(&canonical)?;
    Ok(canonical)
}
pub(super) fn subdirectory(path: &Path, name: &str) -> Result<PathBuf> {
    let chain = directory(path)?;
    let next = path.join(name);
    match fs::create_dir(&next) {
        Ok(()) => {},
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {},
        Err(_) => return Err(err("LIBRARY_IO_ERROR")),
    }
    directory(&next)?;
    validate_chain(&chain)?;
    Ok(next)
}
pub(super) fn parent(path: &Path) -> Result<&Path> {
    path.parent().ok_or(err("UNSAFE_PATH"))
}
#[derive(Clone)]
pub(super) struct VerifiedPdf {
    pub(super) hash: String,
    pub(super) stamp: FileStamp,
}
pub(super) fn read_verified(path: &Path, limit: u64, keep: bool, pdf: bool, cache: Option<&VerifiedPdf>) -> Result<(VerifiedPdf, Vec<u8>)> {
    let chain = directory(parent(path)?)?;
    let metadata = io_error(fs::symlink_metadata(path))?;
    let before = stat(path, &metadata)?;
    regular(&metadata, &before, limit, 1)?;
    if let Some(saved) = cache.filter(|entry| !keep && entry.stamp == before) {
        validate_chain(&chain)?;
        return Ok((saved.clone(), Vec::new()));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1).custom_flags(0x0020_0000);
    }
    let mut handle = io_error(options.open(path))?;
    let opened = file_stamp(&handle)?;
    if opened != before { return Err(err("FILE_CHANGED")); }
    let mut output = if keep { Vec::with_capacity(opened.length as usize) } else { Vec::new() };
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; (1024 * 1024).min(opened.length as usize)];
    let mut remaining = opened.length;
    let mut header_checked = !pdf;
    while remaining > 0 {
        let end = buffer.len().min(remaining as usize);
        let size = io_error(handle.read(&mut buffer[..end]))?;
        if size == 0 { return Err(err("FILE_CHANGED")); }
        let bytes = &buffer[..size];
        if !header_checked {
            if !bytes[..bytes.len().min(1024)].windows(5).any(|part| part == b"%PDF-") { return Err(err("INVALID_PDF")); }
            header_checked = true;
        }
        hasher.update(bytes);
        if keep { output.extend_from_slice(bytes); }
        remaining -= size as u64;
    }
    if !header_checked { return Err(err("INVALID_PDF")); }
    let after = stat(path, &io_error(fs::symlink_metadata(path))?)?;
    if file_stamp(&handle)? != opened || after != opened { return Err(err("FILE_CHANGED")); }
    validate_chain(&chain)?;
    Ok((VerifiedPdf { hash: format!("{:x}", hasher.finalize()), stamp: opened }, output))
}
const HASH_CACHE: &str = "hash-cache.json";
/// 上次退出前记下的「文件身份戳 → SHA-256」。身份戳（文件 ID / 长度 / 写入时间 / ChangeTime）
/// 对得上就不用重读整本书：不落盘的话每次启动都要把整个书架读一遍、重算哈希，
/// 637 MB 就是 3~7 秒，而且发生在窗口出现之前。戳对不上的文件照常重读重算。
pub(super) fn load_hash_cache(root: &Path, papers: &Path) -> HashMap<PathBuf, VerifiedPdf> {
    let mut out = HashMap::new();
    let Ok(bytes) = fs::read(root.join(HASH_CACHE)) else { return out };
    let Ok(value) = serde_json::from_slice::<Value>(&bytes) else { return out };
    if value["v"] != 1 { return out; }
    for entry in value["e"].as_array().into_iter().flatten() {
        let (Some(path), Some(hash), Some(id)) = (entry["p"].as_str(), entry["h"].as_str(), entry["i"].as_str()) else { continue };
        let (Some(links), Some(length), Some(write), Some(change)) =
            (entry["l"].as_u64(), entry["n"].as_u64(), entry["w"].as_u64(), entry["c"].as_u64()) else { continue };
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) { continue; }
        let stamp = FileStamp { id: id.to_owned(), links, length, changed: (write, change) };
        out.insert(papers.join(path), VerifiedPdf { hash: hash.to_owned(), stamp });
    }
    out
}
/// 尽力而为：写不进去就算了，下次启动多花几秒重算而已。先写临时文件再改名，不留半截文件。
pub(super) fn save_hash_cache(root: &Path, papers: &Path, cache: &HashMap<PathBuf, VerifiedPdf>) {
    let entries: Vec<Value> = cache.iter().filter_map(|(path, verified)| {
        let relative = path.strip_prefix(papers).ok()?.to_str()?;
        Some(serde_json::json!({ "p": relative, "h": verified.hash, "i": verified.stamp.id, "l": verified.stamp.links,
            "n": verified.stamp.length, "w": verified.stamp.changed.0, "c": verified.stamp.changed.1 }))
    }).collect();
    let Ok(bytes) = serde_json::to_vec(&serde_json::json!({ "v": 1, "e": entries })) else { return };
    let target = root.join(HASH_CACHE);
    let temporary = root.join(format!("{HASH_CACHE}.tmp"));
    if fs::write(&temporary, bytes).is_ok() && fs::rename(&temporary, &target).is_err() { let _ = fs::remove_file(&temporary); }
}
/// 两份缓存是否记着同样的文件与哈希（决定要不要重写磁盘上的缓存）。
pub(super) fn same_hash_cache(a: &HashMap<PathBuf, VerifiedPdf>, b: &HashMap<PathBuf, VerifiedPdf>) -> bool {
    a.len() == b.len() && a.iter().all(|(path, left)| b.get(path).is_some_and(|right| left.hash == right.hash && left.stamp == right.stamp))
}
/// 打开已经核对过哈希的 PDF，只确认身份戳（文件 ID / 长度 / 修改时间）没变。
/// Windows 上以 FILE_SHARE_READ 打开，读的期间别的进程写不进去；之后调用方按需 seek 读取，
/// 不必把上百 MB 的书整份读进内存。
pub(super) fn open_verified(path: &Path, limit: u64, verified: &VerifiedPdf) -> Result<File> {
    let chain = directory(parent(path)?)?;
    let metadata = io_error(fs::symlink_metadata(path))?;
    let before = stat(path, &metadata)?;
    regular(&metadata, &before, limit, 1)?;
    if before != verified.stamp { return Err(err("FILE_CHANGED")); }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1).custom_flags(0x0020_0000);
    }
    let handle = io_error(options.open(path))?;
    if file_stamp(&handle)? != before { return Err(err("FILE_CHANGED")); }
    validate_chain(&chain)?;
    Ok(handle)
}
pub(super) fn read_json(path: &Path) -> Result<(Value, String)> {
    let (verified, bytes) = read_verified(path, MAX_JSON, true, false, None)?;
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
    let value = serde_json::from_slice(bytes).map_err(|_| err("STORE_CORRUPT"))?;
    Ok((value, verified.hash))
}
pub(super) fn write_json(path: &Path, value: &Value, check: &dyn Fn() -> Result<()>) -> Result<()> {
    let chain = directory(parent(path)?)?;
    let previous = optional_metadata(path)?.as_ref().map(|metadata| {
        let previous = stat(path, metadata)?;
        regular(metadata, &previous, MAX_JSON, 1)?;
        Ok::<_, LibraryError>(previous)
    }).transpose()?;
    let bytes = serde_json::to_vec(value).map_err(|_| err("STORE_CORRUPT"))?;
    if bytes.len() as u64 > MAX_JSON { return Err(err("STORE_CAPACITY")); }
    let filename = path.file_name().and_then(|name| name.to_str()).ok_or(err("UNSAFE_PATH"))?;
    let tmp = path.with_file_name(format!("{filename}.{}.tmp", new_id("")?));
    let commit = || {
        let mut handle = io_error(OpenOptions::new().write(true).create_new(true).open(&tmp))?;
        io_error(handle.write_all(&bytes))?;
        io_error(handle.sync_all())?;
        drop(handle);
        validate_chain(&chain)?;
        let current = optional_metadata(path)?.as_ref().map(|metadata| stat(path, metadata)).transpose()?;
        if current != previous { return Err(err("FILE_CHANGED")); }
        check()?;
        io_error(fs::rename(&tmp, path))
    };
    let result = commit();
    if result.is_err() { let _ = fs::remove_file(tmp); }
    result
}

pub struct LibraryLock {
    #[cfg(windows)] _claims: Vec<std::os::windows::io::OwnedHandle>,
    #[cfg(not(windows))] _claims: Vec<std::net::TcpListener>,
}
pub fn lock_library(data: &Path, papers: &Path) -> std::result::Result<LibraryLock, LibraryError> {
    let data = canonical_key(&root_path(data)?);
    let papers = canonical_key(&root_path(papers)?);
    if data == papers { return Err(err("UNSAFE_PATH")); }
    let mut keys = [hash(data.as_bytes()), hash(papers.as_bytes())];
    keys.sort();
    let mut claims = Vec::new();
    for key in keys {
        #[cfg(windows)]
        {
            use std::os::windows::io::{FromRawHandle, OwnedHandle};
            #[link(name = "kernel32")]
            extern "system" {
                fn CreateNamedPipeW(name: *const u16, open_mode: u32, mode: u32, instances: u32, out_size: u32,
                    in_size: u32, timeout: u32, security: *const std::ffi::c_void) -> *mut std::ffi::c_void;
            }
            let name: Vec<_> = format!(r"\\.\pipe\prt-library-v1-{key}").encode_utf16().chain([0]).collect();
            // FILE_FLAG_FIRST_PIPE_INSTANCE makes claiming an existing endpoint fail.
            // PIPE_REJECT_REMOTE_CLIENTS prevents attaching over the network.
            let handle = unsafe { CreateNamedPipeW(name.as_ptr(), 0x0008_0003, 0x08, 1, 0, 0, 0, std::ptr::null()) };
            if handle as isize == -1 { return Err(err("LIBRARY_BUSY")); }
            claims.push(unsafe { OwnedHandle::from_raw_handle(handle) });
        }
        #[cfg(not(windows))]
        {
            let port = 20_000 + u32::from_str_radix(&key[..8], 16).unwrap() % 40_000;
            claims.push(std::net::TcpListener::bind(("127.0.0.1", port as u16)).map_err(|_| err("LIBRARY_BUSY"))?);
        }
    }
    Ok(LibraryLock { _claims: claims })
}

#[cfg(test)]
mod hash_cache_tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("prt-hash-cache-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("papers")).unwrap();
        fs::create_dir_all(dir.join("root")).unwrap();
        // temp_dir() 在 Windows 上常是 8.3 短路径，库的路径校验会拒绝；用应用自己的规范化。
        root_path(&dir).unwrap()
    }

    #[test]
    fn hash_cache_survives_a_restart_and_goes_stale_when_the_file_changes() {
        let base = scratch("roundtrip");
        let (papers, root) = (base.join("papers"), base.join("root"));
        let pdf = papers.join("book.pdf");
        fs::write(&pdf, b"%PDF-1.4\nfirst body\n").unwrap();
        let (verified, _) = read_verified(&pdf, MAX_PDF, false, true, None).unwrap();
        let mut cache = HashMap::new();
        cache.insert(pdf.clone(), verified.clone());
        save_hash_cache(&root, &papers, &cache);

        let loaded = load_hash_cache(&root, &papers);
        assert!(same_hash_cache(&cache, &loaded), "a saved cache must load back identical");
        // 文件没变：缓存命中，不重读（返回的是缓存里的哈希，字节为空）。
        let (hit, bytes) = read_verified(&pdf, MAX_PDF, false, true, loaded.get(&pdf)).unwrap();
        assert!(bytes.is_empty() && hit.hash == verified.hash);

        // 文件被改：身份戳变了，必须重读并得到新哈希，而不是继续交旧的。
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(&pdf, b"%PDF-1.4\nsecond, longer body\n").unwrap();
        let (fresh, _) = read_verified(&pdf, MAX_PDF, false, true, loaded.get(&pdf)).unwrap();
        assert_ne!(fresh.hash, verified.hash, "a changed file must not reuse the stale hash");
        assert!(!same_hash_cache(&cache, &HashMap::from([(pdf.clone(), fresh)])));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_damaged_or_foreign_cache_file_is_ignored() {
        let base = scratch("damaged");
        let (papers, root) = (base.join("papers"), base.join("root"));
        assert!(load_hash_cache(&root, &papers).is_empty(), "missing file");
        fs::write(root.join(HASH_CACHE), b"not json").unwrap();
        assert!(load_hash_cache(&root, &papers).is_empty(), "garbage");
        fs::write(root.join(HASH_CACHE), br#"{"v":2,"e":[]}"#).unwrap();
        assert!(load_hash_cache(&root, &papers).is_empty(), "unknown version");
        fs::write(root.join(HASH_CACHE), br#"{"v":1,"e":[{"p":"a.pdf","h":"zz","i":"1:1","l":1,"n":1,"w":1,"c":1}]}"#).unwrap();
        assert!(load_hash_cache(&root, &papers).is_empty(), "a hash that is not 64 hex digits");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn open_verified_refuses_a_file_that_changed_after_it_was_verified() {
        let base = scratch("open");
        let pdf = base.join("papers").join("a.pdf");
        fs::write(&pdf, b"%PDF-1.4\nabc\n").unwrap();
        let (verified, _) = read_verified(&pdf, MAX_PDF, false, true, None).unwrap();
        assert!(open_verified(&pdf, MAX_PDF, &verified).is_ok());
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(&pdf, b"%PDF-1.4\nabcdef\n").unwrap();
        assert!(open_verified(&pdf, MAX_PDF, &verified).is_err());
        let _ = fs::remove_dir_all(&base);
    }
}
