//! 本地 HTTP 接口：静态资源 + papers / pdf / config / state / notes / health。
//!
//! 每个处理函数的返回体、状态码、字段名都和 server.js 一一对应，
//! 因为前端 public/js/*.js 已经按那个契约写死了。

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{empty, Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};
use tiny_http::{Method, Request};

use crate::assets;
use crate::auth;
use crate::limits;
use crate::server::{err_json, send_html, send_json, send_raw, send_reader, send_text, Ctx};
use crate::store;
use crate::util::*;

/// 诊断模式（审计 §P2）：只有显式 `PRT_DIAGNOSTICS=1` 才在接口里返回本机绝对路径。
/// 测试 harness 需要它来做「隔离目录」安全断言（test/_env.mjs 的
/// assertIsolatedDataDir(resolveDataDir(papers.dir))），所以它们 spawn 服务时要带上。
fn diagnostics() -> bool {
    match std::env::var("PRT_DIAGNOSTICS") {
        Ok(v) => v.trim() == "1",
        Err(_) => false,
    }
}

/* --------------------------------------------------------------- health */

pub fn health(rq: Request, ctx: &Ctx) {
    send_json(rq, 200, &json!({ "ok": true, "port": ctx.port }));
}

/* --------------------------------------------------------------- papers */

/// 用户手工排好的书架顺序（与 server.js 的 `papers-order.json` 同一份数据）。
/// 顺序只写 data/，不改 papers/ 里的文件名 —— 文件名是 docId / 笔记 / 会话的主键。
fn paper_order() -> Vec<String> {
    let v = store::read_json("papers-order.json", json!({ "order": [] }));
    match v.get("order").and_then(|x| x.as_array()) {
        Some(arr) => arr
            .iter()
            .filter_map(|x| x.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect(),
        None => Vec::new(),
    }
}

fn write_paper_order(order: &[String]) -> bool {
    store::write_json("papers-order.json", &json!({ "order": order }))
}

/// 校验前端传来的顺序：收 papers/ 里合法相对路径（根 PDF、文件夹、夹内 PDF）。
/// 允许 '/'（文件夹层级），拒绝 \、控制符、..、隐藏路径段（对齐 server.js 的 sanitizePaperOrder）
fn sanitize_paper_order(body: &[u8]) -> Option<Vec<String>> {
    let payload = parse_json(body).ok()?;
    let arr = payload.get("order")?.as_array()?;
    let mut out: Vec<String> = Vec::new();
    for v in arr {
        let raw = match v.as_str() {
            Some(s) => s.trim(),
            None => continue,
        };
        if raw.is_empty() || raw.len() > 200 {
            continue;
        }
        if raw.contains('\\') || raw.contains('\0') || raw.contains("..") {
            continue;
        }
        if raw.starts_with('/') || raw.ends_with('/') || raw.split('/').any(|s| s.starts_with('.')) {
            continue;
        }
        if out.iter().any(|x| x == raw) {
            continue;
        }
        out.push(raw.to_string());
        if out.len() >= 5000 {
            break;
        }
    }
    Some(out)
}

/// 用户传来的相对路径规范化：\ 归一为 /、去前导 /、去首尾空白
fn normalize_rel(p: &str) -> String {
    let s = p.replace('\\', "/");
    s.trim_start_matches('/').trim().to_string()
}

/// 文件夹名清洗：去掉路径分隔符与控制符，返回干净 basename
fn sanitize_folder_name(name: &str) -> Option<String> {
    let mut n: String = name
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if (c as u32) < 0x20 => '_',
            c => c,
        })
        .collect();
    n = n.trim_start_matches(['.', ' ', '\t']).trim_end_matches(['.', ' ', '\t']).to_string();
    if n.is_empty() || n == "." || n == ".." {
        return None;
    }
    n = n.chars().take(80).collect();
    Some(n)
}

/// 在指定目录里找不重名的文件夹名（重名加 (2)(3)）
fn unique_folder_name(dir: &std::path::Path, base: &str) -> String {
    for i in 1..200u32 {
        let candidate = if i == 1 { base.to_string() } else { format!("{} ({})", base, i) };
        if std::fs::metadata(dir.join(&candidate)).is_err() {
            return candidate;
        }
    }
    format!("{}-{}", base, now_millis())
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn pdf_candidate(base: &str, index: u32) -> String {
    let stem = base
        .strip_suffix(".pdf")
        .or_else(|| base.strip_suffix(".PDF"))
        .unwrap_or(base);
    if index == 1 { base.to_owned() } else { format!("{stem} ({index}).pdf") }
}

fn library_change_error(code: &str) -> OrganizerMoveError {
    match code {
        "PAPER_NOT_FOUND" => (404, "资料不存在或无法读取"),
        "UNSAFE_PATH" | "INVALID_ARGUMENT" => (400, "文件路径无效"),
        "PATH_CONFLICT" => (409, "目标路径已有资料，请选用其他位置"),
        "DOCUMENT_CHANGED" | "FILE_CHANGED" | "FOLDER_CHANGED" | "LOCATION_CONFLICT" | "NEEDS_RECONCILIATION" => (409, "资料已发生变化，请刷新书架后重试"),
        "CROSS_VOLUME_MOVE" => (409, "不能跨磁盘移动资料，源文件已保留"),
        "RECOVERY_REQUIRED" => (409, "资料操作需要恢复，请保留源文件与目标目录"),
        _ => (500, "无法提交资料操作，请检查文件占用或磁盘空间"),
    }
}

fn interactive_operation_id() -> String {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    format!("native-{}-{}-{}", std::process::id(), now_millis(), SEQUENCE.fetch_add(1, Ordering::Relaxed))
}

fn library_change(params: &Value) -> Result<Value, OrganizerMoveError> {
    let plan = crate::integration::local_call("prt_plan_library_change", params).map_err(|error| library_change_error(error.code))?;
    let mut approval = json!({"planId": plan["planId"], "digest": plan["digest"]});
    crate::integration::local_call("approve_library_change", &approval).map_err(|error| library_change_error(error.code))?;
    approval["operationId"] = json!(interactive_operation_id());
    crate::integration::local_call("prt_apply_library_change", &approval).map_err(|error| library_change_error(error.code))
}

fn library_paper_change(source: &str, destination: Option<&str>) -> Result<Value, OrganizerMoveError> {
    let paper = crate::integration::local_call("resolve_legacy", &json!({"path": source})).map_err(|error| library_change_error(error.code))?;
    let mut plan = json!({"action": if destination.is_some() { "move" } else { "remove" },
        "paperId": paper["paperId"], "documentRevision": paper["documentRevision"], "locationRevision": paper["locationRevision"]});
    if let Some(destination) = destination { plan["destinationPath"] = json!(destination); }
    library_change(&plan)
}

fn import_pdf_bytes(folder: &str, base: &str, bytes: &[u8]) -> Result<Value, OrganizerMoveError> {
    for index in 1..=200 {
        let name = pdf_candidate(base, index);
        let relative = if folder.is_empty() { name.clone() } else { format!("{folder}/{name}") };
        match crate::integration::import_pdf(&relative, bytes, &interactive_operation_id()) {
            Ok(paper) => {
                let stable = paper["notesReady"] == true;
                return Ok(json!({"ok":true, "name":name, "folder":folder, "path":relative, "size":bytes.len(),
                    "docId":if stable { paper["paperId"].clone() } else { json!(doc_id_of(&name)) },
                    "paperId":paper["paperId"], "libraryId":paper["libraryId"], "documentRevision":paper["documentRevision"],
                    "locationRevision":paper["locationRevision"], "legacyDocId":paper["legacyDocId"], "notesReady":paper["notesReady"],
                    "url":format!("/api/pdf?paperId={}&documentRevision={}", paper["paperId"].as_str().unwrap(), paper["documentRevision"].as_str().unwrap())}));
            },
            Err(error) if error.code == "PATH_CONFLICT" => {},
            Err(error) => return Err(library_change_error(error.code)),
        }
    }
    Err(library_change_error("PATH_CONFLICT"))
}

/// 解析目标文件夹：''=根；非空必须是存在的文件夹（不存在则尝试创建，供导入用）
fn resolve_target_dir(folder_rel: &str) -> Option<std::path::PathBuf> {
    if folder_rel.is_empty() {
        return Some(dirs().papers.clone());
    }
    let abs = safe_paper_join(folder_rel)?;
    match std::fs::metadata(&abs) {
        Ok(m) if m.is_dir() => Some(abs),
        Ok(_) => None,
        Err(_) => {
            let _ = std::fs::create_dir_all(&abs);
            std::fs::metadata(&abs).map(|_| abs).ok()
        }
    }
}

/// 全库按 basename 找 PDF（旧 ?name= 链接回退用），取第一个命中的绝对路径
fn find_pdf_by_basename(dir: &std::path::Path, base: &str) -> Option<std::path::PathBuf> {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if entry.file_name().to_str().map_or(true, is_reserved_paper_name) { continue; }
            let Ok(metadata) = std::fs::symlink_metadata(&p) else { continue; };
            if is_link_metadata(&metadata) { continue; }
            if metadata.is_dir() {
                if let Some(hit) = find_pdf_by_basename(&p, base) {
                    return Some(hit);
                }
            } else if entry.file_name().to_string_lossy() == base {
                return Some(p);
            }
        }
    }
    None
}

/// /api/papers：GET 列表 / POST 保存顺序 / DELETE 删除
pub fn papers(rq: Request, method: &Method, raw_query: &str, body: &[u8]) {
    match method {
        Method::Get => papers_list(rq),
        Method::Post => match sanitize_paper_order(body) {
            Some(order) => {
                if !write_paper_order(&order) {
                    return send_json(rq, 500, &err_json("保存文件顺序失败，请检查磁盘空间与目录权限"));
                }
                send_json(rq, 200, &json!({ "ok": true, "count": order.len() }))
            }
            None => send_json(rq, 400, &err_json("请求体缺少 order 数组")),
        },
        Method::Delete => papers_delete(rq, raw_query),
        _ => send_text(rq, 405, "Method Not Allowed"),
    }
}

fn papers_list(rq: Request) {
    let dir = &dirs().papers;
    let order = paper_order();
    let rank: std::collections::HashMap<String, usize> =
        order.iter().enumerate().map(|(i, n)| (n.clone(), i)).collect();

    // 扫描一层目录：返回直接子项（文件夹 + PDF），已按 order 排序。
    // 没排过序的**保持目录扫描顺序、排在已排序项之后**（用户口径：左侧文档不做自动排序，
    // 不再按 mtime 倒序）；随后在 papers_list 末尾把看到的顺序冻结进 papers-order.json。
    fn scan_dir(dir: &std::path::Path, rel: &str, rank: &std::collections::HashMap<String, usize>) -> Vec<(bool, String, String, u64, u64)> {
        // (is_folder, name, rel, mtime, size)
        let mut items: Vec<(bool, String, String, u64, u64)> = Vec::new();
        if let Ok(rd) = std::fs::read_dir(dir) {
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.contains(['\\', '/', '\0']) || is_reserved_paper_name(&name) {
                    continue;
                }
                let child_rel = if rel.is_empty() {
                    name.clone()
                } else {
                    format!("{}/{}", rel, name)
                };
                let md = match entry.metadata() {
                    Ok(m) => m,
                    Err(_) => continue,
                };
                if is_link_metadata(&md) { continue; }
                if md.is_dir() {
                    let mtime = md
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);
                    items.push((true, name, child_rel, mtime, 0));
                } else if md.is_file() && name.to_ascii_lowercase().ends_with(".pdf") {
                    let mtime = md
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);
                    items.push((false, name, child_rel, mtime, md.len()));
                }
            }
        }
        items.sort_by(|a, b| {
            let ra = rank.get(&a.2);
            let rb = rank.get(&b.2);
            match (ra, rb) {
                // 都没排过：保持 readdir 顺序（sort_by 是稳定排序）
                (None, None) => std::cmp::Ordering::Equal,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (Some(_), None) => std::cmp::Ordering::Less,
                (Some(x), Some(y)) => x.cmp(y),
            }
        });
        items
    }

    // 递归收集文件夹树
    fn collect_tree(
        dir: &std::path::Path,
        rel: &str,
        rank: &std::collections::HashMap<String, usize>,
        folders: &mut Vec<Value>,
        papers: &mut Vec<Value>,
    ) {
        for (is_folder, name, child_rel, mtime, size) in scan_dir(dir, rel, rank) {
            if is_folder {
                folders.push(json!({ "name": name, "path": child_rel }));
                collect_tree(&dir.join(&name), &child_rel, rank, folders, papers);
            } else {
                papers.push(json!({
                    "name": name,
                    "folder": rel,
                    "path": child_rel,
                    "size": size,
                    "mtime": mtime,
                    "docId": doc_id_of(&name),
                    "url": format!("/api/pdf?path={}", encode_uri_component(&child_rel)),
                }));
            }
        }
    }

    let mut folders: Vec<Value> = Vec::new();
    let mut papers: Vec<Value> = Vec::new();
    collect_tree(dir, "", &rank, &mut folders, &mut papers);
    let identity = crate::integration::local_call("prt_list_papers", &json!({"limit": 20000})).ok();
    if let Some(identity) = &identity {
        let mapped: HashMap<_, _> = identity["papers"].as_array().into_iter().flatten()
            .filter_map(|paper| Some((paper["path"].as_str()?, paper))).collect();
        for paper in &mut papers {
            let Some(record) = paper["path"].as_str().and_then(|path| mapped.get(path)).copied() else { continue; };
            for field in ["paperId", "libraryId", "documentRevision", "locationRevision", "legacyDocId", "notesReady"] {
                paper[field] = record[field].clone();
            }
            if identity["migrationEnabled"] == true { paper["docId"] = record["paperId"].clone(); }
            paper["url"] = json!(format!("/api/pdf?paperId={}&documentRevision={}",
                record["paperId"].as_str().unwrap(), record["documentRevision"].as_str().unwrap()));
        }
    }

    // 「不做自动排序」：把这次看到的完整顺序冻结进 order 文件（已有条目保持原顺序，
    // 新出现的按显示位置追加），之后只有用户手动拖拽才会改变顺序。
    let mut seen: Vec<String> = Vec::new();
    for f in &folders {
        if let Some(p) = f.get("path").and_then(|v| v.as_str()) {
            seen.push(p.to_string());
        }
    }
    for p in &papers {
        if let Some(path) = p.get("path").and_then(|v| v.as_str()) {
            seen.push(path.to_string());
        }
    }
    {
        let seen_set: std::collections::HashSet<&str> = seen.iter().map(|s| s.as_str()).collect();
        let kept: Vec<String> = order.iter().filter(|rel| seen_set.contains(rel.as_str())).cloned().collect();
        let kept_set: std::collections::HashSet<&str> = kept.iter().map(|s| s.as_str()).collect();
        let missing: Vec<&String> = seen.iter().filter(|rel| !kept_set.contains(rel.as_str())).collect();
        if !missing.is_empty() || kept.len() != order.len() {
            let mut next = kept;
            next.extend(missing.into_iter().cloned());
            let _ = write_paper_order(&next);
        }
    }

    // count = 直接子 PDF 数（不含子文件夹里的）
    let mut by_dir: std::collections::HashMap<&str, u32> = std::collections::HashMap::new();
    for p in &papers {
        let f = p.get("folder").and_then(|v| v.as_str()).unwrap_or("");
        *by_dir.entry(f).or_insert(0) += 1;
    }
    for f in &mut folders {
        let key = f.get("path").and_then(|v| v.as_str()).unwrap_or("").to_string();
        f.as_object_mut().map(|o| o.insert("count".to_string(), json!(by_dir.get(key.as_str()).copied().unwrap_or(0))));
    }

    // 审计 §P2：默认不返回本机绝对路径；只有显式开启诊断才给
    let mut payload = Map::new();
    payload.insert("folders".to_string(), Value::Array(folders));
    payload.insert("papers".to_string(), Value::Array(papers));
    if let Some(identity) = identity {
        payload.insert("integration".to_string(), json!({"libraryId": identity["libraryId"], "migrationEnabled": identity["migrationEnabled"]}));
    }
    if diagnostics() {
        payload.insert(
            "dir".to_string(),
            Value::String(dir.to_string_lossy().to_string()),
        );
    }
    send_json(rq, 200, &Value::Object(payload));
}

/// DELETE /api/papers?path=rel.pdf（兼容 ?name=）—— 删除篇论文文件，并把它从顺序里摘掉。
/// 只删 papers/ 里的 PDF，data/ 里按 docId 存的笔记 / 会话 / 进度保留。
fn papers_delete(rq: Request, raw_query: &str) {
    let rel = normalize_rel(&query_get(raw_query, "path").or_else(|| query_get(raw_query, "name")).unwrap_or_default());
    let abs = match safe_paper_join(&rel) {
        Some(p) => p,
        None => return send_json(rq, 400, &err_json("非法文件名")),
    };
    let name = abs
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    if !name.to_ascii_lowercase().ends_with(".pdf") || name.is_empty() {
        return send_json(rq, 400, &err_json("非法文件名"));
    }
    match std::fs::metadata(&abs) {
        Ok(m) if m.is_file() => {}
        _ => return send_json(rq, 404, &err_json("文件不存在（可能已被手动删除）")),
    }
    if let Err((status, message)) = library_paper_change(&rel, None) {
        return send_json(rq, status, &err_json(message));
    }
    let mut order = paper_order();
    order.retain(|n| n != &rel);
    let _ = write_paper_order(&order);
    store::log_line(&format!("[delete] {}", rel));
    send_json(rq, 200, &json!({ "ok": true, "name": rel }));
}

/* ----------------------------------------------------------- 文件夹管理 */

/// POST /api/folders?name=xxx —— 根下新建文件夹（重名自动加 (2)）
pub fn folders_create(rq: Request, raw_query: &str) {
    let name = match sanitize_folder_name(&query_get(raw_query, "name").unwrap_or_default()) {
        Some(n) if !is_reserved_paper_name(&n) => n,
        _ => return send_json(rq, 400, &err_json("文件夹名不合法")),
    };
    let parent = normalize_rel(&query_get(raw_query, "parent").unwrap_or_default()); // '' = 根
    let abs_parent = if parent.is_empty() {
        dirs().papers.clone()
    } else {
        match safe_paper_join(&parent) {
            Some(p) if p != dirs().papers.as_path() => p,
            _ => return send_json(rq, 400, &err_json("父文件夹路径不合法")),
        }
    };
    match std::fs::metadata(&abs_parent) {
        Ok(m) if m.is_dir() => {}
        _ => return send_json(rq, 404, &err_json("父文件夹不存在")),
    }
    let final_name = unique_folder_name(&abs_parent, &name);
    match std::fs::create_dir(abs_parent.join(&final_name)) {
        Ok(()) => {
            let rel = if parent.is_empty() {
                final_name.clone()
            } else {
                format!("{}/{}", parent, final_name)
            };
            store::log_line(&format!("[mkdir] {}", rel));
            send_json(rq, 200, &json!({ "ok": true, "name": final_name, "path": rel }))
        }
        Err(e) => {
            store::log_line(&format!("[mkdir] {} 失败: {}", final_name, e));
            send_json(rq, 500, &err_json("创建文件夹失败：请检查磁盘空间与目录权限"))
        }
    }
}

/// PATCH /api/folders {from,to} —— 同级重命名文件夹（order 前缀同步）
pub fn folders_rename(rq: Request, body: &[u8]) {
    let payload = match parse_json(body) {
        Ok(p) => p,
        Err(_) => return send_json(rq, 400, &err_json("请求体不是合法 JSON")),
    };
    let from = payload
        .get("from")
        .and_then(|v| v.as_str())
        .map(normalize_rel)
        .unwrap_or_default();
    let to = match payload.get("to").and_then(|v| v.as_str()).and_then(sanitize_folder_name) {
        Some(t) => t,
        None => return send_json(rq, 400, &err_json("参数不合法")),
    };
    if from.is_empty() {
        return send_json(rq, 400, &err_json("参数不合法"));
    }
    let abs_from = match safe_paper_join(&from) {
        Some(p) if p != dirs().papers.as_path() => p,
        _ => return send_json(rq, 400, &err_json("非法路径")),
    };
    match std::fs::metadata(&abs_from) {
        Ok(m) if m.is_dir() => {}
        _ => return send_json(rq, 404, &err_json("文件夹不存在")),
    }
    let abs_to = abs_from.parent().unwrap_or(&dirs().papers).join(&to);
    if std::fs::metadata(&abs_to).is_ok() {
        return send_json(rq, 409, &err_json(&format!("已存在同名文件夹「{}」", to)));
    }
    let to_rel = match from.rfind('/') {
        Some(i) => format!("{}/{}", &from[..i], to),
        None => to.clone(),
    };
    if let Err((status, message)) = library_change(&json!({"action":"rename_folder","sourcePath":from,"destinationPath":to_rel})) {
        return send_json(rq, status, &err_json(message));
    }
    let order: Vec<String> = paper_order()
        .into_iter()
        .map(|n| {
            if n == from {
                to_rel.clone()
            } else if let Some(rest) = n.strip_prefix(&format!("{}/", from)) {
                format!("{}/{}", to_rel, rest)
            } else {
                n
            }
        })
        .collect();
    let _ = write_paper_order(&order);
    store::log_line(&format!("[rename] {} -> {}", from, to_rel));
    send_json(rq, 200, &json!({ "ok": true, "from": from, "to": to_rel }));
}

/// DELETE /api/folders?path=folder&mode=to-root|recursive —— 删除文件夹
pub fn folders_delete(rq: Request, raw_query: &str) {
    if query_get(raw_query, "mode").as_deref() == Some("empty") {
        return match delete_empty_folder_tree(&query_get(raw_query, "path").unwrap_or_default()) {
            Ok(value) => send_json(rq, 200, &value),
            Err((status, message)) => send_json(rq, status, &err_json(message)),
        };
    }
    let rel = normalize_rel(&query_get(raw_query, "path").unwrap_or_default());
    let mode = match query_get(raw_query, "mode").as_deref() {
        Some("recursive") => "recursive",
        _ => "to-root",
    };
    if rel.is_empty() {
        return send_json(rq, 400, &err_json("缺少 path"));
    }
    let abs = match safe_paper_join(&rel) {
        Some(p) if p != dirs().papers.as_path() => p,
        _ => return send_json(rq, 400, &err_json("非法路径")),
    };
    match std::fs::metadata(&abs) {
        Ok(m) if m.is_dir() => {}
        _ => return send_json(rq, 404, &err_json("文件夹不存在")),
    }
    // 收集该文件夹树下的所有 PDF
    let mut pdfs: Vec<(String, std::path::PathBuf)> = Vec::new();
    fn collect_pdfs(dir: &std::path::Path, rel: &str, out: &mut Vec<(String, std::path::PathBuf)>) {
        if let Ok(rd) = std::fs::read_dir(dir) {
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.contains(['\\', '/', '\0']) || is_reserved_paper_name(&name) {
                    continue;
                }
                let child_rel = if rel.is_empty() {
                    name.clone()
                } else {
                    format!("{}/{}", rel, name)
                };
                let p = entry.path();
                let Ok(metadata) = std::fs::symlink_metadata(&p) else { continue; };
                if is_link_metadata(&metadata) { continue; }
                if metadata.is_dir() {
                    collect_pdfs(&p, &child_rel, out);
                } else if p.is_file() && name.to_ascii_lowercase().ends_with(".pdf") {
                    out.push((child_rel, p));
                }
            }
        }
    }
    collect_pdfs(&abs, &rel, &mut pdfs);

    let n = pdfs.len();
    if mode == "recursive" {
        if let Err((status, message)) = library_change(&json!({"action":"remove_folder","sourcePath":rel})) {
            return send_json(rq, status, &err_json(message));
        }
    } else {
        for (from, p) in &pdfs {
            let base = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            let mut moved = false;
            for index in 1..=200 {
                let name = pdf_candidate(base, index);
                if std::fs::symlink_metadata(dirs().papers.join(&name)).is_ok() { continue; }
                match library_paper_change(from, Some(&name)) {
                    Ok(_) => { moved = true; break; },
                    Err((409, "目标路径已有资料，请选用其他位置")) => continue,
                    Err((status, message)) => return send_json(rq, status, &err_json(message)),
                }
            }
            if !moved { return send_json(rq, 409, &err_json("没有可用的目标文件名，未移动的文件已保留")); }
        }
        if let Err((status, message)) = delete_empty_folder_tree(&rel) {
            return send_json(rq, status, &err_json(message));
        }
    }
    let order: Vec<String> = paper_order()
        .into_iter()
        .filter(|n| n != &rel && !n.starts_with(&format!("{}/", rel)))
        .collect();
    let _ = write_paper_order(&order);
    store::log_line(&format!("[rmdir] {} mode={} pdfs={}", rel, mode, n));
    send_json(rq, 200, &json!({ "ok": true, "path": rel, "mode": mode, "moved": n }));
}

fn update_paper_order_after_move(from: &str, new_rel: &str, is_folder: bool) -> bool {
    let mut seen: HashSet<String> = HashSet::new();
    let order: Vec<String> = paper_order().into_iter().filter_map(|n| {
        let v = if n == from {
            new_rel.to_string()
        } else if is_folder {
            match n.strip_prefix(&format!("{}/", from)) {
                Some(rest) => format!("{}/{}", new_rel, rest),
                None => n,
            }
        } else { n };
        if seen.insert(v.clone()) { Some(v) } else { None }
    }).collect();
    write_paper_order(&order)
}

type OrganizerMoveError = (u16, &'static str);

fn organizer_path(value: Option<&Value>, allow_empty: bool) -> Result<String, OrganizerMoveError> {
    let value = value.and_then(Value::as_str).ok_or((400, "整理路径不合法"))?;
    if value.encode_utf16().count() > 1000 || value != value.trim()
        || value.chars().any(|c| c.is_control() || matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        || (value.is_empty() && !allow_empty) {
        return Err((400, "整理路径不合法"));
    }
    if value.is_empty() { return Ok(String::new()); }
    for part in value.split('/') {
        let lower = part.to_lowercase();
        let stem = lower.split('.').next().unwrap_or("");
        let device = ["con", "prn", "aux", "nul"].contains(&stem)
            || stem.strip_prefix("com").or_else(|| stem.strip_prefix("lpt"))
                .map(|tail| matches!(tail, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"))
                .unwrap_or(false);
        if part.is_empty() || part.encode_utf16().count() > 255 || part.starts_with('.')
            || part.ends_with('.') || part.chars().last().map(char::is_whitespace).unwrap_or(false) || device {
            return Err((400, "整理路径不合法"));
        }
    }
    Ok(value.to_string())
}

fn organizer_is_link(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_type().is_symlink() || metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    { metadata.file_type().is_symlink() }
}

/// Do not follow links/junctions while creating nested organizer destinations.
fn organizer_directory(root: &std::path::Path, relative: &str, create: bool) -> Result<PathBuf, OrganizerMoveError> {
    let mut current = root.to_path_buf();
    for part in relative.split('/').filter(|part| !part.is_empty()) {
        if is_reserved_paper_name(part) { return Err((400, "非法整理路径")); }
        current.push(part);
        let metadata = match std::fs::symlink_metadata(&current) {
            Ok(m) => m,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if !create { return Err((404, "源文件夹不存在")); }
                match std::fs::create_dir(&current) {
                    Ok(()) => {},
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {},
                    Err(_) => return Err((500, "无法创建整理文件夹")),
                }
                std::fs::symlink_metadata(&current).map_err(|_| (500, "无法检查整理文件夹"))?
            },
            Err(_) => return Err((500, "无法检查整理文件夹")),
        };
        if organizer_is_link(&metadata) || !metadata.is_dir() {
            return Err((400, "整理路径必须是本地普通文件夹"));
        }
        let resolved = std::fs::canonicalize(&current).map_err(|_| (500, "无法检查整理文件夹"))?;
        if resolved.strip_prefix(root).map_or(true, |relative| relative.components().any(|component| {
            component.as_os_str().to_str().map_or(true, is_reserved_paper_name)
        })) { return Err((400, "整理路径超出论文目录")); }
        current = resolved;
    }
    Ok(current)
}

/// Validate the complete tree first, then remove only empty directories.
/// Files and links are never removed, even when an earlier PDF move failed.
fn delete_empty_folder_tree(relative: &str) -> Result<Value, OrganizerMoveError> {
    let relative = organizer_path(Some(&json!(relative)), false)?;
    let metadata = std::fs::symlink_metadata(&dirs().papers).map_err(|_| (500, "无法检查论文目录"))?;
    if organizer_is_link(&metadata) || !metadata.is_dir() { return Err((400, "论文目录必须是本地普通文件夹")); }
    let root = std::fs::canonicalize(&dirs().papers).map_err(|_| (500, "无法检查论文目录"))?;
    organizer_directory(&root, &relative, false)?;
    fn inspect(root: &std::path::Path, relative: &str, directories: &mut Vec<String>) -> Result<(), OrganizerMoveError> {
        let absolute = organizer_directory(root, relative, false)?;
        let entries = std::fs::read_dir(&absolute).map_err(|_| (500, "无法检查空文件夹，内容已保留"))?;
        for entry in entries {
            let entry = entry.map_err(|_| (500, "无法检查空文件夹，内容已保留"))?;
            let metadata = std::fs::symlink_metadata(entry.path()).map_err(|_| (500, "无法检查空文件夹，内容已保留"))?;
            if organizer_is_link(&metadata) || !metadata.is_dir() { return Err((409, "文件夹仍包含文件或链接，已保留所有内容")); }
            let name = entry.file_name().into_string().map_err(|_| (409, "文件夹名称无法读取，内容已保留"))?;
            if name.contains(['/', '\\']) { return Err((409, "文件夹名称不合法，内容已保留")); }
            inspect(root, &format!("{}/{}", relative, name), directories)?;
        }
        directories.push(relative.to_string());
        Ok(())
    }
    let mut directories = Vec::new();
    inspect(&root, &relative, &mut directories)?;
    for current in directories {
        let absolute = organizer_directory(&root, &current, false)?;
        // remove_dir fails if a file appeared since preflight; never recurse.
        std::fs::remove_dir(&absolute).map_err(|_| (409, "文件夹仍有内容或被占用，文件已保留"))?;
    }
    let order: Vec<String> = paper_order().into_iter()
        .filter(|item| item != &relative && !item.starts_with(&format!("{}/", relative))).collect();
    if !write_paper_order(&order) { store::log_line("[rmdir] 空文件夹已删除，排序保存失败"); }
    Ok(json!({ "ok": true, "path": relative, "mode": "empty", "moved": 0 }))
}

fn organize_move_pdf(payload: &Value) -> Result<Value, OrganizerMoveError> {
    let from = organizer_path(payload.get("from"), false)?;
    let to = organizer_path(payload.get("to"), true)?;
    if !from.to_lowercase().ends_with(".pdf") { return Err((400, "整理只支持 PDF 文件")); }
    let metadata = std::fs::symlink_metadata(&dirs().papers).map_err(|_| (500, "无法检查论文目录"))?;
    if organizer_is_link(&metadata) || !metadata.is_dir() { return Err((400, "论文目录必须是本地普通文件夹")); }
    let root = std::fs::canonicalize(&dirs().papers).map_err(|_| (500, "无法检查论文目录"))?;
    let (source_parent, name) = from.rsplit_once('/').unwrap_or(("", from.as_str()));
    let source_directory = organizer_directory(&root, source_parent, false)?;
    let source = source_directory.join(name);
    let metadata = std::fs::symlink_metadata(&source).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound { (404, "源不存在（可能已被删除）") }
        else { (500, "无法检查源文件") }
    })?;
    if organizer_is_link(&metadata) || !metadata.is_file() { return Err((400, "整理只支持本地普通 PDF 文件")); }
    let destination_directory = organizer_directory(&root, &to, true)?;
    if source_directory == destination_directory {
        return Ok(json!({ "ok": true, "from": from, "to": from, "name": name, "moved": false }));
    }
    let new_rel = if to.is_empty() { name.to_string() } else { format!("{}/{}", to, name) };
    library_paper_change(&from, Some(&new_rel))?;
    if !update_paper_order_after_move(&from, &new_rel, false) { store::log_line("[organize] 文件已移动，排序保存失败"); }
    Ok(json!({ "ok": true, "from": from, "to": new_rel, "name": name, "moved": true }))
}

/// POST /api/move {from,to} —— 移动 PDF / 文件夹（含拖出拖入）；to='' 表示根
pub fn move_item(rq: Request, body: &[u8]) {
    let payload = match parse_json(body) {
        Ok(p) => p,
        Err(_) => return send_json(rq, 400, &err_json("请求体不是合法 JSON")),
    };
    if payload.get("conflict").and_then(Value::as_str) == Some("error") {
        static ORGANIZER_MOVE_LOCK: Mutex<()> = Mutex::new(());
        let _guard = ORGANIZER_MOVE_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        return match organize_move_pdf(&payload) {
            Ok(value) => send_json(rq, 200, &value),
            Err((status, message)) => send_json(rq, status, &err_json(message)),
        };
    }
    let from = payload
        .get("from")
        .and_then(|v| v.as_str())
        .map(normalize_rel)
        .unwrap_or_default();
    let to = payload
        .get("to")
        .and_then(|v| v.as_str())
        .map(normalize_rel)
        .unwrap_or_default();
    if from.is_empty() {
        return send_json(rq, 400, &err_json("缺少 from"));
    }
    let abs_from = match safe_paper_join(&from) {
        Some(p) => p,
        None => return send_json(rq, 400, &err_json("非法路径")),
    };
    let md = match std::fs::metadata(&abs_from) {
        Ok(m) => m,
        Err(_) => return send_json(rq, 404, &err_json("源不存在（可能已被删除）")),
    };
    let is_folder = md.is_dir();

    let abs_to_dir = if to.is_empty() {
        dirs().papers.clone()
    } else {
        match safe_paper_join(&to) {
            Some(p) => match std::fs::metadata(&p) {
                Ok(m) if m.is_dir() => p,
                Ok(_) => return send_json(rq, 400, &err_json("目标不是文件夹")),
                Err(_) => return send_json(rq, 404, &err_json("目标文件夹不存在")),
            },
            None => return send_json(rq, 400, &err_json("非法目标路径")),
        }
    };
    // 文件夹移动禁区：不能移到自己或自己的子孙目录里
    if is_folder && (to == from || to.starts_with(&format!("{}/", from))) {
        return send_json(rq, 400, &err_json("不能把文件夹移到自己的子目录里"));
    }

    // 移到自身所在目录：无操作（排序交给 /api/papers；绝不能走「同名同 size 去重」把源文件删了）
    let src_dir = abs_from.parent().map(|p| p.to_path_buf());
    if let Some(sd) = src_dir {
        if sd == abs_to_dir {
            let base = abs_from
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            return send_json(rq, 200, &json!({ "ok": true, "from": from, "to": to, "name": base, "moved": false }));
        }
    }

    let base = abs_from
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let (final_name, new_rel) = if is_folder {
        let name = unique_folder_name(&abs_to_dir, &base);
        let relative = if to.is_empty() { name.clone() } else { format!("{to}/{name}") };
        if let Err((status, message)) = library_change(&json!({"action":"move_folder","sourcePath":from,"destinationPath":relative})) {
            return send_json(rq, status, &err_json(message));
        }
        (name, relative)
    } else {
        let mut moved = None;
        for index in 1..=200 {
            let name = pdf_candidate(&base, index);
            let relative = if to.is_empty() { name.clone() } else { format!("{to}/{name}") };
            if std::fs::symlink_metadata(abs_to_dir.join(&name)).is_ok() { continue; }
            match library_paper_change(&from, Some(&relative)) {
                Ok(_) => { moved = Some((name, relative)); break; },
                Err((409, "目标路径已有资料，请选用其他位置")) => continue,
                Err((status, message)) => return send_json(rq, status, &err_json(message)),
            }
        }
        let Some(moved) = moved else { return send_json(rq, 409, &err_json("没有可用的目标文件名")); };
        moved
    };
    // order 前缀替换 + 去重
    let _ = update_paper_order_after_move(&from, &new_rel, is_folder);
    store::log_line(&format!("[move] {} -> {}", from, new_rel));
    send_json(rq, 200, &json!({ "ok": true, "from": from, "to": new_rel, "name": final_name, "moved": true }));
}

/* ------------------------------------------------------------------ pdf */

enum RangeSpec {
    /// 没带 Range（或格式不认识）→ 整文件 200
    None,
    /// 可满足的区间
    Ok(u64, u64),
    /// 416
    Bad,
}

/// 完全按 server.js 的 `/bytes=(\d*)-(\d*)/` + 后续夹取逻辑实现
fn parse_range(header: &str, total: u64) -> RangeSpec {
    let bytes = header.as_bytes();
    let pos = match header.find("bytes=") {
        Some(i) => i + 6,
        None => return RangeSpec::None,
    };
    let rest = &header[pos..];
    let rb = rest.as_bytes();

    let mut i = 0usize;
    while i < rb.len() && rb[i].is_ascii_digit() {
        i += 1;
    }
    let m1 = &rest[..i];

    if i >= rb.len() || rb[i] != b'-' {
        return RangeSpec::None; // 正则不匹配 → 当作没有 Range
    }
    i += 1;
    let d2 = i;
    while i < rb.len() && rb[i].is_ascii_digit() {
        i += 1;
    }
    let m2 = &rest[d2..i];
    let _ = bytes;

    let total_i: i64 = if total > i64::MAX as u64 {
        i64::MAX
    } else {
        total as i64
    };

    let (start, end): (i64, i64);
    if m1.is_empty() {
        // 后缀区间 bytes=-N
        let n: i64 = m2.parse().unwrap_or(0);
        if n == 0 {
            return RangeSpec::Bad;
        }
        start = (total_i - n).max(0);
        end = total_i - 1;
    } else {
        start = m1.parse().unwrap_or(i64::MAX); // 溢出按"超大"处理 → 416
        end = if m2.is_empty() {
            total_i - 1
        } else {
            m2.parse().unwrap_or(i64::MAX)
        };
    }

    let mut start = start;
    let mut end = end;
    if start < 0 {
        start = 0;
    }
    if end >= total_i {
        end = total_i - 1;
    }
    if start > end || start >= total_i {
        return RangeSpec::Bad;
    }
    RangeSpec::Ok(start as u64, end as u64)
}

// tiny_http 的 equiv() 只接受 &'static str，所以这里固定用字面量
fn header_of(rq: &Request, name: &'static str) -> Option<String> {
    rq.headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map(|h| h.value.as_str().to_string())
}

pub fn pdf(rq: Request, raw_query: &str, method: &Method) {
    if let Some(paper_id) = query_get(raw_query, "paperId") {
        let revision = query_get(raw_query, "documentRevision").unwrap_or_default();
        let params = json!({"paperId": paper_id, "documentRevision": revision});
        return match crate::integration::open_pdf(&params) {
            Ok((file, total)) => send_pinned_pdf(rq, method, file, total),
            Err(error) => {
                let status = match error.code {
                    "DOCUMENT_CHANGED" | "FILE_CHANGED" | "NEEDS_RECONCILIATION" => 409,
                    "PAPER_NOT_FOUND" => 404,
                    "PERMISSION_DENIED" => 403,
                    _ => 400,
                };
                send_json(rq, status, &json!({"error":{"code":error.code,"message":error.code}}));
            },
        };
    }
    let has_path = query_get(raw_query, "path").is_some();
    let rel = normalize_rel(
        &query_get(raw_query, "path")
            .or_else(|| query_get(raw_query, "name"))
            .unwrap_or_default(),
    );
    let abs = match safe_paper_join(&rel) {
        Some(p) => p,
        None => return send_text(rq, 400, "非法文件名"),
    };
    // ?name= 兼容：根目录找不到时按 basename 全库回退（旧链接）
    let abs = if !has_path {
        match std::fs::metadata(&abs) {
            Ok(m) if m.is_file() => abs,
            _ => match find_pdf_by_basename(&dirs().papers, &rel) {
                Some(hit) => hit,
                None => abs, // 404 由下面 metadata 处理
            },
        }
    } else {
        abs
    };

    let md = match std::fs::metadata(&abs) {
        Ok(m) if m.is_file() => m,
        _ => return send_text(rq, 404, "PDF 不存在"),
    };
    let total = md.len();
    let is_head = *method == Method::Head;

    let range = header_of(&rq, "range");

    match range.as_deref().map(|r| parse_range(r, total)) {
        Some(RangeSpec::Ok(start, end)) => {
            let len = end - start + 1;
            let content_range = format!("bytes {}-{}/{}", start, end, total);
            let extra: [(&str, &str); 3] = [
                ("Accept-Ranges", "bytes"),
                ("Cache-Control", "no-cache"),
                ("Content-Range", content_range.as_str()),
            ];

            if is_head {
                return send_reader(rq, 206, "application/pdf", &extra, empty(), len as usize);
            }
            match File::open(&abs).and_then(|mut f| {
                f.seek(SeekFrom::Start(start))?;
                Ok(f)
            }) {
                Ok(f) => send_reader(rq, 206, "application/pdf", &extra, f.take(len), len as usize),
                Err(e) => {
                    store::log_line(&format!("[pdf] 打开失败 {:?}: {}", abs, e));
                    send_text(rq, 404, "PDF 不存在");
                }
            }
        }
        Some(RangeSpec::Bad) => {
            let cr = format!("bytes */{}", total);
            send_raw(rq, 416, None, Vec::new(), &[("Content-Range", cr.as_str())]);
        }
        _ => {
            let extra: [(&str, &str); 2] =
                [("Accept-Ranges", "bytes"), ("Cache-Control", "no-cache")];
            if is_head {
                return send_reader(
                    rq,
                    200,
                    "application/pdf",
                    &extra,
                    empty(),
                    total as usize,
                );
            }
            match File::open(&abs) {
                Ok(f) => send_reader(
                    rq,
                    200,
                    "application/pdf",
                    &extra,
                    f.take(total),
                    total as usize,
                ),
                Err(e) => {
                    store::log_line(&format!("[pdf] 打开失败 {:?}: {}", abs, e));
                    send_text(rq, 404, "PDF 不存在");
                }
            }
        }
    }
}

fn send_pinned_pdf(rq: Request, method: &Method, mut file: std::fs::File, total: u64) {
    let range = header_of(&rq, "range");
    let parsed = range.as_deref().map(|range| parse_range(range, total));
    let mut content_range = String::new();
    let (status, start, length) = match parsed {
        Some(RangeSpec::Ok(start, end)) => {
            content_range = format!("bytes {start}-{end}/{total}");
            (206, start, end - start + 1)
        },
        Some(RangeSpec::Bad) => {
            content_range = format!("bytes */{total}");
            return send_raw(rq, 416, None, Vec::new(), &[("Content-Range", content_range.as_str())]);
        },
        _ => (200, 0, total),
    };
    let mut headers = vec![("Accept-Ranges", "bytes"), ("Cache-Control", "no-cache")];
    if !content_range.is_empty() { headers.push(("Content-Range", &content_range)); }
    if *method == Method::Head {
        return send_reader(rq, status, "application/pdf", &headers, empty(), length as usize);
    }
    if file.seek(SeekFrom::Start(start)).is_err() {
        return send_text(rq, 500, "PDF 读取失败");
    }
    send_reader(rq, status, "application/pdf", &headers, file.take(length), length as usize);
}

/* --------------------------------------------------------------- 配置 */

pub const DEFAULT_BASE_URL: &str = "https://api.deepseek.com/v1";
pub const DEFAULT_MODEL: &str = "deepseek-flash";
pub const DEFAULT_TEMPERATURE: f64 = 0.2;
pub const DEFAULT_IDLE_MS: u64 = 60_000;

/// 与 server.js 的 DEFAULT_CONFIG 完全一致（+ idleMs，前端也能读）
pub fn default_config() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("baseURL".into(), json!(DEFAULT_BASE_URL));
    m.insert("apiKey".into(), json!(""));
    m.insert("model".into(), json!(DEFAULT_MODEL));
    m.insert("visionModel".into(), json!(""));
    m.insert("targetLang".into(), json!("中文"));
    m.insert("temperature".into(), json!(DEFAULT_TEMPERATURE));
    m.insert("theme".into(), json!("light"));
    m.insert("fontSize".into(), json!(15));
    m.insert("autoTranslate".into(), json!(true));
    m.insert("stream".into(), json!(true));
    m.insert("glossary".into(), json!(""));
    m.insert("longTermMemory".into(), json!(""));
    m.insert("idleMs".into(), json!(DEFAULT_IDLE_MS));
    m
}

/// JS 的 truthiness
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// 近似 JS 的 `String(x)`
pub fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".to_string(),
        _ => String::new(),
    }
}

pub fn config(rq: Request, method: &Method, body: &[u8]) {
    static WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    match method {
        Method::Get => {
            let stored = store::read_json("config.json", json!({}));
            let mut merged = default_config();
            if let Value::Object(m) = stored {
                for (k, v) in m {
                    merged.insert(k, v);
                }
            }
            send_json(rq, 200, &crate::model_profiles::public_config(&Value::Object(merged)));
        }
        Method::Post => {
            let raw = match parse_json(body) {
                Ok(v) => v,
                // 与 server.js 一致：解析失败回 400
                Err(e) => return send_json(rq, 400, &err_json(&e)),
            };
            // 审计 §P1：严格字段白名单 + 范围限制，未知字段忽略
            let filtered = limits::sanitize_config_patch(&raw);
            let unknown: Vec<_> = filtered.ignored.iter().filter(|key| !crate::model_profiles::CONTROL_FIELDS.contains(&key.as_str())).cloned().collect();
            if !unknown.is_empty() {
                store::log_line(&format!(
                    "[diag] /api/config 忽略字段: {}",
                    unknown.join(", ")
                ));
            }
            /*
             * 超长字段 → 400，绝不截断保存（审计 §验收：「超限返回 413/400，
             * 不截断后静默保存」）。从前一个 5000 字的 model 会被悄悄存成 256 字、
             * 接口还回 200 —— 用户以为保存成功了，设置其实已经被改坏。
             */
            if !filtered.capped.is_empty() {
                let detail = filtered
                    .capped
                    .iter()
                    .map(|(f, n)| format!("{}（上限 {} 字符）", f, n))
                    .collect::<Vec<_>>()
                    .join("、");
                return send_json(
                    rq,
                    400,
                    &err_json(&format!("字段超长：{}。请缩短后重试（未保存任何改动）", detail)),
                );
            }
            let patch = Value::Object(filtered.patch);

            let _guard = WRITE_LOCK.lock().unwrap_or_else(|error| error.into_inner());
            let cur = store::read_json("config.json", json!({}));
            let base = Value::Object(default_config());
            let next = store::merge(&store::merge(&base, &cur), &patch);

            let patch_key_truthy = patch.get("apiKey").map(truthy).unwrap_or(false);
            let mut next = next;
            if !patch_key_truthy {
                // 空字符串/缺失 → 保留原来的 key
                let cur_key = cur.get("apiKey").cloned().unwrap_or(Value::Null);
                let keep = if truthy(&cur_key) {
                    cur_key
                } else {
                    json!("")
                };
                if let Value::Object(m) = &mut next {
                    m.insert("apiKey".into(), keep);
                }
            }
            if let Err(error) = crate::model_profiles::save_profiles(&store::merge(&base, &cur), &mut next, &raw, &patch) {
                return send_json(rq, 400, &err_json(&error));
            }
            let has_key = next.get("apiKey").map(truthy).unwrap_or(false);
            if !store::write_json("config.json", &next) {
                return send_json(rq, 500, &err_json("保存配置失败，请检查磁盘空间和目录权限"));
            }
            send_json(rq, 200, &json!({ "ok": true, "hasApiKey": has_key, "config": crate::model_profiles::public_config(&next) }));
        }
        _ => send_text(rq, 405, "Method Not Allowed"),
    }
}

/* ---------------------------------------------------------------- 进度 */

pub fn organizer_history(rq: Request, method: &Method, body: &[u8]) {
    static HISTORY_LOCK: Mutex<()> = Mutex::new(());
    let _guard = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let current: Value = match std::fs::read_to_string(store::data_path("organizer-history.json")) {
        Ok(text) => match serde_json::from_str::<Value>(&text) {
            Ok(value) if value.get("revision").and_then(Value::as_u64).is_some() && value.get("records").and_then(Value::as_array).is_some() => value,
            _ => return send_json(rq, 500, &err_json("整理记录无法读取，原记录已保留")),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => json!({"revision": 0, "records": []}),
        Err(_) => return send_json(rq, 500, &err_json("整理记录无法读取，原记录已保留")),
    };
    if *method == Method::Get { return send_json(rq, 200, &current); }
    if *method != Method::Post { return send_text(rq, 405, "Method Not Allowed"); }
    let payload = match parse_json(body) {
        Ok(value) => value,
        Err(_) => return send_json(rq, 400, &err_json("整理记录无效或过大，原记录已保留")),
    };
    let valid = (|| -> Option<()> {
        let revision = payload.get("revision")?.as_u64()?;
        if revision > 9_007_199_254_740_991 { return None; }
        let records = payload.get("records")?.as_array()?;
        if records.len() > 10 { return None; }
        let mut total = 0;
        for record in records {
            if record.get("id")?.as_str()?.chars().count() > 100 || record.get("date")?.as_str()?.chars().count() > 100
                || !["running", "complete", "restoring", "partial", "restored"].contains(&record.get("status")?.as_str()?) { return None; }
            for key in ["folders", "cleanup"] {
                let paths = record.get(key)?.as_array()?;
                if paths.len() > 10000 { return None; }
                for path in paths { organizer_path(Some(path), false).ok()?; }
            }
            let entries = record.get("entries")?.as_array()?;
            total += entries.len();
            if total > 20000 { return None; }
            for entry in entries {
                if !["pending", "moving", "moved", "restoring", "restored"].contains(&entry.get("state")?.as_str()?)
                    || entry.get("size")?.as_f64()? < 0.0 { return None; }
                entry.get("mtime")?.as_f64()?;
                for key in ["from", "to"] {
                    if !organizer_path(entry.get(key), false).ok()?.to_lowercase().ends_with(".pdf") { return None; }
                }
            }
        }
        Some(())
    })().is_some();
    if !valid { return send_json(rq, 400, &err_json("整理记录无效或过大，原记录已保留")); }
    if payload["revision"] != current["revision"] {
        return send_json(rq, 409, &err_json("整理记录已在其他窗口更新，请刷新后重试"));
    }
    let revision = current["revision"].as_u64().unwrap_or(0) + 1;
    let next = json!({"revision": revision, "records": payload["records"]});
    if !store::write_json("organizer-history.json", &next) {
        return send_json(rq, 500, &err_json("整理记录保存失败，已停止后续移动"));
    }
    send_json(rq, 200, &json!({"ok": true, "revision": revision}));
}

const PROGRESS_TOMBSTONES: &str = "_integrationProgressTombstones";

fn progress_time(value: &Value) -> u64 {
    value["ts"].as_u64().filter(|ts| *ts <= 9_007_199_254_740_991).unwrap_or_default()
}

fn clear_last_progress(value: &mut Value) {
    for field in ["lastDoc", "lastUrl", "lastName"] { value[field] = Value::Null; }
}

fn map_progress(mut value: Value, aliases: &Map<String, Value>) -> Value {
    if !value.is_object() { return json!({}); }
    let deleted = value.as_object_mut().unwrap().remove(PROGRESS_TOMBSTONES)
        .and_then(|value| value.as_object().cloned()).unwrap_or_default();
    if aliases.is_empty() && deleted.is_empty() { return value; }
    let mut docs = value["docs"].as_object().cloned().unwrap_or_default();
    for (legacy, owner) in aliases {
        let Some(paper_id) = owner.as_str() else { continue; };
        if deleted.contains_key(paper_id) {
            docs.remove(legacy);
            if value["lastDoc"] == legacy.as_str() { clear_last_progress(&mut value); }
            continue;
        }
        if let Some(old) = docs.get(legacy) {
            if docs.get(paper_id).map_or(true, |saved| progress_time(old) > progress_time(saved)) {
                docs.insert(paper_id.to_owned(), old.clone());
            }
        }
        if value["lastDoc"] == legacy.as_str() { value["lastDoc"] = json!(paper_id); }
    }
    for (paper_id, floor) in deleted {
        if docs.get(&paper_id).map_or(0, progress_time) > floor.as_u64().unwrap_or_default() { continue; }
        docs.remove(&paper_id);
        if value["lastDoc"] == paper_id { clear_last_progress(&mut value); }
    }
    value["docs"] = Value::Object(docs);
    value
}

/* ------------------------------------------------------- 界面偏好（持久） */

/// 界面偏好的权威副本（data/preferences.json）。WebView 的 localStorage 按 origin
/// 隔离，而本地端口被占用时会换端口 = 换 origin，偏好就会整体丢失；所以前端把
/// 「长期偏好」（主题、颜色、字号、会话归属……）镜像到这里，启动时再取回来。
/// 形状对齐 server.js：`{ prefs: { key: string } }`；写入是合并补丁，值为 null 即删除。
pub const PREFS_FILE: &str = "preferences.json";
pub const PREFS_MAX_KEYS: usize = 256;
pub const PREFS_MAX_VALUE: usize = 64 * 1024;
pub const PREFS_MAX_TOTAL: usize = 512 * 1024;

fn pref_key_ok(key: &str) -> bool {
    !key.is_empty() && key.len() <= 120
        && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b':'))
}

/// 纯函数：把补丁合进当前偏好。任何一项不合法都整体拒绝（不做部分写入）。
pub fn merge_prefs(current: &Value, patch: &Value) -> Result<Value, String> {
    let patch = patch.get("prefs").and_then(Value::as_object).ok_or("请求体缺少 prefs 对象")?;
    let mut next: Map<String, Value> = current.get("prefs").and_then(Value::as_object).cloned().unwrap_or_default();
    next.retain(|k, v| pref_key_ok(k) && v.is_string());
    for (key, value) in patch {
        if !pref_key_ok(key) { return Err(format!("偏好键不合法：{}", key.chars().take(40).collect::<String>())); }
        match value {
            Value::Null => { next.remove(key); }
            Value::String(text) if text.len() <= PREFS_MAX_VALUE => { next.insert(key.clone(), value.clone()); }
            Value::String(_) => return Err(format!("偏好值过大：{}", key)),
            _ => return Err(format!("偏好值必须是字符串：{}", key)),
        }
    }
    if next.len() > PREFS_MAX_KEYS { return Err("偏好条目过多".to_string()); }
    let total: usize = next.iter().map(|(k, v)| k.len() + v.as_str().map_or(0, str::len)).sum();
    if total > PREFS_MAX_TOTAL { return Err("偏好总量过大".to_string()); }
    Ok(json!({ "version": 1, "prefs": Value::Object(next) }))
}

/// 把 data/preferences.json 注入页面 `<head>` 最前面（早于 startup.js 与任何 module），
/// 这样换了端口 / origin 的首帧也能直接用上已保存的主题与字号，不必再发一个阻塞请求。
/// JSON 里的 `<` `>` `&` 与 U+2028/2029 一律转义，值不可能提前闭合 `<script>`。
pub fn prefs_script() -> String {
    let saved = merge_prefs(&store::read_json(PREFS_FILE, json!({})), &json!({ "prefs": {} }))
        .map(|v| v["prefs"].clone()).unwrap_or_else(|_| json!({}));
    format!("<script>window.__PRT_PREFS__={};</script>", script_safe_json(&saved))
}

pub fn script_safe_json(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string())
        .replace('<', "\\u003c").replace('>', "\\u003e").replace('&', "\\u0026")
        .replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029")
}

fn inject_prefs(html: &str) -> String {
    let mut snippet = prefs_script();
    if crate::verre_panel::available() { snippet.push_str("<meta name=\"prt-verre\" content=\"1\">"); }
    let lower = html.to_ascii_lowercase();
    if let Some(at) = lower.find("<head").and_then(|i| html[i..].find('>').map(|gt| i + gt + 1)) {
        return format!("{}\n{}{}", &html[..at], snippet, &html[at..]);
    }
    format!("{}{}", snippet, html)
}

pub fn prefs(rq: Request, method: &Method, body: &[u8]) {
    static PREFS_LOCK: Mutex<()> = Mutex::new(());
    let _guard = PREFS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let current = store::read_json(PREFS_FILE, json!({}));
    match method {
        Method::Get => {
            let clean = merge_prefs(&current, &json!({ "prefs": {} })).unwrap_or_else(|_| json!({ "version": 1, "prefs": {} }));
            send_json(rq, 200, &clean)
        }
        Method::Post => {
            let patch = match parse_json(body) {
                Ok(v) => v,
                Err(e) => return send_json(rq, 400, &err_json(&e)),
            };
            let next = match merge_prefs(&current, &patch) {
                Ok(v) => v,
                Err(e) => return send_json(rq, 400, &err_json(&e)),
            };
            if !store::write_json(PREFS_FILE, &next) {
                return send_json(rq, 500, &err_json("保存界面偏好失败，请重试"));
            }
            send_json(rq, 200, &json!({ "ok": true }))
        }
        _ => send_text(rq, 405, "Method Not Allowed"),
    }
}

pub fn state(rq: Request, method: &Method, raw_query: &str, body: &[u8]) {
    static STATE_LOCK: Mutex<()> = Mutex::new(());
    let _guard = STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    match method {
        Method::Get => {
            let cur = store::read_json("state.json", json!({}));
            send_json(rq, 200, &map_progress(cur, &integration_aliases().unwrap_or_default()));
        }
        Method::Post => {
            let mut patch = match parse_json(body) {
                Ok(v) => v,
                Err(e) => return send_json(rq, 500, &err_json(&e)),
            };
            let Some(fields) = patch.as_object_mut() else { return send_json(rq, 400, &err_json("请求体不是对象")); };
            fields.remove(PROGRESS_TOMBSTONES);
            let cur = store::read_json("state.json", json!({}));
            let mut next = store::merge(&cur, &patch);
            if let (Some(deleted), Some(docs)) = (cur[PROGRESS_TOMBSTONES].as_object(), next["docs"].as_object_mut()) {
                let aliases = integration_aliases().unwrap_or_default();
                for (legacy, owner) in aliases {
                    if !owner.as_str().is_some_and(|paper_id| deleted.contains_key(paper_id)) { continue; }
                    if let Some(saved) = cur["docs"].get(&legacy) { docs.insert(legacy, saved.clone()); }
                    else { docs.remove(&legacy); }
                }
                for (paper_id, floor) in deleted {
                    if docs.get(paper_id).map_or(0, progress_time) <= floor.as_u64().unwrap_or_default() { docs.remove(paper_id); }
                }
            }
            if !store::write_json("state.json", &next) {
                return send_json(rq, 500, &err_json("保存阅读进度失败，请重试"));
            }
            send_json(rq, 200, &json!({ "ok": true }));
        }
        Method::Delete => {
            let doc = query_get(raw_query, "doc").unwrap_or_default();
            if doc.is_empty() {
                return send_json(rq, 400, &err_json("缺少 doc"));
            }
            let mut next = store::read_json("state.json", json!({}));
            if !next.is_object() { next = json!({}); }
            let aliases = integration_aliases().unwrap_or_default();
            let paper_id = if is_stable_paper_id(&doc) { Some(doc.as_str()) } else { aliases.get(&doc).and_then(Value::as_str) };
            let key = paper_id.unwrap_or(doc.as_str());
            let before = map_progress(next.clone(), &aliases);
            let removed = before["docs"].get(key).is_some();
            if let Some(docs) = next["docs"].as_object_mut() { docs.remove(key); }
            if let Some(paper_id) = paper_id {
                if !next[PROGRESS_TOMBSTONES].is_object() { next[PROGRESS_TOMBSTONES] = json!({}); }
                let deleted = next[PROGRESS_TOMBSTONES].as_object_mut().unwrap();
                let floor = deleted.get(paper_id).and_then(Value::as_u64).unwrap_or_default();
                deleted.insert(paper_id.to_owned(), json!(now_ms().max(progress_time(&before["docs"][paper_id])).max(floor)));
            }
            if before["lastDoc"] == key { clear_last_progress(&mut next); }
            if !store::write_json("state.json", &next) {
                return send_json(rq, 500, &err_json("保存阅读进度失败，请重试"));
            }
            send_json(rq, 200, &json!({ "ok": true, "removed": removed }));
        }
        _ => send_text(rq, 405, "Method Not Allowed"),
    }
}

/* ---------------------------------------------------------------- 学习档案 */

pub fn profile(rq: Request, method: &Method, body: &[u8]) {
    static PROFILE_WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    match method {
        Method::Get => {
            let cur = store::read_json("learning-profile.json", Value::Null);
            if cur.is_object() {
                send_json(rq, 200, &cur);
            } else {
                send_json(
                    rq,
                    200,
                    &json!({ "version": 1, "revision": 0, "updatedAt": "", "selfReport": "", "selfReportAt": "", "items": [] }),
                );
            }
        }
        Method::Post => {
            let payload = match parse_json(body) {
                Ok(v) => v,
                Err(e) => return send_json(rq, 400, &err_json(&e)),
            };
            match limits::check_profile(&payload) {
                Err(msg) => send_json(rq, 400, &err_json(&msg)),
                Ok(value) => {
                    let _guard = PROFILE_WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(header) = rq.headers().iter().find(|h| h.field.equiv("If-Match")) {
                        let cur = store::read_json("learning-profile.json", json!({}));
                        let revision = cur.get("revision").and_then(Value::as_u64).unwrap_or(0);
                        if header.value.as_str().parse::<u64>().ok() != Some(revision)
                            || value.get("revision").and_then(Value::as_u64) != Some(revision + 1) {
                            return send_json(rq, 409, &err_json("学习记忆已更新，请重新读取"));
                        }
                    }
                    if !store::write_json("learning-profile.json", &value) {
                        return send_json(rq, 500, &err_json("保存学习档案失败，请重试"));
                    }
                    send_json(rq, 200, &json!({ "ok": true, "revision": value["revision"].clone() }))
                }
            }
        }
        _ => send_text(rq, 405, "Method Not Allowed"),
    }
}

/* ---------------------------------------------------------------- 笔记 */

pub fn notes(rq: Request, method: &Method, raw_query: &str, body: &[u8]) {
    let doc = query_get(raw_query, "doc").unwrap_or_else(|| "default".to_owned());
    let action = match method { Method::Get => "read", Method::Post => "write", Method::Delete => "delete",
        _ => return send_text(rq, 405, "Method Not Allowed") };
    let mut params = json!({"legacyDocId":doc_id_of(&doc),"action":action});
    if is_stable_paper_id(&doc) { params["paperId"] = json!(doc); }
    if action == "write" {
        let payload = match parse_json(body) {
            Ok(payload) => payload,
            Err(message) => return send_json(rq, 400, &err_json(&message)),
        };
        if !payload["items"].is_array() { return send_json(rq, 400, &err_json("请求体缺少 items 数组")); }
        if let Err(message) = limits::check_notes(&payload["items"]) {
            return send_json(rq, 413, &err_json(&message));
        }
        params["items"] = payload["items"].clone();
    }
    match crate::integration::legacy_notes(&params) {
        Ok(result) => send_json(rq, 200, &result),
        Err(error) => {
            let (status, message) = match error.code {
                "ENTITY_WRITE_REQUIRED" => (409, "笔记已启用版本保护，请刷新后使用逐条保存。"),
                "AMBIGUOUS_LEGACY_ID" => (409, "同名资料需要先核对归属。"),
                "INVALID_ARGUMENT" => (400, "笔记请求无效。"),
                "LIBRARY_IO_ERROR" | "INTEGRATION_UNAVAILABLE" => (500, "笔记资料库暂不可用，请重试。"),
                _ => (409, "笔记资料库暂不可用，请重试。"),
            };
            send_json(rq, status, &json!({"error":{"code":error.code,"message":message}}));
        },
    }
}

fn session_file_for(key: &str, sid: &str) -> String {
    if sid.is_empty() {
        format!("session-{}.json", key)
    } else {
        format!("session-{}-{}.json", key, sid)
    }
}

fn named_session_file(sid: &str) -> String { format!("session-{sid}.json") }

fn session_file_resolved(doc: &str, sid: &str) -> String {
    let named = logical_chat_sid(sid).then(|| named_session_file(sid));
    if let Some(file) = &named {
        if session_was_deleted(file) || named_session_exists(file, sid) { return file.clone(); }
    }
    for key in doc_key_candidates(doc) {
        let f = session_file_for(&key, sid);
        if session_was_deleted(&f) || store::read_json_opt(&f).is_some() {
            return f;
        }
    }
    if let Some(file) = named {
        let suffix = format!("-{sid}.json");
        let legacy = store::list_data_files().into_iter().filter_map(|name| {
            if !name.starts_with("session-") || !name.ends_with(&suffix) || session_was_deleted(&name) { return None; }
            let data = store::read_json_opt(&name)?;
            let (_, stored_sid) = session_identity(&name, &data)?;
            if stored_sid != sid { return None; }
            let updated = session_ts(data.get("updatedAt"));
            let updated = if updated > 0 { updated } else { session_file_times(&name).0 };
            Some((updated, name))
        }).max();
        if let Some((_, name)) = legacy { return name; }
        if !store::data_path(&file).exists() { return file; }
    }
    session_file_for(&doc_id_of(doc), sid)
}

fn named_session_exists(file: &str, sid: &str) -> bool {
    store::read_json_opt(file).is_some_and(|data| data.get("storageSid").and_then(Value::as_str) == Some(sid))
}

// Keep the old address available for document translations and legacy empty SIDs.
fn session_write_file(current: &str, sid: &str) -> String {
    if !logical_chat_sid(sid) { return current.to_string(); }
    let named = named_session_file(sid);
    if store::data_path(&named).exists() && !named_session_exists(&named, sid) {
        return current.to_string();
    }
    named
}

fn deleted_session_file(file: &str) -> String { format!("deleted-{}", file) }
fn session_was_deleted(file: &str) -> bool { store::data_path(&deleted_session_file(file)).exists() }
fn valid_session_sid(sid: &str) -> bool {
    sid.len() <= 40 && sid.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
fn logical_chat_sid(sid: &str) -> bool { !sid.is_empty() && sid != "__translate" && valid_session_sid(sid) }
fn deleted_chat_file(sid: &str) -> String { format!("deleted-chat-{sid}.json") }
fn legacy_global_deletions() -> &'static HashSet<String> {
    static SIDS: OnceLock<HashSet<String>> = OnceLock::new();
    SIDS.get_or_init(|| {
        let mut keys: Vec<_> = ["default", "__global__"].iter().flat_map(|doc| {
            [doc_id_of(doc), doc_id_of(&format!("{doc}.pdf"))]
        }).collect();
        keys.sort_by_key(|key| std::cmp::Reverse(key.len()));
        store::list_data_files().into_iter().filter_map(|name| {
            let stem = name.strip_prefix("deleted-session-")?.strip_suffix(".json")?;
            if keys.iter().any(|key| key == stem) { return None; }
            let sid = keys.iter().find_map(|key| stem.strip_prefix(key.as_str())?.strip_prefix('-'))?;
            if !logical_chat_sid(sid) { return None; }
            let mark = store::read_json_opt(&name)?;
            (mark.get("v").and_then(Value::as_u64) == Some(1)
                && mark.get("deletedAt").and_then(Value::as_u64).is_some_and(|ts| ts > 0)
                && mark.get("scope").is_none() && mark.get("movedTo").is_none()).then(|| sid.to_string())
        }).collect()
    })
}
fn chat_was_deleted(sid: &str) -> bool {
    // Older Alina versions deleted only the global owner. A move tombstone
    // and a new, explicitly file-scoped delete must stay local to their owner.
    logical_chat_sid(sid) && (legacy_global_deletions().contains(sid)
        || store::data_path(&deleted_chat_file(sid)).is_file() || session_was_deleted(&named_session_file(sid)))
}
fn deleted_session_response() -> Value {
    json!({"code":"SESSION_DELETED", "error":{"code":"SESSION_DELETED", "message":"会话已删除，请新建会话后继续。"}})
}

fn integration_aliases() -> Option<Map<String, Value>> {
    let status = crate::integration::local_call("status", &json!({})).ok()?;
    if status["migrationEnabled"] == true { status["aliasOwners"].as_object().cloned() } else { None }
}

fn doc_key_candidates(doc: &str) -> Vec<String> {
    if is_stable_paper_id(doc) {
        let mut keys = vec![doc.to_owned()];
        if let Some(aliases) = integration_aliases() {
            for (legacy, owner) in aliases {
                if owner == doc {
                    for candidate in legacy_doc_key_candidates(&legacy) {
                        if !keys.contains(&candidate) { keys.push(candidate); }
                    }
                }
            }
        }
        return keys;
    }
    legacy_doc_key_candidates(doc)
}

fn legacy_doc_key_candidates(doc: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |v: String| {
        if !v.is_empty() && !out.contains(&v) {
            out.push(v);
        }
    };
    push(doc_id_of(doc));
    let s = doc.to_string();
    let mut h: u32 = 5381;
    for b in s.bytes() {
        h = (h.wrapping_mul(33)) ^ (b as u32);
    }
    let slug: String = s
        .rsplit_once('.')
        .map(|(a, _)| a.to_string())
        .unwrap_or_else(|| s.clone())
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '_' || c == '-' || (c as u32) >= 0x4e00 { c } else { '_' })
        .take(48)
        .collect();
    push(format!("{}-{:x}", slug, h));
    out
}

/* ------------------------------------------- 会话 meta（P0 会话系统 v4） */

/// 用户手改标题的上限
const SESSION_TITLE_MAX: usize = 120;
/// 自动派生标题上限（设计文档：首条用户消息 28 字）
const SESSION_DERIVED_TITLE_MAX: usize = 28;
const SESSION_TS_MIN: f64 = 1e11;
const SESSION_TS_MAX: f64 = 1e14;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Node 的 String.prototype.slice / .length 按 UTF-16 code unit 计；
/// 这里也按 UTF-16 截断，保证 Node / Rust 写出的内容指纹逐字节一致。
fn utf16_clip(s: &str, max: usize) -> String {
    let mut out = String::new();
    let mut used = 0usize;
    for ch in s.chars() {
        let w = ch.len_utf16();
        if used + w > max {
            break;
        }
        out.push(ch);
        used += w;
    }
    out
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn collaps_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 合法的毫秒时间戳；0 表示没有/不合法
fn session_ts(v: Option<&Value>) -> u64 {
    let n = v.and_then(Value::as_f64).unwrap_or(0.0);
    if n > SESSION_TS_MIN && n < SESSION_TS_MAX {
        n.round() as u64
    } else {
        0
    }
}

fn session_entries(data: &Value) -> Vec<Value> {
    data.get("entries").and_then(Value::as_array).cloned().unwrap_or_default()
}

fn session_first_user_text(data: &Value) -> String {
    session_entries(data)
        .into_iter()
        .find(|e| {
            e.get("kind").and_then(Value::as_str) == Some("user")
                && e.get("text").and_then(Value::as_str).map(|t| !t.trim().is_empty()).unwrap_or(false)
        })
        .and_then(|e| e.get("text").and_then(Value::as_str).map(|s| s.to_string()))
        .unwrap_or_default()
}

fn session_last_entry_text(data: &Value) -> String {
    session_entries(data)
        .into_iter()
        .rev()
        .find(|e| e.get("text").and_then(Value::as_str).map(|t| !t.trim().is_empty()).unwrap_or(false))
        .and_then(|e| e.get("text").and_then(Value::as_str).map(|s| s.to_string()))
        .unwrap_or_default()
}

/// 标题：用户改过就用用户的；否则用首条用户消息；旧「解释/翻译」会话没有用户消息时
/// 退到首条有文字的助手消息，再退到首条 quote。都去掉【…】界面标记后截 28 字。
/// server.js 的 sessionTitleOf 必须保持一致。
fn session_title_of(data: &Value) -> String {
    let saved = collaps_ws(data.get("title").and_then(Value::as_str).unwrap_or(""));
    if !saved.is_empty() {
        return utf16_clip(&saved, SESSION_TITLE_MAX);
    }
    let clean = |s: &str| -> String {
        let first = collaps_ws(s);
        let mut cleaned = String::new();
        let mut skipping = false;
        for c in first.chars() {
            if c == '【' {
                skipping = true;
                continue;
            }
            if skipping {
                if c == '】' {
                    skipping = false;
                }
                continue;
            }
            cleaned.push(c);
        }
        collaps_ws(&cleaned)
    };
    let user = session_first_user_text(data);
    if !collaps_ws(&user).is_empty() {
        return utf16_clip(&clean(&user), SESSION_DERIVED_TITLE_MAX);
    }
    for e in session_entries(data) {
        if let Some(t) = e.get("text").and_then(Value::as_str) {
            if !t.trim().is_empty() {
                return utf16_clip(&clean(t), SESSION_DERIVED_TITLE_MAX);
            }
        }
    }
    for e in session_entries(data) {
        if let Some(t) = e.get("quote").and_then(Value::as_str) {
            if !t.trim().is_empty() {
                return utf16_clip(&clean(t), SESSION_DERIVED_TITLE_MAX);
            }
        }
    }
    String::new()
}

fn json_str_list(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|x| x.as_str()).map(|s| s.to_string()).collect())
        .unwrap_or_default()
}

/// docIds/docTitles 按 docId 合并去重（旧文件的引用也不能丢），最多留 12 个
fn merge_session_doc_refs(old: Option<&Value>, incoming: &Value) -> (Vec<Value>, Vec<Value>) {
    let mut ids: Vec<String> = Vec::new();
    let mut titles: Vec<String> = Vec::new();
    fn add(id: &str, title: &str, ids: &mut Vec<String>, titles: &mut Vec<String>) {
        let key = utf16_clip(&collaps_ws(id), 120);
        if key.is_empty() {
            return;
        }
        if let Some(i) = ids.iter().position(|x| x == &key) {
            if titles[i].is_empty() {
                titles[i] = utf16_clip(&collaps_ws(title), 200);
            }
            return;
        }
        ids.push(key);
        titles.push(utf16_clip(&collaps_ws(title), 200));
    }
    let old_ids = old.map(|o| json_str_list(o.get("docIds"))).unwrap_or_default();
    let old_titles = old.map(|o| json_str_list(o.get("docTitles"))).unwrap_or_default();
    for (i, id) in old_ids.iter().enumerate() {
        add(id, old_titles.get(i).map(|s| s.as_str()).unwrap_or(""), &mut ids, &mut titles);
    }
    let new_ids = json_str_list(incoming.get("docIds"));
    let new_titles = json_str_list(incoming.get("docTitles"));
    for (i, id) in new_ids.iter().enumerate() {
        add(id, new_titles.get(i).map(|s| s.as_str()).unwrap_or(""), &mut ids, &mut titles);
    }
    let start = ids.len().saturating_sub(12);
    (
        ids[start..].iter().map(|s| json!(s)).collect(),
        titles[start..].iter().map(|s| json!(s)).collect(),
    )
}

// ---- 多窗口并发合并（与 server.js 的 mergeSessionPayload 同一套规则） ----

fn session_entry_id(e: &Value) -> String {
    e.get("id")
        .and_then(Value::as_str)
        .map(|s| utf16_clip(&collaps_ws(s), 80))
        .unwrap_or_default()
}

fn session_scalar_text(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

fn session_entry_content_key(e: &Value) -> String {
    ["block", "kind", "tag", "page", "quote", "text"]
        .iter()
        .map(|k| utf16_clip(&collaps_ws(&session_scalar_text(e.get(*k))), 300))
        .collect::<Vec<_>>()
        .join("\u{1}")
}

fn session_entry_rank(e: &Value) -> u8 {
    let is_user = e.get("kind").and_then(Value::as_str) == Some("user")
        || e.get("status").and_then(Value::as_str) == Some("user");
    if is_user {
        3
    } else if e.get("status").and_then(Value::as_str) == Some("complete") {
        2
    } else if e.get("status").and_then(Value::as_str) == Some("pending") {
        0
    } else {
        1
    }
}

/// 浅合并两个 JSON 对象：over 覆盖 base；非对象时取 over。
fn shallow_merge(base: &Value, over: &Value) -> Value {
    match (base.as_object(), over.as_object()) {
        (Some(a), Some(b)) => {
            let mut m = a.clone();
            for (k, v) in b {
                m.insert(k.clone(), v.clone());
            }
            Value::Object(m)
        }
        _ => over.clone(),
    }
}

fn session_entry_generation(e: &Value) -> u64 {
    e.get("generation").and_then(Value::as_f64)
        .filter(|n| n.is_finite() && *n >= 0.0 && *n <= 9_007_199_254_740_991.0 && n.fract() == 0.0)
        .map(|n| n as u64).unwrap_or(0)
}

fn session_entry_generation_id(e: &Value) -> &str {
    if session_entry_generation(e) == 0 { return ""; }
    let id = e.get("generationId").and_then(Value::as_str).unwrap_or("");
    if !id.is_empty() && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') { id } else { "" }
}

fn compare_session_generation(a: &Value, b: &Value) -> std::cmp::Ordering {
    (session_entry_generation(a), session_entry_generation_id(a))
        .cmp(&(session_entry_generation(b), session_entry_generation_id(b)))
}

fn session_history_entry_id(row: &Value) -> String {
    utf16_clip(&collaps_ws(row.get("entryId").and_then(Value::as_str).unwrap_or("")), 80)
}

/// Associate legacy history only when both question and answer identify one
/// entry. Ambiguous repeated pairs stay untagged and keep their old behavior.
fn session_history_with_entry_ids(data: &Value) -> Vec<Value> {
    let normalized = session_with_entry_ids(data);
    let entries = normalized.get("entries").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut user_text = String::new();
    let mut pairs: Vec<(String, String, String, u64, String)> = Vec::new();
    for entry in entries.iter() {
        if entry.get("block").and_then(Value::as_str) != Some("chat") { continue; }
        if entry.get("kind").and_then(Value::as_str) == Some("user") {
            user_text = entry.get("text").and_then(Value::as_str).unwrap_or("").to_string();
            continue;
        }
        let answer = entry.get("text").and_then(Value::as_str).unwrap_or("");
        if answer.is_empty() { continue; }
        let retry_question = entry.get("retry").and_then(|v| v.get("question")).and_then(Value::as_str).unwrap_or("");
        let question = utf16_clip(if retry_question.is_empty() { &user_text } else { retry_question }, 12000);
        let id = session_entry_id(entry);
        if !id.is_empty() && !question.is_empty() {
            pairs.push((question, utf16_clip(answer, 12000), id, session_entry_generation(entry), session_entry_generation_id(entry).to_string()));
        }
    }
    let mut history = data.get("history").and_then(Value::as_array).cloned().unwrap_or_default();
    for i in 0..history.len().saturating_sub(1) {
        if history[i].get("role").and_then(Value::as_str) != Some("user")
            || history[i + 1].get("role").and_then(Value::as_str) != Some("assistant")
            || !session_history_entry_id(&history[i]).is_empty() || !session_history_entry_id(&history[i + 1]).is_empty() { continue; }
        let question = history[i].get("content").and_then(Value::as_str).unwrap_or("");
        let answer = history[i + 1].get("content").and_then(Value::as_str).unwrap_or("");
        let hits: Vec<_> = pairs.iter().filter(|p| p.0 == question && p.1 == answer).collect();
        if hits.len() != 1 { continue; }
        let pair = hits[0];
        for index in [i, i + 1] {
            if let Some(row) = history[index].as_object_mut() {
                row.insert("entryId".into(), json!(pair.2));
                row.insert("generation".into(), json!(pair.3));
                row.insert("generationId".into(), json!(pair.4));
            }
        }
    }
    history
}

/// A newer regeneration wins before completeness/length. Legacy entries use
/// generation 0; within the same attempt retain the previous merge behavior.
fn richer_entry(a: &Value, b: &Value) -> Value {
    let version = compare_session_generation(a, b);
    if !version.is_eq() { return if version.is_gt() { shallow_merge(b, a) } else { shallow_merge(a, b) }; }
    let ra = session_entry_rank(a);
    let rb = session_entry_rank(b);
    let pick_b = if ra != rb {
        rb > ra
    } else {
        utf16_len(b.get("text").and_then(Value::as_str).unwrap_or(""))
            >= utf16_len(a.get("text").and_then(Value::as_str).unwrap_or(""))
    };
    if pick_b {
        shallow_merge(a, b)
    } else {
        shallow_merge(b, a)
    }
}

fn session_teach_at(t: Option<&Value>) -> String {
    t.and_then(|v| v.get("walk"))
        .and_then(|w| w.get("updatedAt"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

/// 多窗口并发保存：按条目 id 合并（旧条目无 id 时按内容指纹兜底），
/// 顺序保持旧文件在前、本次新增追加在后；history/ops/teaching/summary 各自合并。
fn session_with_entry_ids(payload: &Value) -> Value {
    let mut out = payload.as_object().cloned().unwrap_or_default();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let entries: Vec<Value> = payload.get("entries").and_then(Value::as_array).cloned().unwrap_or_default()
        .into_iter().map(|mut row| {
            if session_entry_id(&row).is_empty() {
                let key = ["block", "kind", "tag", "page", "quote", "text"].iter()
                    .map(|k| collaps_ws(&session_scalar_text(row.get(*k)))).collect::<Vec<_>>().join("\u{1}");
                let hash = key.as_bytes().iter().fold(0xcbf29ce484222325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3));
                let stem = format!("{:016x}", hash);
                let occurrence = seen.entry(stem.clone()).or_insert(0);
                if let Some(m) = row.as_object_mut() { m.insert("id".into(), json!(format!("legacy-{}-{}", stem, occurrence))); }
                *occurrence += 1;
            }
            row
        }).collect();
    out.insert("entries".into(), json!(entries));
    Value::Object(out)
}

fn apply_session_deletions(payload: &Value, old: Option<&Value>) -> Value {
    let mut normalized = session_with_entry_ids(payload);
    let mut deleted = HashSet::new();
    let mut ids = Vec::new();
    for source in old.into_iter().chain(std::iter::once(payload)) {
        if let Some(rows) = source.get("deletedEntryIds").and_then(Value::as_array) {
            for value in rows {
                if let Some(id) = value.as_str() {
                    let id = utf16_clip(&collaps_ws(id), 80);
                    if !id.is_empty() && deleted.insert(id.clone()) { ids.push(id); }
                }
            }
        }
    }
    if let Some(m) = normalized.as_object_mut() {
        if let Some(entries) = m.get_mut("entries").and_then(Value::as_array_mut) {
            entries.retain(|row| !deleted.contains(&session_entry_id(row)));
        }
        m.insert("deletedEntryIds".into(), json!(ids));
    }
    normalized
}

fn replace_session_payload(payload: &Value, old: Option<&Value>) -> Value {
    let mut next = payload.clone();
    let clear = payload.get("entries").and_then(Value::as_array).map(Vec::is_empty).unwrap_or(false)
        && payload.get("history").and_then(Value::as_array).map(Vec::is_empty).unwrap_or(true);
    if clear {
        let previous = session_with_entry_ids(old.unwrap_or(&Value::Null));
        let mut removed = payload.get("deletedEntryIds").and_then(Value::as_array).cloned().unwrap_or_default();
        if let Some(entries) = previous.get("entries").and_then(Value::as_array) {
            removed.extend(entries.iter().map(session_entry_id).filter(|id| !id.is_empty()).map(Value::String));
        }
        if let Some(map) = next.as_object_mut() { map.insert("deletedEntryIds".into(), json!(removed)); }
    }
    apply_session_deletions(&next, old)
}

fn merge_session_payload(old: Option<&Value>, incoming: &Value) -> Value {
    let empty = json!({});
    let old_data: &Value = old.filter(|v| v.is_object()).unwrap_or(&empty);
    let next: &Value = if incoming.is_object() { incoming } else { &empty };
    let old_entries: Vec<Value> = session_with_entry_ids(old_data).get("entries").and_then(Value::as_array).cloned().unwrap_or_default();
    let new_entries: Vec<Value> = session_with_entry_ids(next).get("entries").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut by_id: HashMap<String, usize> = HashMap::new();
    let mut by_content: HashMap<String, usize> = HashMap::new();
    for (i, e) in old_entries.iter().enumerate() {
        let id = session_entry_id(e);
        if !id.is_empty() {
            by_id.insert(id, i);
        }
        by_content.entry(session_entry_content_key(e)).or_insert(i);
    }
    let mut merged: Vec<Value> = old_entries.clone();
    let mut used: HashSet<usize> = HashSet::new();
    let mut appended: Vec<Value> = Vec::new();
    for e in new_entries.iter() {
        let id = session_entry_id(e);
        let mut hit: Option<usize> = if id.is_empty() { None } else { by_id.get(&id).copied() };
        if hit.is_none() {
            if let Some(&idx) = by_content.get(&session_entry_content_key(e)) {
                // 只有「至少一方没有 id」时才按内容认领，避免同文的两条不同消息被误并
                let candidate_has_id = !session_entry_id(&old_entries[idx]).is_empty();
                if !(!id.is_empty() && candidate_has_id) {
                    hit = Some(idx);
                }
            }
        }
        match hit {
            Some(i) if !used.contains(&i) => {
                used.insert(i);
                let old_id = session_entry_id(&old_entries[i]);
                let keep_id = if old_id.is_empty() { id } else { old_id };
                let mut entry = richer_entry(&old_entries[i], e);
                if !keep_id.is_empty() {
                    if let Some(m) = entry.as_object_mut() {
                        m.insert("id".to_string(), json!(keep_id));
                    }
                }
                merged[i] = entry;
            }
            _ => appended.push(e.clone()),
        }
    }
    let entries: Vec<Value> = merged.into_iter().chain(appended.into_iter()).collect();
    // History follows its answer attempt, so a stale window cannot resurrect
    // an old answer in the next model request after regeneration.
    let history_key = |m: &Value| -> String {
        [
            session_scalar_text(m.get("role")),
            session_scalar_text(m.get("kind")),
            utf16_clip(&collaps_ws(m.get("content").and_then(Value::as_str).unwrap_or("")), 300),
            session_scalar_text(m.get("page")),
            session_scalar_text(m.get("docId")),
        ]
        .join("\u{1}")
    };
    let mut history: Vec<Value> = Vec::new();
    let mut history_slots: HashMap<String, usize> = HashMap::new();
    let winning_entries: HashMap<String, &Value> = entries.iter().map(|e| (session_entry_id(e), e)).collect();
    let deleted: HashSet<String> = [old_data, next].into_iter().flat_map(|source|
        source.get("deletedEntryIds").and_then(Value::as_array).into_iter().flatten())
        .filter_map(Value::as_str).map(|id| utf16_clip(&collaps_ws(id), 80)).collect();
    for mut row in session_history_with_entry_ids(old_data).into_iter().chain(session_history_with_entry_ids(next)) {
        let entry_id = session_history_entry_id(&row);
        let winner = winning_entries.get(&entry_id).copied();
        if !entry_id.is_empty() && (deleted.contains(&entry_id)
            || winner.map(|entry| compare_session_generation(&row, entry).is_lt()).unwrap_or(false)) { continue; }
        if let Some(entry) = winner {
            if row.get("role").and_then(Value::as_str) == Some("assistant")
                && entry.get("status").and_then(Value::as_str) == Some("complete")
                && compare_session_generation(&row, entry).is_eq() {
                if let Some(map) = row.as_object_mut() { map.insert("content".into(), json!(utf16_clip(entry.get("text").and_then(Value::as_str).unwrap_or(""), 12000))); }
            }
        }
        let key = if entry_id.is_empty() { format!("legacy:{}", history_key(&row)) }
            else { format!("entry:{}", json!([entry_id, row.get("role")])) };
        match history_slots.get(&key).copied() {
            None => { history_slots.insert(key, history.len()); history.push(row); }
            Some(index) if !entry_id.is_empty() && !compare_session_generation(&row, &history[index]).is_lt() => {
                history[index] = shallow_merge(&history[index], &row);
            }
            _ => {}
        }
    }
    // ops：按 id 取 at 较新的一份，不丢任何一边的 AI 结果记录
    let mut ops: Vec<Value> = Vec::new();
    let mut op_index: HashMap<String, usize> = HashMap::new();
    let old_ops: Vec<Value> = old_data.get("ops").and_then(Value::as_array).cloned().unwrap_or_default();
    let new_ops: Vec<Value> = next.get("ops").and_then(Value::as_array).cloned().unwrap_or_default();
    for row in old_ops.into_iter().chain(new_ops.into_iter()) {
        let key = row.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        if key.is_empty() {
            ops.push(row);
            continue;
        }
        match op_index.get(&key).copied() {
            None => {
                op_index.insert(key, ops.len());
                ops.push(row);
            }
            Some(i) => {
                let old_at = ops[i].get("at").and_then(Value::as_u64).unwrap_or(0);
                let new_at = row.get("at").and_then(Value::as_u64).unwrap_or(0);
                if new_at >= old_at {
                    ops[i] = row;
                }
            }
        }
    }
    // teaching：取 walk.updatedAt 更新的那份（ISO 字符串可直接字典序比较）
    let old_teach = old_data.get("teaching");
    let new_teach = next.get("teaching");
    let teaching = if session_teach_at(new_teach) >= session_teach_at(old_teach) {
        new_teach.cloned()
    } else {
        old_teach.cloned()
    }
    .unwrap_or(Value::Null);
    // summary：取更长的一份（连同它覆盖的条数）
    let old_summary = old_data.get("summary").and_then(Value::as_str).unwrap_or("").to_string();
    let new_summary = next.get("summary").and_then(Value::as_str).unwrap_or("").to_string();
    let use_new_summary = utf16_len(&new_summary) >= utf16_len(&old_summary);
    let summary = if use_new_summary { new_summary } else { old_summary };
    let summary_covered = if use_new_summary {
        next.get("summaryCovered").and_then(Value::as_u64).unwrap_or(0)
    } else {
        old_data.get("summaryCovered").and_then(Value::as_u64).unwrap_or(0)
    };
    let base = shallow_merge(old_data, next);
    let mut out = base.as_object().cloned().unwrap_or_default();
    out.insert("entries".to_string(), Value::Array(entries));
    out.insert("history".to_string(), Value::Array(history));
    out.insert("ops".to_string(), Value::Array(ops));
    out.insert("teaching".to_string(), teaching);
    out.insert("summary".to_string(), json!(summary));
    out.insert("summaryCovered".to_string(), json!(summary_covered));
    apply_session_deletions(&Value::Object(out), Some(old_data))
}

/// 内容指纹：与 server.js 的 sessionContentFingerprint 完全一致
fn session_content_fingerprint(data: &Value) -> String {
    let entries = data.get("entries").and_then(Value::as_array).cloned().unwrap_or_default();
    let last_text = entries
        .iter()
        .rev()
        .find(|e| e.get("text").and_then(Value::as_str).map(|t| !t.is_empty()).unwrap_or(false))
        .and_then(|e| e.get("text").and_then(Value::as_str))
        .unwrap_or("");
    let history_len = data.get("history").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
    let summary_len = utf16_len(data.get("summary").and_then(Value::as_str).unwrap_or(""));
    let covered = data.get("summaryCovered").and_then(Value::as_u64).unwrap_or(0);
    let ops_len = data.get("ops").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
    format!(
        "{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}",
        entries.len(),
        utf16_clip(last_text, 80),
        history_len,
        summary_len,
        covered,
        ops_len
    )
}

enum SessionMemoryOperation {
    Add(Value),
    Edit(Value),
    Remove(String),
    Clear,
}

struct SessionMemoryPatch {
    replacement: Option<Vec<Value>>,
    operation: Option<SessionMemoryOperation>,
}

fn valid_memory_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80
        && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn normalize_session_memory(raw: &Value) -> Result<Value, &'static str> {
    let id = raw.get("id").filter(|value| truthy(value)).map(js_string).unwrap_or_default();
    let content = utf16_clip(raw.get("content").and_then(Value::as_str).unwrap_or("").trim(), 2000);
    if !raw.is_object() || !valid_memory_id(&id) || content.is_empty() {
        return Err("会话记忆内容不合法");
    }
    let category = raw.get("category").filter(|value| truthy(value))
        .map(js_string).unwrap_or_else(|| "note".to_string());
    let category = utf16_clip(category.trim(), 50);
    Ok(json!({
        "id": id,
        "content": content,
        "category": if category.is_empty() { "note" } else { &category },
        "createdAt": session_ts(raw.get("createdAt")),
        "updatedAt": session_ts(raw.get("updatedAt")),
    }))
}

impl SessionMemoryPatch {
    fn parse(patch: &Value) -> Result<Self, &'static str> {
        let replacement = if let Some(raw) = patch.get("memories") {
            let memories = raw.as_array().filter(|items| items.len() <= 200)
                .ok_or("会话记忆列表不合法")?;
            Some(memories.iter().map(normalize_session_memory).collect::<Result<Vec<_>, _>>()?)
        } else { None };
        let operation = if let Some(raw) = patch.get("memoryOp") {
            let operation = match raw.get("action").and_then(Value::as_str) {
                Some("add") => SessionMemoryOperation::Add(normalize_session_memory(&raw["memory"])?),
                Some("edit") => SessionMemoryOperation::Edit(normalize_session_memory(&raw["memory"])?),
                Some("remove") => {
                    let id = raw.get("memory").and_then(|memory| memory.get("id"))
                        .filter(|value| truthy(value)).map(js_string).unwrap_or_default();
                    if !valid_memory_id(&id) { return Err("会话记忆编号不合法"); }
                    SessionMemoryOperation::Remove(id)
                }
                Some("clear") => SessionMemoryOperation::Clear,
                _ => return Err("会话记忆操作不合法"),
            };
            Some(operation)
        } else { None };
        Ok(Self { replacement, operation })
    }

    fn can_create(&self) -> bool {
        matches!(self.operation, Some(SessionMemoryOperation::Add(_)))
            || self.replacement.as_ref().is_some_and(|items| !items.is_empty())
    }

    fn apply(&self, next: &mut Map<String, Value>, now: u64) -> Result<(), &'static str> {
        let previous = next.get("memories").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut memories = self.replacement.clone().unwrap_or_else(|| previous.clone());
        if self.replacement.is_some() {
            for memory in &mut memories {
                let old = previous.iter().find(|item| item.get("id") == memory.get("id"));
                if session_ts(memory.get("createdAt")) == 0 {
                    let created = session_ts(old.and_then(|item| item.get("createdAt")));
                    memory["createdAt"] = json!(if created > 0 { created } else { now });
                }
                if session_ts(memory.get("updatedAt")) == 0 { memory["updatedAt"] = json!(now); }
            }
        }
        if let Some(operation) = &self.operation {
            match operation {
                SessionMemoryOperation::Clear => memories.clear(),
                SessionMemoryOperation::Remove(id) => memories.retain(|item| item.get("id").and_then(Value::as_str) != Some(id.as_str())),
                SessionMemoryOperation::Add(memory) | SessionMemoryOperation::Edit(memory) => {
                    let index = memories.iter().position(|item| item.get("id") == memory.get("id"));
                    if matches!(operation, SessionMemoryOperation::Edit(_)) && index.is_none() {
                        return Err("会话记忆不存在或已被删除");
                    }
                    let mut saved = memory.clone();
                    if session_ts(saved.get("createdAt")) == 0 {
                        let created = session_ts(index.and_then(|i| memories[i].get("createdAt")));
                        saved["createdAt"] = json!(if created > 0 { created } else { now });
                    }
                    saved["updatedAt"] = json!(now);
                    if let Some(index) = index { memories[index] = saved; } else { memories.push(saved); }
                    memories.sort_by_key(|item| std::cmp::Reverse(session_ts(item.get("createdAt"))));
                }
            }
        }
        if self.operation.is_some() || self.replacement.is_some() {
            if memories.is_empty() { next.remove("memories"); }
            else { next.insert("memories".to_string(), Value::Array(memories)); }
            next.insert("updatedAt".to_string(), json!(now));
            let revision = next.get("contentRev").and_then(Value::as_u64).unwrap_or(0);
            next.insert("contentRev".to_string(), json!(revision + 1));
        }
        Ok(())
    }
}

// Chat saves do not carry memory snapshots. Preserve the stored collection even
// when replacing/clearing the chat payload; explicit memory patches own removal.
fn merged_session_memories(old: Option<&Value>, payload: &Value) -> Vec<Value> {
    let mut memories: Vec<Value> = Vec::new();
    for data in old.into_iter().chain(std::iter::once(payload)) {
        for memory in data.get("memories").and_then(Value::as_array).into_iter().flatten() {
            let Some(id) = memory.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()) else { continue; };
            if let Some(index) = memories.iter().position(|item| item.get("id").and_then(Value::as_str) == Some(id)) {
                if session_ts(memory.get("updatedAt")) >= session_ts(memories[index].get("updatedAt")) {
                    memories[index] = memory.clone();
                }
            } else { memories.push(memory.clone()); }
        }
    }
    memories.sort_by_key(|item| std::cmp::Reverse(session_ts(item.get("createdAt"))));
    memories
}

/// POST /api/session 落盘前的整理：把 meta 补进 payload（与 Node 的 prepareSessionRecord 一致）
fn prepare_session_record(payload: &Value, old: Option<&Value>) -> Value {
    let now = now_ms();
    let fp = session_content_fingerprint(payload);
    let prev_fp = match old {
        Some(o) => o
            .get("contentFp")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .unwrap_or_else(|| session_content_fingerprint(o)),
        None => String::new(),
    };
    let changed = old.is_none() || fp != prev_fp;
    let (doc_ids, doc_titles) = merge_session_doc_refs(old, payload);
    let old_bool = |k: &str| old.and_then(|o| o.get(k)).and_then(Value::as_bool).unwrap_or(false);
    let pinned = old_bool("pinned") || payload.get("pinned").and_then(Value::as_bool).unwrap_or(false);
    let archived = old_bool("archived") || payload.get("archived").and_then(Value::as_bool).unwrap_or(false);
    let created_old = session_ts(old.and_then(|o| o.get("createdAt")));
    let created_in = session_ts(payload.get("createdAt"));
    let created_at = if created_old > 0 {
        created_old
    } else if created_in > 0 {
        created_in
    } else {
        now
    };
    let updated_old = session_ts(old.and_then(|o| o.get("updatedAt")));
    let updated_in = session_ts(payload.get("updatedAt"));
    let updated_at = if changed {
        if updated_in > 0 {
            updated_in
        } else {
            now
        }
    } else if updated_old > 0 {
        updated_old
    } else {
        now
    };
    let last_opened_old = session_ts(old.and_then(|o| o.get("lastOpenedAt")));
    let last_opened_in = session_ts(payload.get("lastOpenedAt"));
    let last_opened_at = if last_opened_in > 0 {
        last_opened_in
    } else if last_opened_old > 0 {
        last_opened_old
    } else {
        updated_at
    };
    let title_raw = payload
        .get("title")
        .and_then(Value::as_str)
        .filter(|s| !collaps_ws(s).is_empty())
        .or_else(|| old.and_then(|o| o.get("title").and_then(Value::as_str)));
    let title = utf16_clip(&collaps_ws(title_raw.unwrap_or("")), SESSION_TITLE_MAX);
    let old_source = match old.and_then(|o| o.get("titleSource")).and_then(Value::as_str) {
        Some("user") => "user",
        Some("ai") => "ai",
        _ => "auto",
    };
    let in_source = payload.get("titleSource").and_then(Value::as_str);
    // 标题来源优先级：user（手动改名）> ai（自动生成）> auto（首问派生）。
    // 普通内容保存不带 titleSource，沿用旧来源；手动改名永远优先，不能被自动标题覆盖。
    let title_source = if old_source == "user" {
        "user"
    } else if in_source == Some("user") {
        "user"
    } else if in_source == Some("ai") {
        "ai"
    } else if in_source == Some("auto") {
        "auto"
    } else {
        old_source
    };
    let folder_path = payload
        .get("folderPath")
        .and_then(Value::as_str)
        .map(|s| utf16_clip(s, 400))
        .or_else(|| old.and_then(|o| o.get("folderPath")).and_then(Value::as_str).map(|s| s.to_string()))
        .unwrap_or_default();
    let pinned_at = if pinned {
        let po = session_ts(old.and_then(|o| o.get("pinnedAt")));
        let pi = session_ts(payload.get("pinnedAt"));
        if po > 0 {
            po
        } else if pi > 0 {
            pi
        } else {
            updated_at
        }
    } else {
        0
    };
    let archived_at = if archived {
        let ao = session_ts(old.and_then(|o| o.get("archivedAt")));
        let ai = session_ts(payload.get("archivedAt"));
        if ao > 0 {
            ao
        } else if ai > 0 {
            ai
        } else {
            updated_at
        }
    } else {
        0
    };
    let content_rev = old
        .and_then(|o| o.get("contentRev"))
        .and_then(Value::as_u64)
        .unwrap_or(0)
        + if changed { 1 } else { 0 };

    let mut out = payload.as_object().cloned().unwrap_or_default();
    let memories = merged_session_memories(old, payload);
    if memories.is_empty() { out.remove("memories"); }
    else { out.insert("memories".to_string(), Value::Array(memories)); }
    out.insert("v".to_string(), json!(4));
    out.insert("folderPath".to_string(), json!(folder_path));
    out.insert("title".to_string(), json!(title));
    out.insert("titleSource".to_string(), json!(title_source));
    out.insert("createdAt".to_string(), json!(created_at));
    out.insert("updatedAt".to_string(), json!(updated_at));
    out.insert("lastOpenedAt".to_string(), json!(last_opened_at));
    out.insert("pinned".to_string(), json!(pinned));
    out.insert("pinnedAt".to_string(), json!(pinned_at));
    out.insert("archived".to_string(), json!(archived));
    out.insert("archivedAt".to_string(), json!(archived_at));
    out.insert("docIds".to_string(), Value::Array(doc_ids));
    out.insert("docTitles".to_string(), Value::Array(doc_titles));
    out.insert("contentRev".to_string(), json!(content_rev));
    out.insert("contentFp".to_string(), json!(fp));
    Value::Object(out)
}

/// 文件时间（毫秒）：(mtime, created)；created 拿不到时退回 mtime
fn session_file_times(name: &str) -> (u64, u64) {
    let p = store::data_path(name);
    let md = match std::fs::metadata(&p) {
        Ok(m) => m,
        Err(_) => return (0, 0),
    };
    let to_ms = |t: std::io::Result<SystemTime>| -> u64 {
        t.ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    };
    let mtime = to_ms(md.modified());
    let mut created = to_ms(md.created());
    if created == 0 {
        created = mtime;
    }
    (mtime, created)
}

/// 单条会话的列表项（与 Node 版 /api/sessions 的 describe 一致）
fn describe_session(name: &str, file_key: &str, sid: &str, data: &Value, folder_hint: &str) -> Option<Value> {
    if !data.is_object() || session_was_deleted(name) || chat_was_deleted(sid) { return None; }
    let (mtime, created_fallback) = session_file_times(name);
    let updated = {
        let t = session_ts(data.get("updatedAt"));
        if t > 0 { t } else { mtime }
    };
    let created = {
        let t = session_ts(data.get("createdAt"));
        if t > 0 {
            t
        } else if created_fallback > 0 {
            created_fallback
        } else {
            updated
        }
    };
    let folder = data
        .get("folderPath")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| folder_hint.to_string());
    let last_opened = session_ts(data.get("lastOpenedAt"));
    // fileKey：这一行实际存在的 doc key（历史面板要能对任意文件夹/归属模式的行做
    // 置顶/改名/归档/删除；全局共用模式下旧会话仍留在原文件夹的键上）
    Some(json!({
        "sid": sid,
        "fileKey": file_key,
        "folderPath": folder,
        "title": session_title_of(&data),
        "titleSource": match data.get("titleSource").and_then(Value::as_str) {
            Some("user") => "user",
            Some("ai") if !collaps_ws(data.get("title").and_then(Value::as_str).unwrap_or("")).is_empty() => "ai",
            _ => "auto",
        },
        "preview": utf16_clip(&collaps_ws(&session_last_entry_text(&data)), 80),
        "count": session_entries(&data).len(),
        "createdAt": created,
        "updatedAt": updated,
        "lastOpenedAt": if last_opened > 0 { last_opened } else { updated },
        "pinned": data.get("pinned").and_then(Value::as_bool).unwrap_or(false),
        "pinnedAt": session_ts(data.get("pinnedAt")),
        "archived": data.get("archived").and_then(Value::as_bool).unwrap_or(false),
        "archivedAt": session_ts(data.get("archivedAt")),
        "docIds": json_str_list(data.get("docIds")).iter().map(|s| json!(s)).collect::<Vec<Value>>(),
        "docTitles": json_str_list(data.get("docTitles")).iter().map(|s| json!(s)).collect::<Vec<Value>>(),
        "contentRev": data.get("contentRev").and_then(Value::as_u64).unwrap_or(0),
    }))
}

fn session_identity<'a>(name: &'a str, data: &'a Value) -> Option<(&'a str, &'a str)> {
    let stem = name.strip_prefix("session-")?.strip_suffix(".json")?;
    if stem.is_empty() || stem.contains(['/', '\\', ':', '\0']) { return None; }
    let split = |sid: &str| -> Option<(&'a str, &'a str)> {
        if sid.is_empty() { return Some((stem, "")); }
        let key = stem.strip_suffix(sid)?.strip_suffix('-')?;
        if key.is_empty() { return None; }
        Some((key, &stem[key.len() + 1..]))
    };
    if let Some(sid) = data.get("storageSid").and_then(Value::as_str).filter(|s| valid_session_sid(s)) {
        if logical_chat_sid(sid) && sid == stem {
            let owner = data.get("storageDoc").and_then(Value::as_str)
                .filter(|key| !key.is_empty() && !key.contains(['/', '\\', ':', '\0']));
            return Some((owner.unwrap_or("default"), stem));
        }
        if let Some(parts) = split(sid) { return Some(parts); }
    }
    let hex = |s: &str| s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    let hashed_key = |s: &str, lengths: std::ops::RangeInclusive<usize>|
        s.rsplit_once('-').is_some_and(|(_, tail)| lengths.contains(&tail.len()) && hex(tail));
    if let Some((key, suffix)) = stem.rsplit_once("-legacy-") {
        if hashed_key(key, 1..=10) && suffix.len() == 8 && hex(suffix) { return Some((key, &stem[key.len() + 1..])); }
    }
    // In a single-session legacy filename the terminal hex is the owner's
    // hash. For named sessions, split after the owner's hash so IDs may contain dashes.
    if hashed_key(stem, 6..=10) { return Some((stem, "")); }
    for lengths in [6..=10, 1..=5] {
        for (idx, _) in stem.rmatch_indices('-') {
            let (key, sid) = (&stem[..idx], &stem[idx + 1..]);
            if hashed_key(key, lengths.clone()) && !sid.is_empty() && valid_session_sid(sid) { return Some((key, sid)); }
        }
    }
    Some((stem, ""))
}

fn session_storage_owner(name: &str, data: Option<&Value>, request_doc: &str) -> String {
    data.and_then(|record| session_identity(name, record)).map(|(owner, _)| owner.to_string())
        .unwrap_or_else(|| doc_id_of(request_doc))
}

fn json_has_key(v: &Value, k: &str) -> bool {
    v.as_object().map(|o| o.contains_key(k)).unwrap_or(false)
}

/* ------------------------------------------------- 图片附件（单独存） */

const ATTACHMENT_EXTS: [&str; 3] = ["png", "jpg", "webp"];
static ATTACHMENT_SEQ: AtomicU64 = AtomicU64::new(0);

fn scoped_attachment_key(key: &str, sid: &str) -> String {
    if sid.is_empty() {
        key.to_string()
    } else {
        format!("{}-{}", key, sid)
    }
}

fn attachment_dir(doc: &str, sid: &str) -> PathBuf {
    let key = if logical_chat_sid(sid) { sid.to_string() } else { scoped_attachment_key(&doc_id_of(doc), sid) };
    store::data_path("attachments").join(key)
}

fn find_attachment_file(doc: &str, sid: &str, id: &str) -> std::io::Result<Option<PathBuf>> {
    if !valid_session_sid(sid) || !valid_attachment_id(id) { return Ok(None); }
    let find = |dir: PathBuf| -> std::io::Result<Option<PathBuf>> {
        for ext in ATTACHMENT_EXTS {
            let file = dir.join(format!("{id}.{ext}"));
            match std::fs::metadata(&file) {
                Ok(meta) if meta.is_file() => return Ok(Some(file)),
                Ok(_) => {},
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
                Err(error) => return Err(error),
            }
        }
        Ok(None)
    };
    if let Some(file) = find(attachment_dir(doc, sid))? { return Ok(Some(file)); }
    let root = store::data_path("attachments");
    for key in doc_key_candidates(doc) {
        if let Some(file) = find(root.join(scoped_attachment_key(&key, sid)))? { return Ok(Some(file)); }
    }
    if logical_chat_sid(sid) {
        let suffix = format!("-{sid}");
        match std::fs::read_dir(&root) {
            Ok(entries) => for entry in entries.flatten() {
                if entry.file_name().to_str().is_some_and(|name| name.ends_with(&suffix)) {
                    if let Some(file) = find(entry.path())? { return Ok(Some(file)); }
                }
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(error),
        }
    }
    Ok(None)
}

/// 只看文件头判断图片类型（Content-Type / 扩展名都不可信；只接受截图会用的三种）
fn sniff_image_ext(buf: &[u8]) -> Option<&'static str> {
    if buf.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some("png");
    }
    if buf.len() >= 3 && buf[0] == 0xff && buf[1] == 0xd8 && buf[2] == 0xff {
        return Some("jpg");
    }
    if buf.len() >= 12 && buf.starts_with(b"RIFF") && buf[8..12] == *b"WEBP" {
        return Some("webp");
    }
    None
}

fn valid_attachment_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// 32 位十六进制 id：时间纳秒 + 进程内自增序号（不需要密码学随机，只要不撞名）
fn new_attachment_id() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let seq = ATTACHMENT_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{:016x}{:016x}", nanos, seq)
}

/// 从会话 payload 里收集所有还被引用的附件 id（用户条目的 shots[] + retry 里的图片附件）
fn collect_attachment_ids(payload: &Value, out: &mut HashSet<String>) {
    let Some(entries) = payload.get("entries").and_then(|v| v.as_array()) else {
        return;
    };
    for e in entries {
        if let Some(shots) = e.get("shots").and_then(|v| v.as_array()) {
            for s in shots {
                if let Some(id) = s.get("id").and_then(|v| v.as_str()) {
                    if valid_attachment_id(id) {
                        out.insert(id.to_string());
                    }
                }
            }
        }
        let atts = e
            .get("retry")
            .and_then(|r| r.get("attachments"))
            .and_then(|v| v.as_array());
        if let Some(atts) = atts {
            for a in atts {
                if a.get("kind").and_then(|v| v.as_str()) != Some("image") {
                    continue;
                }
                if let Some(id) = a.get("id").and_then(|v| v.as_str()) {
                    if valid_attachment_id(id) {
                        out.insert(id.to_string());
                    }
                }
            }
        }
    }
}

/// 会话保存成功之后调用：删掉本会话目录里不再被 payload 引用的图
fn prune_attachments(doc: &str, sid: &str, payload: &Value) {
    let dir = attachment_dir(doc, sid);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let mut alive: HashSet<String> = HashSet::new();
    collect_attachment_ids(payload, &mut alive);
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Some((stem, ext)) = name.rsplit_once('.') else {
            continue;
        };
        if !ATTACHMENT_EXTS.contains(&ext) || !valid_attachment_id(stem) {
            continue;
        }
        if alive.contains(stem) {
            continue;
        }
        let _ = std::fs::remove_file(entry.path());
    }
    // 空目录也收掉：清空会话之后 data/attachments/ 下不留一堆空文件夹
    if let Ok(mut left) = std::fs::read_dir(&dir) {
        if left.next().is_none() {
            let _ = std::fs::remove_dir(&dir);
        }
    }
}

/// 删掉一个会话的整个附件目录（删除会话时用）
fn remove_attachment_dir(doc: &str, sid: &str) {
    let _ = std::fs::remove_dir_all(attachment_dir(doc, sid));
}

// Caller holds the session write lock. Publish all owners first so a retry
// can finish removing attachment directories after a partially completed cleanup.
fn delete_chat_copies(doc: &str, sid: &str) -> std::io::Result<Value> {
    use std::collections::BTreeSet;
    let marker = deleted_chat_file(sid);
    let prior = store::read_json_opt(&marker).unwrap_or(Value::Null);
    let named = named_session_file(sid);
    let mut keys = BTreeSet::from([doc_id_of(doc)]);
    if let Some(data) = store::read_json_opt(&named) {
        if let Some((key, stored_sid)) = session_identity(&named, &data) {
            if stored_sid == sid { keys.insert(key.to_string()); }
        }
    }
    if let Some(owners) = prior.get("owners").and_then(Value::as_array) {
        for owner in owners {
            let key = owner.get("fileKey").and_then(Value::as_str).unwrap_or("");
            if !key.is_empty() && !key.contains(['/', '\\', ':', '\0']) && owner.get("sid").and_then(Value::as_str) == Some(sid) {
                keys.insert(key.to_string());
            }
        }
    }
    let suffix = format!("-{sid}.json");
    for entry in std::fs::read_dir(store::data_path(""))? {
        let entry = entry?;
        let Some(name) = entry.file_name().into_string().ok() else { continue };
        if !name.starts_with("session-") || !name.ends_with(&suffix) { continue; }
        if let Some((key, stored_sid)) = session_identity(&name, &store::read_json(&name, Value::Null)) {
            if stored_sid == sid { keys.insert(key.to_string()); }
        }
    }
    let owners: Vec<_> = keys.iter().map(|key| json!({"fileKey":key,"sid":sid})).collect();
    let deleted_at = prior.get("deletedAt").and_then(Value::as_u64).unwrap_or_else(now_ms);
    if !store::write_json(&marker, &json!({"v":1,"deletedAt":deleted_at,"owners":owners})) {
        return Err(std::io::Error::other("cannot save logical chat deletion"));
    }
    let mut files: Vec<_> = keys.iter().map(|key| session_file_for(key, sid)).collect();
    if named_session_exists(&named, sid) { files.push(named); }
    let attachments = store::data_path("attachments");
    let images = keys.iter().map(|key| attachments.join(scoped_attachment_key(key, sid)))
        .chain(std::iter::once(attachment_dir(doc, sid)));
    for result in files.iter().map(|file| std::fs::remove_file(store::data_path(file)))
        .chain(images.map(std::fs::remove_dir_all)) {
            if let Err(e) = result {
                if e.kind() != std::io::ErrorKind::NotFound { return Err(e); }
            }
    }
    Ok(json!({"ok":true,"owners":owners}))
}

pub fn attachment(rq: Request, method: &Method, raw_query: &str, body: &[u8]) {
    let doc = query_get(raw_query, "doc").unwrap_or_else(|| "default".to_string());
    let sid: String = query_get(raw_query, "sid")
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(40)
        .collect();
    let dir = attachment_dir(&doc, &sid);
    match method {
        Method::Post => {
            let _guard = session_write_lock().lock().unwrap_or_else(|e| e.into_inner());
            if chat_was_deleted(&sid) { return send_json(rq, 409, &deleted_session_response()); }
            if body.is_empty() {
                return send_json(rq, 400, &err_json("空图片"));
            }
            let ext = match sniff_image_ext(body) {
                Some(e) => e,
                None => return send_json(rq, 400, &err_json("只支持 PNG / JPEG / WebP 截图")),
            };
            let id = new_attachment_id();
            if let Err(e) = std::fs::create_dir_all(&dir) {
                store::log_line(&format!("[attachment] 建目录失败: {}", e));
                return send_json(rq, 500, &err_json("保存截图失败（磁盘空间或目录权限）"));
            }
            let path = dir.join(format!("{}.{}", id, ext));
            if let Err(e) = std::fs::write(&path, body) {
                store::log_line(&format!("[attachment] 写文件失败: {}", e));
                return send_json(rq, 500, &err_json("保存截图失败（磁盘空间或目录权限）"));
            }
            send_json(
                rq,
                200,
                &json!({ "ok": true, "id": id, "mime": mime_of(&format!(".{}", ext)) }),
            );
        }
        Method::Get => {
            let id = query_get(raw_query, "id").unwrap_or_default();
            if !valid_attachment_id(&id) {
                return send_json(rq, 400, &err_json("附件 id 不合法"));
            }
            match find_attachment_file(&doc, &sid, &id).and_then(|file| {
                file.map(|path| std::fs::read(&path).map(|bytes| (path, bytes))).transpose()
            }) {
                Ok(Some((path, bytes))) => {
                    let name = path.file_name().and_then(|value| value.to_str()).unwrap_or("");
                    send_raw(rq, 200, Some(mime_of(&extname(name))), bytes, &[])
                }
                Ok(None) => send_json(rq, 404, &err_json("附件不存在（可能已被清理）")),
                Err(e) => {
                    store::log_line(&format!("[attachment] 读文件失败: {}", e));
                    send_json(rq, 500, &err_json("读取截图失败"))
                }
            }
        }
        _ => send_text(rq, 405, "Method Not Allowed"),
    }
}


/// 会话文件 read-modify-write 的全局串行锁：多窗口并发保存必须「读-合并-写」原子完成。
fn session_write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

type SessionMoveError = (u16, &'static str, &'static str);
const SESSION_MOVE_FAILED: SessionMoveError = (500, "SESSION_MOVE_FAILED", "转换会话失败，原会话已保留，请重试");

fn move_attachment_file(doc: &str, sid: &str, id: &str) -> Result<Option<PathBuf>, SessionMoveError> {
    find_attachment_file(doc, sid, id).map_err(|_| SESSION_MOVE_FAILED)
}

// Preserve evidence docId/page while making old implicit image ownership explicit.
fn relocate_session_images(owner: &mut Value, ids: Vec<String>, fallback_doc: &str, fallback_sid: &str,
    from_doc: &str, from_sid: &str, to_doc: &str, to_sid: &str,
    copies: &mut HashMap<String, PathBuf>) -> Result<(), SessionMoveError> {
    if !owner.is_object() { return Ok(()); }
    let explicit = owner.get("attachmentDoc").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
    let mut doc = explicit.clone().unwrap_or_else(|| if fallback_doc.is_empty() { from_doc } else { fallback_doc }.to_string());
    let mut sid = owner.get("attachmentSid").and_then(Value::as_str).unwrap_or(fallback_sid).to_string();
    let refs: HashSet<String> = ids.into_iter().filter(|id| valid_attachment_id(id)).collect();
    let mut files: Vec<Option<PathBuf>> = refs.iter().map(|id| move_attachment_file(&doc, &sid, id)).collect::<Result<_, _>>()?;
    if explicit.is_none() && files.iter().any(Option::is_none) {
        let scoped: Vec<Option<PathBuf>> = refs.iter().map(|id| move_attachment_file(from_doc, from_sid, id)).collect::<Result<_, _>>()?;
        if scoped.iter().all(Option::is_some) { doc = from_doc.to_string(); sid = from_sid.to_string(); files = scoped; }
    }
    if files.iter().any(Option::is_none) {
        return Err((409, "SESSION_ATTACHMENT_MISSING", "原会话的截图附件不完整，暂时无法转换"));
    }
    let is_source = sid == from_sid && (logical_chat_sid(&sid) || doc_id_of(&doc) == doc_id_of(from_doc));
    if is_source {
        for file in files.into_iter().flatten() {
            if let Some(name) = file.file_name().and_then(|s| s.to_str()) { copies.insert(name.to_string(), file); }
        }
        if explicit.is_some() || !refs.is_empty() {
            owner["attachmentDoc"] = json!(to_doc); owner["attachmentSid"] = json!(to_sid);
        }
    } else if !refs.is_empty() {
        owner["attachmentDoc"] = json!(doc); owner["attachmentSid"] = json!(sid);
    }
    Ok(())
}

fn move_one_session(body: &Value) -> Result<Value, SessionMoveError> {
    let from_doc = body.get("fromDoc").and_then(Value::as_str).unwrap_or("").trim();
    let to_doc = body.get("toDoc").and_then(Value::as_str).unwrap_or("").trim();
    let from_sid = body.get("fromSid").and_then(Value::as_str);
    let to_sid = body.get("toSid").and_then(Value::as_str);
    let folder = body.get("folderPath").and_then(Value::as_str);
    let valid_sid = |sid: &str| sid.len() <= 40 && sid.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-');
    if from_doc.is_empty() || to_doc.is_empty() || from_doc.encode_utf16().count() > 240 || to_doc.encode_utf16().count() > 240
        || !from_sid.map(valid_sid).unwrap_or(false) || !to_sid.map(|s| !s.is_empty() && valid_sid(s)).unwrap_or(false)
        || from_sid == Some("__translate") || to_sid == Some("__translate")
        || !folder.map(|s| s.encode_utf16().count() <= 400).unwrap_or(false) || doc_id_of(from_doc) == doc_id_of(to_doc) {
        return Err((400, "SESSION_MOVE_INVALID", "会话转换参数不合法"));
    }
    let (from_sid, to_sid, folder) = (from_sid.unwrap(), to_sid.unwrap(), folder.unwrap());
    // This existing lock covers both keys and all ordinary session writes/deletes.
    let _guard = session_write_lock().lock().unwrap_or_else(|e| e.into_inner());
    let from_file = session_file_resolved(from_doc, from_sid);
    let existing_target = session_file_resolved(to_doc, to_sid);
    let to_file = session_write_file(&existing_target, to_sid);
    if session_was_deleted(&from_file) || chat_was_deleted(from_sid) { return Err((409, "SESSION_DELETED", "原会话已删除或已转换")); }
    let mut next = store::read_json_opt(&from_file).filter(Value::is_object)
        .ok_or((404, "SESSION_NOT_FOUND", "原会话不存在"))?;
    let from_owner = session_storage_owner(&from_file, Some(&next), from_doc);
    if doc_id_of(&from_owner) != doc_id_of(from_doc) && !doc_key_candidates(from_doc).contains(&from_owner) {
        return Err((404, "SESSION_NOT_FOUND", "原会话不存在"));
    }
    // Inspect the latest snapshot while holding the same lock as streaming saves.
    if next.get("entries").and_then(Value::as_array).map(|entries| entries.iter().any(|entry|
        entry.get("kind").and_then(Value::as_str) != Some("user")
            && entry.get("status").and_then(Value::as_str) == Some("pending"))).unwrap_or(false) {
        return Err((409, "SESSION_GENERATING", "会话仍有未完成的回答，请等待完成；若上次已中断，请先恢复并重试，再完成或停止后移动。"));
    }
    let target_dir = attachment_dir(to_doc, to_sid);
    if session_was_deleted(&existing_target) || chat_was_deleted(to_sid) || store::data_path(&existing_target).exists() || target_dir.exists() {
        return Err((409, "SESSION_TARGET_EXISTS", "目标会话已存在，请重新转换"));
    }
    next["folderPath"] = json!(folder);
    next["storageSid"] = json!(to_sid);
    next["storageDoc"] = json!(doc_id_of(to_doc));
    let draft_owner = json!({"docId": format!("session:{}:{}", doc_id_of(to_doc), to_sid), "mode":"chat"});
    next["draftOwner"] = draft_owner.clone();
    let mut copies = HashMap::new();
    if let Some(entries) = next.get_mut("entries").and_then(Value::as_array_mut) {
        for entry in entries {
            let retry = entry.get("retry").cloned().unwrap_or(Value::Null);
            let nonempty = |value: Option<&Value>| value.and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
            let retry_doc = nonempty(retry.get("attachmentDoc")).or_else(|| nonempty(retry.get("docId")))
                .or_else(|| nonempty(entry.get("docId"))).unwrap_or_else(|| from_doc.to_string());
            let retry_sid = retry.get("attachmentSid").and_then(Value::as_str).unwrap_or(from_sid).to_string();
            let row_doc = nonempty(retry.get("attachmentDoc")).or_else(|| nonempty(entry.get("docId")))
                .or_else(|| nonempty(retry.get("docId"))).unwrap_or_else(|| from_doc.to_string());
            let shot_ids = entry.get("shots").and_then(Value::as_array).map(|shots| shots.iter()
                .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string)).collect()).unwrap_or_default();
            relocate_session_images(entry, shot_ids, &row_doc, &retry_sid, from_doc, from_sid, to_doc, to_sid, &mut copies)?;
            if let Some(retry) = entry.get_mut("retry").filter(|r| r.is_object()) {
                let ids = retry.get("attachments").and_then(Value::as_array).map(|attachments| attachments.iter()
                    .filter(|a| a.get("kind").and_then(Value::as_str) == Some("image") || a.get("screenshot").and_then(Value::as_bool) == Some(true))
                    .filter_map(|a| a.get("id").and_then(Value::as_str).map(str::to_string)).collect()).unwrap_or_default();
                relocate_session_images(retry, ids, &retry_doc, &retry_sid, from_doc, from_sid, to_doc, to_sid, &mut copies)?;
                if retry.get("kind").and_then(Value::as_str).unwrap_or("chat") == "chat" { retry["composerOwner"] = draft_owner.clone(); }
            }
        }
    }
    let stage_dir = target_dir.with_file_name(format!("{}.moving-{}", target_dir.file_name().unwrap().to_string_lossy(), new_attachment_id()));
    let mut published_images = false;
    let mut published_session = false;
    let mut committed = false;
    let result = (|| -> Result<Value, SessionMoveError> {
        if !copies.is_empty() {
            std::fs::create_dir_all(&stage_dir).map_err(|_| SESSION_MOVE_FAILED)?;
            for (name, source) in copies {
                let destination = stage_dir.join(name);
                let size = std::fs::copy(&source, &destination).map_err(|_| SESSION_MOVE_FAILED)?;
                if std::fs::metadata(&source).map_err(|_| SESSION_MOVE_FAILED)?.len() != size {
                    return Err(SESSION_MOVE_FAILED);
                }
            }
            std::fs::rename(&stage_dir, &target_dir).map_err(|_| SESSION_MOVE_FAILED)?;
            published_images = true;
        }
        if !store::write_json(&to_file, &next) { return Err(SESSION_MOVE_FAILED); }
        published_session = true;
        let tombstone = if logical_chat_sid(from_sid) { deleted_chat_file(from_sid) } else { deleted_session_file(&from_file) };
        if !store::write_json(&tombstone, &json!({"v":1,"deletedAt":now_ms(),"movedTo":{"doc":to_doc,"sid":to_sid}})) {
            return Err(SESSION_MOVE_FAILED);
        }
        committed = true;
        let _ = store::remove_file(&from_file); // a leftover backup is hidden by its tombstone
        Ok(json!({"ok":true,"doc":to_doc,"sid":to_sid,"draftOwner":draft_owner}))
    })();
    if !committed && published_session { let _ = store::remove_file(&to_file); }
    if !committed && published_images { let _ = std::fs::remove_dir_all(&target_dir); }
    let _ = std::fs::remove_dir_all(&stage_dir);
    result
}

pub fn sessions_move(rq: Request, body: &[u8]) {
    let payload = match parse_json(body) {
        Ok(value) => value,
        Err(error) => return send_json(rq, 400, &err_json(&error)),
    };
    match move_one_session(&payload) {
        Ok(result) => send_json(rq, 200, &result),
        Err((status, code, message)) => send_json(rq, status, &json!({"code":code,"error":{"code":code,"message":message}})),
    }
}

pub fn session(rq: Request, method: &Method, raw_query: &str, body: &[u8]) {
    let doc = query_get(raw_query, "doc").unwrap_or_else(|| "default".to_string());
    let raw_sid = query_get(raw_query, "sid").unwrap_or_default();
    let sid = raw_sid
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(40)
        .collect::<String>();
    match method {
        Method::Get => {
            let file = session_file_resolved(&doc, &sid);
            if session_was_deleted(&file) || chat_was_deleted(&sid) {
                send_json(rq, 200, &json!({"entries":[],"history":[],"ops":[],"deleted":true,"code":"SESSION_DELETED"}))
            } else {
                send_json(rq, 200, &apply_session_deletions(&store::read_json(&file, json!({"entries":[],"history":[],"ops":[]})), None))
            }
        }
        Method::Post => {
            let payload = match parse_json(body) {
                Ok(v) => v,
                Err(e) => return send_json(rq, 400, &err_json(&e)),
            };
            // 审计 §P1：条目数 + 总字符数 + 附件元数据体积
            if let Err(msg) = limits::check_session(&payload) {
                return send_json(rq, 413, &err_json(&msg));
            }
            // 会话 meta（v4）：标题/文件夹/时间戳/置顶归档/内容指纹由服务端统一维护，
            // 前端只传 entries/history/ops… 也能补出一份完整会话文件
            // 多窗口：merge=1 时与磁盘旧内容按条目 id 合并；read-modify-write 全程持锁，避免并发抹写。
            let merge = query_get(raw_query, "merge").as_deref() == Some("1");
            let stored = {
                let _guard = session_write_lock().lock().unwrap_or_else(|e| e.into_inner());
                let file = session_file_resolved(&doc, &sid);
                if session_was_deleted(&file) || chat_was_deleted(&sid) { return send_json(rq, 409, &deleted_session_response()); }
                let old = store::read_json_opt(&file);
                let mut merged = if merge {
                    merge_session_payload(old.as_ref(), &payload)
                } else {
                    replace_session_payload(&payload, old.as_ref())
                };
                let storage_doc = session_storage_owner(&file, old.as_ref(), &doc);
                if logical_chat_sid(&sid) && !doc_key_candidates(&doc).contains(&storage_doc) {
                    if let Some(old) = &old {
                        merged["folderPath"] = old.get("folderPath").cloned().unwrap_or(Value::Null);
                    }
                }
                let mut record = prepare_session_record(&merged, old.as_ref());
                record["storageSid"] = json!(sid);
                if logical_chat_sid(&sid) {
                    record["storageDoc"] = json!(storage_doc);
                }
                if !store::write_json(&session_write_file(&file, &sid), &record) {
                    return send_json(rq, 500, &err_json("保存阅读会话失败，请重试"));
                }
                prune_attachments(&doc, &sid, &record);
                record
            };
            // 图片单独存：会话写成功之后按「还引用着的 id」清理本会话的附件目录
            // （清空会话 = 没有引用 → 图全删；发送失败留下的孤儿图也在这里被清掉）
            send_json(
                rq,
                200,
                &json!({
                    "ok": true,
                    "updatedAt": stored.get("updatedAt").and_then(Value::as_u64).unwrap_or(0),
                    "contentRev": stored.get("contentRev").and_then(Value::as_u64).unwrap_or(0),
                }),
            );
        }
        // 会话 meta / 记忆的小改动，只允许白名单字段；记忆操作不替换聊天正文。
        Method::Patch => {
            let patch = match parse_json(body) {
                Ok(v) => v,
                Err(e) => return send_json(rq, 400, &err_json(&e)),
            };
            if !patch.is_object() {
                return send_json(rq, 400, &err_json("会话 meta 必须是对象"));
            }
            let memory_patch = match SessionMemoryPatch::parse(&patch) {
                Ok(memory_patch) => memory_patch,
                Err(message) => return send_json(rq, 400, &err_json(message)),
            };
            let _guard = session_write_lock().lock().unwrap_or_else(|e| e.into_inner());
            let file = session_file_resolved(&doc, &sid);
            if session_was_deleted(&file) || chat_was_deleted(&sid) { return send_json(rq, 409, &deleted_session_response()); }
            let now = now_ms();
            let previous = store::read_json_opt(&file).filter(Value::is_object);
            let storage_doc = session_storage_owner(&file, previous.as_ref(), &doc);
            let cur = match previous {
                Some(value) => value,
                _ if memory_patch.can_create() => json!({"entries":[],"history":[],"ops":[],"createdAt":now,"updatedAt":now}),
                _ => return send_json(rq, 404, &err_json("会话不存在或已被删除")),
            };
            let mut next = cur.as_object().cloned().unwrap_or_default();
            if json_has_key(&patch, "title") {
                let t = utf16_clip(
                    &collaps_ws(patch.get("title").and_then(Value::as_str).unwrap_or("")),
                    SESSION_TITLE_MAX,
                );
                if t.is_empty() {
                    next.remove("title");
                    next.insert("titleSource".to_string(), json!("auto"));
                } else {
                    // 带 titleSource='ai' 的是自动标题；普通改名保持 user（手动最优先）
                    let source = if patch.get("titleSource").and_then(Value::as_str) == Some("ai") {
                        "ai"
                    } else {
                        "user"
                    };
                    next.insert("title".to_string(), json!(t));
                    next.insert("titleSource".to_string(), json!(source));
                }
            }
            if json_has_key(&patch, "titleSource")
                && patch.get("titleSource").and_then(Value::as_str) != Some("ai")
            {
                let keep_user = patch.get("titleSource").and_then(Value::as_str) == Some("user")
                    && next.get("title").and_then(Value::as_str).map(|s| !s.is_empty()).unwrap_or(false);
                next.insert(
                    "titleSource".to_string(),
                    json!(if keep_user { "user" } else { "auto" }),
                );
            }
            if json_has_key(&patch, "pinned") {
                let pinned = patch.get("pinned").and_then(Value::as_bool).unwrap_or(false);
                let cur_at = session_ts(next.get("pinnedAt"));
                let at = if pinned {
                    if cur_at > 0 { cur_at } else { now }
                } else {
                    0
                };
                next.insert("pinned".to_string(), json!(pinned));
                next.insert("pinnedAt".to_string(), json!(at));
            }
            if json_has_key(&patch, "archived") {
                let archived = patch.get("archived").and_then(Value::as_bool).unwrap_or(false);
                let cur_at = session_ts(next.get("archivedAt"));
                let at = if archived {
                    if cur_at > 0 { cur_at } else { now }
                } else {
                    0
                };
                next.insert("archived".to_string(), json!(archived));
                next.insert("archivedAt".to_string(), json!(at));
            }
            if json_has_key(&patch, "lastOpenedAt") {
                let t = session_ts(patch.get("lastOpenedAt"));
                if t > 0 {
                    next.insert("lastOpenedAt".to_string(), json!(t));
                }
            }
            if let Err(message) = memory_patch.apply(&mut next, now) {
                return send_json(rq, 404, &err_json(message));
            }
            next.insert("v".to_string(), json!(4));
            next.insert("storageSid".to_string(), json!(sid));
            if logical_chat_sid(&sid) {
                next.insert("storageDoc".to_string(), json!(storage_doc));
            }
            if session_ts(next.get("createdAt")) == 0 {
                let fallback = session_ts(next.get("updatedAt"));
                next.insert(
                    "createdAt".to_string(),
                    json!(if fallback > 0 { fallback } else { now }),
                );
            }
            let next = Value::Object(next);
            if !store::write_json(&session_write_file(&file, &sid), &next) {
                return send_json(rq, 500, &err_json("更新会话失败，请重试"));
            }
            let title_source = if next.get("titleSource").and_then(Value::as_str) == Some("user") {
                "user"
            } else if next.get("titleSource").and_then(Value::as_str) == Some("ai")
                && next.get("title").and_then(Value::as_str).map(|s| !s.is_empty()).unwrap_or(false)
            {
                "ai"
            } else {
                "auto"
            };
            send_json(
                rq,
                200,
                &json!({
                    "ok": true,
                    "session": {
                        "sid": sid,
                        "title": session_title_of(&next),
                        "titleSource": title_source,
                        "pinned": next.get("pinned").and_then(Value::as_bool).unwrap_or(false),
                        "pinnedAt": session_ts(next.get("pinnedAt")),
                        "archived": next.get("archived").and_then(Value::as_bool).unwrap_or(false),
                        "archivedAt": session_ts(next.get("archivedAt")),
                        "lastOpenedAt": session_ts(next.get("lastOpenedAt")),
                    }
                }),
            );
        }
        // 删掉一个会话文件（不碰论文本身）。与 Node 版一致：文件本来就不在也算成功（幂等）。
        Method::Delete => {
            let _guard = session_write_lock().lock().unwrap_or_else(|e| e.into_inner());
            if logical_chat_sid(&sid) && raw_sid == sid {
                return match delete_chat_copies(&doc, &sid) {
                    Ok(result) => send_json(rq, 200, &result),
                    Err(_) => send_json(rq, 500, &err_json("删除会话失败，请重试")),
                };
            }
            let file = session_file_resolved(&doc, &sid);
            if !session_was_deleted(&file) && !store::write_json(&deleted_session_file(&file), &json!({"v":1,"scope":"file","deletedAt":now_ms()})) {
                return send_json(rq, 500, &err_json("删除会话失败"));
            }
            let existed = store::data_path(&file).exists();
            if !existed || store::remove_file(&file) {
                // 会话没了，它单独存的截图附件也一起删（否则会变成永远没人引用的垃圾文件）
                remove_attachment_dir(&doc, &sid);
                send_json(rq, 200, &json!({"ok":true}))
            } else {
                send_json(rq, 500, &err_json("删除会话失败"))
            }
        }
        _ => send_text(rq, 405, "Method Not Allowed"),
    }
}

pub fn sessions(rq: Request, _method: &Method, raw_query: &str) {
    let doc = query_get(raw_query, "doc");
    let folder_path = utf16_clip(&query_get(raw_query, "folderPath").unwrap_or_default(), 400);
    let scope_all = query_get(raw_query, "scope").map(|s| s == "all").unwrap_or(false);
    let archived = query_get(raw_query, "archived").unwrap_or_else(|| "all".to_string());
    let q = collaps_ws(&query_get(raw_query, "q").unwrap_or_default()).to_lowercase();
    let limit = query_get(raw_query, "limit")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(200)
        .clamp(1, 500);

    let names = store::list_data_files();
    let mut out: Vec<Value> = Vec::new();
    let keys = doc.as_deref().map(doc_key_candidates).unwrap_or_default();
    for name in &names {
        let Some(stem) = name.strip_prefix("session-").and_then(|s| s.strip_suffix(".json")) else { continue };
        if stem == "__translate" || stem.ends_with("-__translate") && !named_session_exists(name, stem) { continue; }
        let folder_key = keys.iter().filter(|key| stem == key.as_str() || stem.strip_prefix(key.as_str()).is_some_and(|s| s.starts_with('-')))
            .max_by_key(|key| key.len());
        let Some(data) = store::read_json_opt(name) else { continue };
        let Some((mut key, mut sid)) = session_identity(name, &data) else { continue };
        if !scope_all && data.get("storageSid").and_then(Value::as_str).is_none() {
            if let Some(folder_key) = folder_key {
                key = folder_key;
                sid = stem.strip_prefix(key).and_then(|s| s.strip_prefix('-')).unwrap_or("");
            }
        }
        if sid == "__translate" { continue; }
        if logical_chat_sid(sid) && sid != stem {
            let named = named_session_file(sid);
            if session_was_deleted(&named) || named_session_exists(&named, sid) { continue; }
        }
        if !scope_all {
            let matches = if keys.is_empty() {
                data.get("folderPath").and_then(Value::as_str).unwrap_or("") == folder_path
            } else {
                keys.iter().any(|candidate| candidate == key)
            };
            if !matches { continue; }
        }
        if let Some(item) = describe_session(name, key, sid, &data, if scope_all { "" } else { &folder_path }) {
            out.push(item);
        }
    }
    // archived=0 只看活跃（默认），1 只看已归档，all 全都返回
    if archived == "0" || archived == "1" {
        let want = archived == "1";
        out.retain(|s| s.get("archived").and_then(Value::as_bool).unwrap_or(false) == want);
    }
    if !q.is_empty() {
        out.retain(|s| {
            let hay = format!(
                "{}\n{}\n{}",
                s.get("title").and_then(Value::as_str).unwrap_or(""),
                s.get("preview").and_then(Value::as_str).unwrap_or(""),
                s.get("folderPath").and_then(Value::as_str).unwrap_or("")
            )
            .to_lowercase();
            hay.contains(&q)
        });
    }
    let ts = |s: &Value, k: &str| s.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    out.sort_by(|a, b| {
        let ap = a.get("pinned").and_then(Value::as_bool).unwrap_or(false);
        let bp = b.get("pinned").and_then(Value::as_bool).unwrap_or(false);
        if ap != bp {
            return if ap { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater };
        }
        if ap && bp {
            return ts(b, "pinnedAt")
                .partial_cmp(&ts(a, "pinnedAt"))
                .unwrap_or(std::cmp::Ordering::Equal);
        }
        ts(b, "updatedAt")
            .partial_cmp(&ts(a, "updatedAt"))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let total = out.len();
    out.truncate(limit);
    send_json(
        rq,
        200,
        &json!({ "sessions": out, "scope": if scope_all { "all" } else { "folder" }, "total": total }),
    );
}

/// 文件夹改名后更新会话归属；命名会话与附件继续使用同一个 SID。
pub fn sessions_move_folder(rq: Request, body: &[u8]) {
    let payload = match parse_json(body) {
        Ok(v) => v,
        Err(e) => return send_json(rq, 400, &err_json(&e)),
    };
    let valid_key = |k: &str| {
        !k.is_empty()
            && k.len() <= 120
            && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
    };
    let from_key = payload.get("fromKey").and_then(Value::as_str).unwrap_or("");
    let to_key = payload.get("toKey").and_then(Value::as_str).unwrap_or("");
    if !valid_key(from_key) || !valid_key(to_key) {
        return send_json(rq, 400, &err_json("文件夹 key 不合法"));
    }
    let to_path = utf16_clip(payload.get("toPath").and_then(Value::as_str).unwrap_or(""), 400);
    let empty_ok = json!({ "ok": true, "migrated": 0, "attachments": 0 });
    if from_key == to_key {
        return send_json(rq, 200, &empty_ok);
    }
    let from_doc = doc_id_of(from_key);
    let to_doc = doc_id_of(to_key);
    let _guard = session_write_lock().lock().unwrap_or_else(|e| e.into_inner());
    let names = store::list_data_files();
    let mut migrated = 0usize;
    for name in &names {
        if !name.starts_with("session-") || !name.ends_with(".json") { continue; }
        let mut data = match store::read_json_opt(name) {
            Some(v) if v.is_object() => v,
            _ => continue,
        };
        let Some((owner, sid)) = session_identity(name, &data) else { continue };
        if owner != from_doc || sid == "__translate" || chat_was_deleted(sid) || session_was_deleted(name) { continue; }
        if session_file_resolved(&from_doc, sid) != *name { continue; }
        let target = if sid.is_empty() { session_file_for(&to_doc, sid) } else { session_write_file(name, sid) };
        if session_was_deleted(&target) { continue; }
        let sid = sid.to_string();
        data["v"] = json!(4);
        data["folderPath"] = json!(to_path);
        data["storageSid"] = json!(sid);
        data["storageDoc"] = json!(to_doc);
        if store::write_json(&target, &data) { migrated += 1; }
    }
    let mut attachments = 0usize;
    let old_dir = attachment_dir(from_key, "");
    let new_dir = attachment_dir(to_key, "");
    if old_dir != new_dir && !session_was_deleted(&session_file_for(&to_doc, "")) {
        if let Ok(entries) = std::fs::read_dir(&old_dir) {
            if std::fs::create_dir_all(&new_dir).is_ok() {
                for entry in entries.flatten().filter(|entry| entry.path().is_file()) {
                    if std::fs::copy(entry.path(), new_dir.join(entry.file_name())).is_ok() { attachments += 1; }
                }
            }
        }
    }
    send_json(
        rq,
        200,
        &json!({ "ok": true, "migrated": migrated, "attachments": attachments }),
    );
}

/* ------------------------------------------------------------ 静态资源 */

/* ---------------------------------------------------------------- upload */

/// 文件名洗净：去掉路径分隔符和控制字符，保证以 .pdf 结尾
fn sanitize_pdf_name(name: &str) -> Option<String> {
    let mut n: String = name
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if (c as u32) < 0x20 => '_',
            c => c,
        })
        .collect();
    n = n.trim_start_matches(['.', ' ', '\t']).trim().to_string();
    if n.is_empty() {
        return None;
    }
    if !n.to_lowercase().ends_with(".pdf") {
        n.push_str(".pdf");
    }
    if n.chars().count() > 150 {
        n = n.chars().take(146).collect::<String>() + ".pdf";
    }
    Some(n)
}

/// POST /api/upload?name=xxx.pdf[&folder=rel]  —— 原始字节就是 PDF 内容
pub fn upload(rq: Request, method: &Method, raw_query: &str, body: &[u8]) {
    if *method != Method::Post {
        return send_text(rq, 405, "Method Not Allowed");
    }
    let raw = query_get(raw_query, "name").unwrap_or_else(|| "uploaded.pdf".to_string());
    let lower = raw.to_ascii_lowercase();
    let is_presentation = lower.ends_with(".ppt") || lower.ends_with(".pptx");
    let pdf_name = if is_presentation { format!("{}.pdf", &raw[..raw.rfind('.').unwrap()]) } else { raw.clone() };
    let name = match sanitize_pdf_name(&pdf_name) {
        Some(n) => n,
        None => return send_json(rq, 400, &err_json("文件名不合法")),
    };
    let folder_rel = normalize_rel(&query_get(raw_query, "folder").unwrap_or_default());
    if resolve_target_dir(&folder_rel).is_none() {
        return send_json(rq, 400, &err_json("目标文件夹不存在或不可写"));
    }
    if body.is_empty() {
        return send_json(rq, 400, &err_json("空文件"));
    }
    let converted;
    let body = if is_presentation {
        converted = match crate::powerpoint::convert(body, &raw, &query_get(raw_query, "taskId").unwrap_or_default()) {
            Ok(pdf) => pdf,
            Err((status, message)) => return send_json(rq, status, &err_json(message)),
        };
        converted.as_slice()
    } else { body };
    if !body.starts_with(b"%PDF-") {
        return send_json(rq, 400, &err_json("这不是一个 PDF 文件"));
    }

    match import_pdf_bytes(&folder_rel, &name, body) {
        Ok(result) => {
            store::log_line(&format!("[upload] {} ({}KB)", result["path"], body.len() / 1024));
            send_json(rq, 200, &result);
        },
        Err((status, message)) => send_json(rq, status, &err_json(message)),
    }
}

pub fn static_file(rq: Request, decoded_path: &str, is_head: bool) {
    let key = match static_asset_key(decoded_path) {
        Some(k) => k,
        None => return send_text(rq, 400, "Bad path"),
    };

    if let Some(asset) = assets::get(&key) {
        let ext = extname(&key);
        // 应用自己的 HTML 页面：注入 token（审计 §P0 第 2 条：只注入本应用页面）
        if ext.eq_ignore_ascii_case(".html") {
            let html = String::from_utf8_lossy(&asset.data).to_string();
            let injected = inject_prefs(&auth::inject_into_html(&html));
            return send_html(rq, injected.into_bytes(), is_head);
        }
        let mime = mime_of(&ext);
        return send_raw(
            rq,
            200,
            Some(mime),
            asset.data.into_owned(),
            &[("Cache-Control", "no-cache")],
        );
    }

    // 单页应用：未知且没有扩展名的路径回落到 index.html
    if extname(&key).is_empty() {
        if let Some(index) = assets::get("index.html") {
            let html = String::from_utf8_lossy(&index.data).to_string();
            let injected = inject_prefs(&auth::inject_into_html(&html));
            return send_html(rq, injected.into_bytes(), is_head);
        }
    }

    send_text(rq, 404, "Not Found")
}

/* ---------------------------------------------------------------- 工具 */

pub fn parse_json(body: &[u8]) -> Result<Value, String> {
    if body.is_empty() {
        return Err("请求体不能为空".to_string());
    }
    serde_json::from_slice::<Value>(body).map_err(|e| format!("请求体解析失败: {}", e))
}

/* ------------------------------------------------------- 参考文献检索 */

fn http_agent() -> ureq::Agent {
    http_agent_with(10, 15)
}

/// 带 native-tls 的 agent。必须显式装 TLS 连接器：ureq 用的是
/// `default-features = false, features = ["native-tls"]`，不装的话
/// 所有 https 请求都会报 "no TLS backend is configured"（联网导入就踩过这个）。
fn http_agent_with(connect_secs: u64, read_secs: u64) -> ureq::Agent {
    let mut b = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(connect_secs))
        .timeout_read(std::time::Duration::from_secs(read_secs))
        .timeout_write(std::time::Duration::from_secs(15));
    if let Ok(c) = ureq::native_tls::TlsConnector::new() {
        b = b.tls_connector(std::sync::Arc::new(c));
    }
    b.build()
}

fn fetch_text(agent: &ureq::Agent, url: &str) -> Option<String> {
    match agent
        .get(url)
        .set("User-Agent", "prt/1.0 (local; reference lookup)")
        .call()
    {
        Ok(r) => r.into_string().ok(),
        Err(_) => None,
    }
}


/// 刊名 / 出版信息的前缀：以这些词开头的段不是标题（JS 里是 `REF_VENUE_RE`）
const REF_VENUE_PREFIXES: [&str; 35] = [
    "in", "proceedings", "proc", "advances", "journal", "transactions", "conference", "workshop",
    "symposium", "arxiv", "corr", "page", "pages", "vol", "pp", "press", "ieee", "acm", "springer",
    "elsevier", "wiley", "neurips", "nips", "icml", "iclr", "cvpr", "iccv", "eccv", "acl", "emnlp",
    "naacl", "aaai", "ijcai", "kdd", "sigir",
];

fn is_cjk_char(c: char) -> bool {
    ('\u{4e00}'..='\u{9fa5}').contains(&c)
}

fn has_cjk(s: &str) -> bool {
    s.chars().any(is_cjk_char)
}

/// JS 的 `\b`（`\w` = 字母数字下划线）
fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `lower` 是不是以 `kw` 开头、且 `kw` 后面是词的边界（等价 JS 的 `^kw\b`）
fn has_word_prefix(lower: &str, kw: &str) -> bool {
    match lower.strip_prefix(kw) {
        Some(rest) => rest.chars().next().map(|c| !is_word_char(c)).unwrap_or(true),
        None => false,
    }
}

fn is_venue_like(t: &str) -> bool {
    let lower = t.to_lowercase();
    REF_VENUE_PREFIXES.iter().any(|kw| has_word_prefix(&lower, kw))
}

/// `V.` → 真（段尾是「开头或空白 + 单个大写字母」= 缩写点）
fn ends_with_single_upper(s: &str) -> bool {
    let t = s.trim_end();
    let mut it = t.chars().rev();
    match it.next() {
        Some(c) if c.is_ascii_uppercase() => {}
        _ => return false,
    }
    match it.next() {
        None => true,
        Some(c) => c.is_whitespace(),
    }
}

/// `Hochreiter, S` → 真（段尾是「逗号 + 空白 + 单个大写字母」= 完整的作者名写法）
/// 这种段末的点号是句子边界，该切；`V. Sindhwani` 那种才不切。
fn ends_with_comma_upper(s: &str) -> bool {
    let t = s.trim_end();
    let mut it = t.chars().rev();
    match it.next() {
        Some(c) if c.is_ascii_uppercase() => {}
        _ => return false,
    }
    for c in it {
        if c.is_whitespace() {
            continue;
        }
        return c == ',';
    }
    false
}

/// 「姓, 名首字母」被切成一段：`Hochreiter, S` / `Schmidhuber, J.`（JS `/,[ ]*[A-Z]\.?$/`）
fn ends_with_comma_initial(s: &str) -> bool {
    let t = s.trim_end().trim_end_matches('.');
    if !ends_with_single_upper(t) {
        return false;
    }
    let mut it = t.chars().rev();
    it.next(); // 那个大写字母
    let mut saw_comma = false;
    for c in it {
        if c.is_whitespace() {
            continue;
        }
        saw_comma = c == ',';
        break;
    }
    saw_comma
}

/// `V.` / `A.` 这种单个大写字母（可带点）的词
fn is_initial_token(w: &str) -> bool {
    let b = w.strip_suffix('.').unwrap_or(w);
    let mut it = b.chars();
    matches!(it.next(), Some(c) if c.is_ascii_uppercase()) && it.next().is_none()
}

/// `Smith,` / `Smith.` / `Smith` 这种「首字母大写、后面全是字母」的词（JS `/^[A-Z][A-Za-z'’-]+[,.]?$/`）
fn is_name_token(w: &str) -> bool {
    let b = w.strip_suffix(',').or_else(|| w.strip_suffix('.')).unwrap_or(w);
    let mut it = b.chars();
    match it.next() {
        Some(c) if c.is_ascii_uppercase() => {}
        _ => return false,
    }
    let rest: Vec<char> = it.collect();
    !rest.is_empty()
        && rest
            .iter()
            .all(|c| c.is_ascii_alphabetic() || matches!(c, '\'' | '’' | '-'))
}

/// `/(^|\s)[A-Z]\.[\s,]/` —— 段里有没有「缩写点 + 后面还是作者」的形态
fn has_initial_dot_pattern(t: &str) -> bool {
    let cs: Vec<char> = t.chars().collect();
    for (i, &c) in cs.iter().enumerate() {
        if c != '.' || i == 0 {
            continue;
        }
        if !cs[i - 1].is_ascii_uppercase() {
            continue;
        }
        let before_ok = i < 2 || cs[i - 2].is_whitespace();
        let after_ok = cs.get(i + 1).map(|n| n.is_whitespace() || *n == ',').unwrap_or(false);
        if before_ok && after_ok {
            return true;
        }
    }
    false
}

/// 按「句末点号」切段，但缩写点不切（`V. Sindhwani`），中文句号照切。
/// 与 server.js 的 `splitRefSegments` 逐条一致。
fn split_ref_segments(s: &str) -> Vec<String> {
    let cs: Vec<char> = s.chars().collect();
    let mut out: Vec<String> = Vec::new();
    let mut buf = String::new();
    fn flush(out: &mut Vec<String>, buf: &mut String) {
        let t = buf.trim();
        if !t.is_empty() {
            out.push(t.to_string());
        }
        buf.clear();
    }
    for (i, &ch) in cs.iter().enumerate() {
        if matches!(ch, '。' | '．' | '！' | '？') {
            flush(&mut out, &mut buf);
            continue;
        }
        if ch == '.' {
            let next_is_ws = cs.get(i + 1).map(|c| c.is_whitespace()).unwrap_or(true);
            if next_is_ws {
                let initial = ends_with_single_upper(&buf);
                if !initial || ends_with_comma_upper(&buf) {
                    flush(&mut out, &mut buf);
                    continue;
                }
            }
        }
        buf.push(ch);
    }
    flush(&mut out, &mut buf);
    out
}

/// 这一段像不像「作者列表」
fn looks_like_authors(seg: &str) -> bool {
    let t = seg.trim();
    if t.is_empty() {
        return false;
    }
    let words: Vec<&str> = t.split_whitespace().collect();
    if !words.is_empty() && words.iter().all(|w| is_initial_token(w)) {
        return true; // 纯缩写：V. T. S.
    }
    // 作者列表被切成两段的后半截：`and Schmidhuber, J`
    if words.len() >= 2
        && words.len() <= 6
        && matches!(words[0].to_ascii_lowercase().as_str(), "and" | "&")
        && !t.contains(',')
    {
        return true;
    }
    if ends_with_comma_initial(t) {
        return true; // 「姓, 名首字母」被切成一段
    }
    let lower = t.to_lowercase();
    if ends_with_phrase(&lower, "et al.") || ends_with_phrase(&lower, "et al")
        || lower.ends_with("等人") || lower.ends_with("等")
    {
        return true; // et al. / 等
    }
    if words.len() > 16 {
        return false; // 太长不像作者
    }
    let commas = t.chars().filter(|c| matches!(c, ',' | '，' | '、')).count();
    let ands = words.iter().any(|w| w.eq_ignore_ascii_case("and")) || t.contains('&');
    if commas >= 2 {
        return true; // A, B, C
    }
    if commas >= 1 && (ands || (has_cjk(t) && t.chars().count() <= 20)) {
        return true;
    }
    if has_initial_dot_pattern(t) {
        let names = words.iter().filter(|w| is_initial_token(w) || is_name_token(w)).count();
        if names >= words.len().saturating_sub(1) {
            return true; // 带缩写的人名：J. Smith
        }
    }
    false
}

/// 结尾是不是一个独立的短语（前面必须是开头或空白）
fn ends_with_phrase(lower: &str, phrase: &str) -> bool {
    match lower.strip_suffix(phrase) {
        Some(head) => head.is_empty() || head.ends_with(char::is_whitespace),
        None => false,
    }
}

/// 这一段像不像「标题」（而不是出版信息 / 期刊名 / 页码）
fn looks_like_title(seg: &str) -> bool {
    let t = seg.trim();
    if t.is_empty() || is_venue_like(t) {
        return false;
    }
    let letters = t.chars().filter(|c| c.is_ascii_alphabetic() || is_cjk_char(*c)).count();
    if has_cjk(t) {
        return t.chars().count() >= 6; // 中文标题没空格，按字数
    }
    letters >= 12 && t.split_whitespace().count() >= 2
}

/// 去掉开头的 `[12]`（纯数字的编号）
fn strip_ref_number(s: &str) -> String {
    if let Some(rest) = s.strip_prefix('[') {
        if let Some(close) = rest.find(']') {
            let num = &rest[..close];
            if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) {
                return rest[close + 1..].trim_start().to_string();
            }
        }
    }
    s.to_string()
}

/// 去掉首尾的点号 / 空白，并截到 160 字（JS `cleanTitle`）
fn clean_title(t: &str) -> String {
    let is_trim = |c: char| c.is_whitespace() || matches!(c, '.' | ',' | ';' | ':' | '，' | '。' | '；' | '：');
    t.trim_matches(is_trim).chars().take(160).collect()
}

/// 从一条参考文献里猜标题。与 server.js 的 `guessTitle` 逐条一致。
fn guess_title(reference: &str) -> String {
    let collapsed = reference.split_whitespace().collect::<Vec<_>>().join(" ");
    let s = strip_ref_number(&collapsed);
    if s.is_empty() {
        return String::new();
    }
    let segs = split_ref_segments(&s);
    if segs.is_empty() {
        return String::new();
    }
    let mut i = 0usize;
    while i + 1 < segs.len() && i < 6 && looks_like_authors(&segs[i]) {
        i += 1;
    }
    for seg in segs.iter().skip(i) {
        if looks_like_title(seg) {
            return clean_title(seg);
        }
    }
    clean_title(&segs[i])
}

/// 猜出来的标题能不能拿去检索：单字母 / 一两个词的碎片不算（JS `titleIsSearchable`）
fn title_is_searchable(t: &str) -> bool {
    let s = t.trim();
    let letters = s.chars().filter(|c| c.is_ascii_alphabetic() || is_cjk_char(*c)).count();
    if has_cjk(s) {
        return letters >= 4; // 中文标题没空格，4 个字就够
    }
    if letters < 6 {
        return false;
    }
    let words = s.split_whitespace().count();
    words >= 2 || letters >= 8
}

/// 归一化成一堆词（小写、只留字母数字汉字）。与 JS `normWords` 同口径：
/// 注意这里不能用 `is_alphanumeric()`，那会把西里尔 / 希腊字母也算进词里。
fn norm_words(x: &str) -> Vec<String> {
    let mut s = String::new();
    for c in x.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() || is_cjk_char(c) {
            s.push(c);
        } else {
            s.push(' ');
        }
    }
    s.split_whitespace().map(|w| w.to_string()).collect()
}

/// 去重后的词集合（JS 里用的是 `Set`）
fn unique_words(x: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for w in norm_words(x) {
        if !out.contains(&w) {
            out.push(w);
        }
    }
    out
}

/// 这条结果和我们搜的那个标题到底是不是同一篇（JS `resultMatchesTitle`）。
/// 检索标题认错时几个源都会返回一堆无关论文，老实现照单全收 —— 这就是用户看到的
/// 「我都不知道这个查找是怎么在找」。
fn result_matches_title(search_title: &str, confident: bool, cand_title: &str) -> bool {
    let q = unique_words(search_title);
    let c = unique_words(cand_title);
    if q.is_empty() || c.is_empty() {
        return false;
    }
    let hit = c.iter().filter(|w| q.contains(w)).count();
    if !confident {
        // 标题没认出来（退回整条文献串）：只要求候选标题的词几乎都出现在这条串里
        return hit as f64 / c.len() as f64 >= 0.8;
    }
    hit as f64 / q.len().max(c.len()) as f64 >= 0.34
}

/// 取 XML 里某个标签的文本（把换行折成空格）
fn tag_text(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{}>", tag);
    let close = format!("</{}>", tag);
    let i = xml.find(&open)? + open.len();
    let j = xml[i..].find(&close)? + i;
    Some(xml[i..j].split_whitespace().collect::<Vec<_>>().join(" "))
}

fn norm_tokens(s: &str) -> Vec<String> {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .map(|x| x.to_string())
        .collect()
}

fn score_title(a: &str, b: &str) -> f64 {
    let ta = norm_tokens(a);
    let tb = norm_tokens(b);
    if ta.is_empty() || tb.is_empty() {
        return 0.0;
    }
    let hit = ta.iter().filter(|w| tb.contains(w)).count();
    hit as f64 / ta.len().max(tb.len()) as f64
}

/// OpenAlex 条目该给哪个链接：有 doi 用 doi，没有就回落到落地页。
/// 与 server.js:464 `w.doi || w.primary_location?.landing_page_url || ''` 等价（desktop/README.md D8）。
/// 抽成纯函数是为了能单测 —— 原来它内联在 ref_search 里，没法离线验证。
fn openalex_link<'a>(doi: &'a str, landing: &'a str) -> &'a str {
    if !doi.is_empty() { doi } else { landing }
}

/// 参考文献条目的打分：标题相似度 + 有 PDF 直链加 0.35 + doi.org/arxiv.org 再加 0.1。
/// 与 server.js:515 等价（desktop/README.md D9）。
fn ref_score(want_title: &str, got_title: &str, has_pdf: bool, link: &str) -> f64 {
    let bonus = if link.contains("doi.org") || link.contains("arxiv.org") { 0.1 } else { 0.0 };
    score_title(want_title, got_title) + if has_pdf { 0.35 } else { 0.0 } + bonus
}

/* --------------------------------------------------------- 联网导入 PDF */

/// 一次性导入的大小上限
const MAX_IMPORT: usize = 128 * 1024 * 1024;

/// 内网地址不接：这个接口是「让本机去下载一个外部 URL」，
/// 不挡的话就成了可被网页利用的内网探测器（SSRF）。导入论文用的都是公网地址。
/// 与 server.js 的 `isPrivateHost()` 逐条一致。
/// [a,b,c,d] 是不是回环 / 私网 / 链路本地 / 保留地址。
/// 与 server.js 的 `isPrivateIPv4()` 逐条一致。
fn is_private_ipv4(quad: [u32; 4]) -> bool {
    if quad.iter().any(|n| *n > 255) {
        return true; // 不合法的字面量一律当内网（宁严勿松）
    }
    let (a, b) = (quad[0], quad[1]);
    matches!(a, 0 | 10 | 127)
        || (a == 169 && b == 254)          // 链路本地 + 云元数据 169.254.169.254
        || (a == 192 && b == 168)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 100 && (64..=127).contains(&b))
        || (a == 198 && (b == 18 || b == 19))   // 基准测试网段
        || a >= 224                              // 组播 / 保留
}

/// 点分四段 → [a,b,c,d]；段不合法返回 None
fn parse_ipv4_quad(s: &str) -> Option<[u32; 4]> {
    let parts: Vec<&str> = s.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut out = [0u32; 4];
    for (i, p) in parts.iter().enumerate() {
        if p.is_empty() || p.len() > 3 || !p.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        out[i] = p.parse().ok()?;
    }
    Some(out)
}

fn is_private_host(host: &str) -> bool {
    let mut h = host.to_ascii_lowercase();
    // IPv6 字面量可能带方括号（`URL.hostname` 就有；Node 那边同样处理）
    if h.starts_with('[') && h.ends_with(']') && h.len() >= 2 {
        h = h[1..h.len() - 1].to_string();
    }
    let h = h.trim_end_matches('.').to_string();
    if h.is_empty() {
        return true;
    }

    // 主机名形态
    if h == "localhost"
        || h.ends_with(".localhost")
        || h.ends_with(".local")
        || h.ends_with(".internal")
        || h.ends_with(".home.arpa")
        || h.ends_with(".lan")
        || h.ends_with(".intranet")
    {
        return true;
    }

    // IPv6：只在确实是 IPv6 字面量（含冒号）时按前缀判，
    // 避免 `fc…` / `fd…` 开头的主机名被误伤
    if h.contains(':') {
        if h == "::1" || h == "::" {
            return true;
        }
        // ::ffff:a9fe:a9fe（IPv4-mapped 的十六进制规范化形式）
        if let Some(rest) = h.strip_prefix("::ffff:") {
            if let Some((hi, lo)) = rest.split_once(':') {
                if let (Ok(a), Ok(b)) = (u32::from_str_radix(hi, 16), u32::from_str_radix(lo, 16)) {
                    let v = a * 65536 + b;
                    return is_private_ipv4([
                        (v >> 24) & 255,
                        (v >> 16) & 255,
                        (v >> 8) & 255,
                        v & 255,
                    ]);
                }
            }
            // ::ffff:169.254.169.254（点分四段写法的 mapped 地址）
            if rest.contains('.') {
                if let Some(q) = parse_ipv4_quad(rest) {
                    return is_private_ipv4(q);
                }
                return true; // 认不出来但确实是 mapped 形式 → 按内网处理
            }
        }
        if h.starts_with("fe80:") || h.starts_with("fec0:") {
            return true; // 链路本地 / 站点本地
        }
        // fc00::/7 唯一本地地址。写法必须是「f」+「c 或 d」+ 最多两位十六进制 +「:」——
        // `fc00::1` 的冒号在第 5 个字符，`fc::1` 在第 3 个，两种都要认出来。
        let b = h.as_bytes();
        if b.len() >= 3 && b[0] == b'f' && (b[1] == b'c' || b[1] == b'd') {
            let digits = b[2..].iter().take_while(|c| c.is_ascii_hexdigit()).count();
            if digits <= 2 && b.get(2 + digits) == Some(&b':') {
                return true;
            }
        }
        if h.starts_with("ff") {
            return true; // 组播
        }
        if h.starts_with("2001:db8:") || h.starts_with("2001:0db8:") {
            return true; // 文档用网段
        }
        if h.starts_with("64:ff9b:") || h.starts_with("2002:") {
            return true; // NAT64 / 6to4（可能映射到内网）
        }
        return false;
    }

    // IPv4
    match parse_ipv4_quad(&h) {
        Some(q) => is_private_ipv4(q),
        None => false,
    }
}

/// 解析一个「允许让本机去下载」的 URL：协议 + 凭证（+ 可选的内网检查）。
/// 审计 §P1 要求重定向的每一跳都重新做检查。
///
/// `check_private` 之所以要能关掉：第一跳的内网检查由调用方用原始错误码/文案做
/// （`import_pdf` 顶部的 `check_fetch_url`，回 400「内网地址不允许导入」）。
/// 用户自己指定、且已经过检查的地址不该被查第二遍；要挡的是重定向 ——
/// 所以第 2 跳起每一跳都必须做内网检查。
fn check_fetch_url(raw: &str, check_private: bool) -> Result<String, String> {
    let s = raw.trim();
    if !is_external_url(s) {
        return Err("只支持 http/https 链接".to_string());
    }
    let parsed = url::Url::parse(s).map_err(|_| "链接格式无效".to_string())?;
    if parsed.username().len() > 0 || parsed.password().is_some() {
        return Err("url 不允许携带用户名密码".to_string());
    }
    if check_private {
        let host = parsed.host_str().unwrap_or("");
        if is_private_host(&host) {
            return Err("内网地址不允许导入".to_string());
        }
    }
    Ok(s.to_string())
}

fn guess_pdf_name(final_url: &str, disposition: &str) -> String {
    let mut raw = String::new();
    let lower = disposition.to_ascii_lowercase();
    if let Some(i) = lower.find("filename*=") {
        let rest = &disposition[i + 10..];
        let rest = rest.split(';').next().unwrap_or(rest).trim().trim_matches('"');
        // filename*=UTF-8''%E8%AE%BA%E6%96%87.pdf
        let v = match rest.splitn(3, '\'').nth(2) {
            Some(v) => v,
            None => rest,
        };
        raw = percent_decode(v);
    } else if let Some(i) = lower.find("filename=") {
        let rest = &disposition[i + 9..];
        raw = rest.split(';').next().unwrap_or(rest).trim().trim_matches('"').to_string();
    }
    if raw.is_empty() {
        let path = final_url.split(['?', '#']).next().unwrap_or(final_url);
        raw = path.rsplit('/').next().unwrap_or("").to_string();
        raw = percent_decode(&raw);
    }
    let stem = raw.trim_end_matches(".pdf").trim_end_matches(".PDF");
    let stem = if stem.is_empty() { "imported" } else { stem };
    format!("{}.pdf", stem)
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(v) = u8::from_str_radix(hex, 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// GET /api/import-pdf?url=<http(s) 链接>[&name=...]
/// 把远处的 PDF 抓回来存进 papers/。只认真正的 PDF（校验文件头）。
pub fn import_pdf(rq: Request, raw_query: &str) {
    let target = query_get(raw_query, "url").unwrap_or_default().trim().to_string();
    if target.is_empty() {
        return send_json(rq, 400, &err_json("缺少 url"));
    }
    if target.chars().count() > 2000 {
        return send_json(rq, 400, &err_json("url 过长"));
    }
    if let Err(message) = check_fetch_url(&target, true) {
        return send_json(rq, 400, &err_json(&message));
    }
    let downloaded = match crate::integration_library::download::download_public_pdf(&target, MAX_IMPORT as u64, &|| Ok(())) {
        Ok(result) => result,
        Err(error) => {
            let (status, message) = match error.code {
                "IMPORT_URL_INVALID" => (400, "链接格式无效"),
                "IMPORT_ADDRESS_DENIED" => (400, "内网地址不允许导入"),
                "FILE_TOO_LARGE" => (413, "PDF 文件超过大小限制"),
                "INVALID_PDF" => (400, "这个链接不是 PDF，请检查 PDF 直链"),
                _ => (502, "下载 PDF 失败，请检查链接后重试"),
            };
            return send_json(rq, status, &json!({"error":{"code":error.code,"message":message}}));
        },
    };
    let final_url = downloaded.final_url.as_str();
    let disposition = &downloaded.disposition;
    let body = downloaded.bytes;

    let wanted = query_get(raw_query, "name")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| guess_pdf_name(final_url, disposition));
    let name = match sanitize_pdf_name(&wanted) {
        Some(n) => n,
        None => "imported.pdf".to_string(),
    };
    let folder_rel = normalize_rel(&query_get(raw_query, "folder").unwrap_or_default());
    if resolve_target_dir(&folder_rel).is_none() {
        return send_json(rq, 400, &err_json("目标文件夹不存在或不可写"));
    }
    match import_pdf_bytes(&folder_rel, &name, &body) {
        Ok(result) => {
            store::log_line(&format!("[import] {} ({}KB) <- {}", result["path"], body.len() / 1024, host_of(final_url)));
            send_json(rq, 200, &result);
        },
        Err((status, message)) => send_json(rq, status, &err_json(message)),
    }
}

fn host_of(url: &str) -> String {
    let rest = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    let hostport = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = hostport.rsplit_once('@').map(|(_, h)| h).unwrap_or(hostport);
    host.split(':').next().unwrap_or("").to_string()
}

/* --------------------------------------------------------- 联网搜索 */

/// 浏览器 UA。搜索引擎对非浏览器 UA 常直接返回空页或验证页。
const SEARCH_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const SEARCH_TTL_SECS: u64 = 300;
const SEARCH_CACHE_MAX: usize = 200;

type SearchCache = std::sync::Mutex<std::collections::HashMap<String, (std::time::Instant, Value)>>;

fn search_cache() -> &'static SearchCache {
    static C: std::sync::OnceLock<SearchCache> = std::sync::OnceLock::new();
    C.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn find_after(s: &str, from: usize, needle: &str) -> Option<usize> {
    if from >= s.len() {
        return None;
    }
    s[from..].find(needle).map(|i| i + from)
}

/// 取 `attr="值"`，返回（值，引号结束位置）
fn attr_value(s: &str, from: usize, attr: &str) -> Option<(String, usize)> {
    let pat = format!("{}=\"", attr);
    let i = find_after(s, from, &pat)? + pat.len();
    let j = s[i..].find('"')? + i;
    Some((s[i..j].to_string(), j))
}

/// 取 `<open ...>文本</close>` 的文本（已去标签）。`open` 是起始标记的字面前缀，如 `<h2`。
fn inner_text(s: &str, from: usize, open: &str, close: &str) -> Option<(String, usize)> {
    let o = find_after(s, from, open)?;
    let gt = find_after(s, o, ">")? + 1;
    let c = find_after(s, gt, close)?;
    Some((strip_tags(&s[gt..c]), c + close.len()))
}

/// 去掉标签 + 展开常见 HTML 实体 + 折叠空白
fn strip_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    let bytes: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        if c == '<' {
            // <script ...> 直到 </script> 整段丢掉
            let head: String = bytes[i..bytes.len().min(i + 8)].iter().collect();
            if head.to_lowercase().starts_with("<script") {
                let tail: String = bytes[i..].iter().collect();
                match tail.to_lowercase().find("</script>") {
                    Some(k) => { i += k + 9; continue; }
                    None => break,
                }
            }
            in_tag = true;
            i += 1;
            continue;
        }
        if c == '>' && in_tag {
            in_tag = false;
            out.push(' ');
            i += 1;
            continue;
        }
        if !in_tag {
            out.push(c);
        }
        i += 1;
    }
    let mut s = out
        .replace("&nbsp;", " ")
        .replace("&ensp;", " ")
        .replace("&emsp;", " ")
        .replace("&thinsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&hellip;", "…")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–");
    // &#123; 这类数字实体
    while let Some(p) = s.find("&#") {
        let tail = &s[p + 2..];
        let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() || !tail[digits.len()..].starts_with(';') {
            break;
        }
        let ch = digits.parse::<u32>().ok().and_then(char::from_u32).unwrap_or(' ');
        s.replace_range(p..p + 2 + digits.len() + 1, &ch.to_string());
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn push_result(out: &mut Vec<Value>, title: String, url: String, snippet: String) {
    if title.is_empty() || !(url.starts_with("http://") || url.starts_with("https://")) {
        return;
    }
    out.push(json!({ "title": title, "url": url, "snippet": snippet }));
}

/// Bing 的结果块最规整：直链 + 摘要
fn parse_bing(html: &str) -> Vec<Value> {
    let mut out = Vec::new();
    for block in html.split("<li class=\"b_algo\"").skip(1).take(40) {
        let Some(h) = block.find("<h2") else { continue };
        let Some((url, _)) = attr_value(block, h, "href") else { continue };
        let Some((title, _)) = inner_text(block, h, "<a", "</a>") else { continue };
        let snippet = inner_text(block, 0, "<p", "</p>").map(|(t, _)| t).unwrap_or_default();
        push_result(&mut out, title, url, snippet);
    }
    out
}

fn parse_sogou(html: &str) -> Vec<Value> {
    let mut out = Vec::new();
    for block in html.split("<div class=\"vrwrap\"").skip(1).take(40) {
        let Some(h) = block.find("<h3") else { continue };
        let Some((mut url, _)) = attr_value(block, h, "href") else { continue };
        if url.starts_with("/link") {
            url = format!("https://www.sogou.com{}", url);
        }
        let Some((title, _)) = inner_text(block, h, "<a", "</a>") else { continue };
        let snippet = inner_text(block, 0, "<div class=\"text-layout", "</div>")
            .or_else(|| inner_text(block, 0, "<p class=\"star-wiki\"", "</p>"))
            .map(|(t, _)| t)
            .unwrap_or_default();
        push_result(&mut out, title, url, snippet);
    }
    out
}

fn parse_baidu(html: &str) -> Vec<Value> {
    // 结果块以 class="result..." 开头，但属性顺序不固定，所以先收集每个块的起点
    let mut starts: Vec<usize> = Vec::new();
    let mut idx = 0usize;
    while let Some(i) = find_after(html, idx, "class=\"result") {
        if let Some(s) = html[..i].rfind('<') {
            starts.push(s);
        }
        idx = i + 1;
        if starts.len() >= 40 {
            break;
        }
    }
    let mut out = Vec::new();
    for w in 0..starts.len() {
        let end = if w + 1 < starts.len() { starts[w + 1] } else { html.len() };
        let block = &html[starts[w]..end];
        let Some(h) = block.find("<h3") else { continue };
        let Some((url, _)) = attr_value(block, h, "href") else { continue };
        let Some((title, _)) = inner_text(block, h, "<a", "</a>") else { continue };
        let snippet = inner_text(block, 0, "<span class=\"c-abstract", "</span>")
            .map(|(t, _)| t)
            .unwrap_or_default();
        push_result(&mut out, title, url, snippet);
    }
    out
}

fn fetch_search(agent: &ureq::Agent, url: &str) -> Option<String> {
    match agent
        .get(url)
        .set("User-Agent", SEARCH_UA)
        .set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
        .set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
        .call()
    {
        Ok(r) => r.into_string().ok(),
        Err(_) => None,
    }
}

/// 查询串里「有辨识度的词」：英文单词 + 所有中文二字组
fn push_tok(toks: &mut Vec<String>, t: String) {
    if !t.is_empty() && !toks.contains(&t) {
        toks.push(t);
    }
}

fn query_tokens(q: &str) -> Vec<String> {
    let lower = q.to_lowercase();
    let mut toks: Vec<String> = Vec::new();
    // 与 server.js 的 /[a-z][a-z0-9+#._-]*/g 必须等价：词元只能以字母开头。
    //
    // 原来这里是把串按「非 [A-Za-z0-9+#._-]」切开、再裁掉首尾的 . _ -，于是
    // 纯数字/数字开头的串（`2017`、`3`）也会被当成词元 —— 相关度门槛更松，
    // Node 判「不相关 → 丢掉 → 换下一个引擎」的结果，exe 上会被当成来源列出来（desktop/README.md D11）。
    for w in lower.split(|c: char| {
        !(c.is_ascii_alphanumeric() || c == '+' || c == '#' || c == '.' || c == '_' || c == '-')
    }) {
        let w = w.trim_matches(|c| c == '.' || c == '_' || c == '-');
        // 首字符必须是字母（ASCII a-z；lower 之后不会有大写）
        let starts_alpha = w.chars().next().map(|c| c.is_ascii_lowercase()).unwrap_or(false);
        if starts_alpha && w.len() >= 2 {
            push_tok(&mut toks, w.to_string());
        }
    }
    let chars: Vec<char> = lower.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if !(chars[i] >= '\u{4e00}' && chars[i] <= '\u{9fa5}') {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < chars.len() && chars[j] >= '\u{4e00}' && chars[j] <= '\u{9fa5}' {
            j += 1;
        }
        let run = &chars[i..j];
        for k in 0..run.len().saturating_sub(1) {
            push_tok(&mut toks, run[k..k + 2].iter().collect());
        }
        i = j;
    }
    toks
}

/// 结果与查询串是不是完全沾不上边。
///
/// 真实踩过的坑：把一整句中文问句丢给 Bing，它会退化成单字查询，返回一堆
/// 「这」字的字典释义。这种结果当成「来源」列给用户比没有还糟。
/// 判据是「过半数结果都沾边」—— 只要求 1 条的话，长问句里的二字组太多，
/// 几乎必然蒙中一个，兜底就形同虚设。
fn looks_relevant(query: &str, results: &[Value]) -> bool {
    let toks = query_tokens(query);
    if toks.is_empty() {
        return true;
    }
    let hit = results
        .iter()
        .filter(|r| {
            let hay = format!(
                "{} {}",
                r.get("title").and_then(|x| x.as_str()).unwrap_or(""),
                r.get("snippet").and_then(|x| x.as_str()).unwrap_or("")
            )
            .to_lowercase();
            toks.iter().any(|t| hay.contains(t.as_str()))
        })
        .count();
    let need = std::cmp::max(2, (results.len() + 1) / 2);
    hit >= need
}

/// GET /api/web-search?q=<查询>&n=6
/// 依次试 Bing(cn) → 搜狗 → 百度，谁先给出够用的结果就用谁。
/// 都是公开页面、不需要密钥；结果缓存 5 分钟。
pub fn web_search(rq: Request, raw_query: &str) {
    let raw = query_get(raw_query, "q").unwrap_or_default();
    let query: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let query: String = query.chars().take(200).collect();
    let n: usize = query_get(raw_query, "n")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(6)
        .clamp(1, 10);
    if query.is_empty() {
        return send_json(rq, 400, &err_json("缺少 q"));
    }

    let key = query.to_lowercase();
    {
        let cache = search_cache().lock().unwrap();
        if let Some((at, data)) = cache.get(&key) {
            if at.elapsed().as_secs() < SEARCH_TTL_SECS {
                return send_json(rq, 200, data);
            }
        }
    }

    let agent = http_agent();
    let engines: [(&str, String, fn(&str) -> Vec<Value>); 3] = [
        (
            "Bing",
            format!(
                "https://cn.bing.com/search?q={}&setlang=zh-CN",
                encode_uri_component(&query)
            ),
            parse_bing,
        ),
        (
            "搜狗",
            format!("https://www.sogou.com/web?query={}", encode_uri_component(&query)),
            parse_sogou,
        ),
        (
            "百度",
            format!("https://www.baidu.com/s?wd={}", encode_uri_component(&query)),
            parse_baidu,
        ),
    ];

    let mut dropped = 0usize;
    for (name, url, parse) in engines {
        let Some(html) = fetch_search(&agent, &url) else { continue };
        let results: Vec<Value> = parse(&html).into_iter().take(n).collect();
        if results.len() >= 2 && looks_relevant(&query, &results) {
            let data = json!({ "query": query, "provider": name, "results": results });
            if let Ok(mut cache) = search_cache().lock() {
                if cache.len() > SEARCH_CACHE_MAX {
                    cache.clear();
                }
                cache.insert(key, (std::time::Instant::now(), data.clone()));
            }
            return send_json(rq, 200, &data);
        }
        if results.len() >= 2 {
            dropped += 1;
        }
    }

    // 这里不能写「反正别的引擎失败了，就把这批不相关的先给出去」。
    // 之前留过这么一个兜底，结果 Bing 退化成单字查询时，一堆「这」字的字典释义
    // 照样被当成来源返回给模型和用户。宁可不给，也别给错的。
    let msg = if dropped > 0 {
        "搜到的结果和问题对不上，已丢弃（换个更具体的问法试试）"
    } else {
        "几个搜索引擎都没返回可用结果（可能被限流或断网）"
    };
    send_json(
        rq,
        200,
        &json!({ "query": query, "provider": "", "results": [], "error": msg }),
    );
}

/// GET /api/open-url?url=<http(s) 链接>
/// 用系统默认浏览器打开。页面里的外链统一走这里 —— WebView2 外壳不会自己处理
/// `<a target="_blank">`，直接点等于没反应。
pub fn open_url(rq: Request, raw_query: &str) {
    let url = query_get(raw_query, "url").unwrap_or_default();
    let url = url.trim().to_string();
    if url.is_empty() {
        return send_json(rq, 400, &err_json("缺少 url"));
    }
    if url.chars().count() > 2000 {
        return send_json(rq, 400, &err_json("url 过长"));
    }
    if !is_openable_url(&url) {
        return send_json(rq, 400, &err_json("只允许打开 http/https/mailto 链接"));
    }
    match open_in_browser(&url) {
        Ok(()) => {
            // 邮件地址属于个人信息：日志里只记协议
            let shown = if is_mailto_url(&url) { "mailto:…" } else { url.as_str() };
            store::log_line(&format!("[open] 已交给系统浏览器: {}", shown));
            send_json(rq, 200, &json!({ "ok": true, "url": url }))
        }
        Err(e) => {
            let shown = if is_mailto_url(&url) { "mailto:…" } else { url.as_str() };
            store::log_line(&format!("[open] 打开失败: {} ({})", shown, e));
            send_json(rq, 500, &err_json(&e))
        }
    }
}

fn openalex_abstract(work: &Value) -> String {
    let Some(index) = work.get("abstract_inverted_index").and_then(|v| v.as_object()) else {
        return String::new();
    };
    let mut words: Vec<(u64, &str)> = Vec::new();
    for (word, positions) in index {
        if let Some(positions) = positions.as_array() {
            for position in positions {
                if let Some(p) = position.as_u64().filter(|p| *p < 10000) {
                    words.push((p, word.as_str()));
                }
            }
        }
    }
    words.sort_by_key(|w| w.0);
    words.into_iter().take(800).map(|w| w.1).collect::<Vec<_>>().join(" ").chars().take(4000).collect()
}

/// GET /api/ref-search?q=<文献条目>
/// 依次查 arXiv（常有直链 PDF）→ OpenAlex（免费、有开放获取链接）→ Crossref（覆盖最广）。
/// 全是公开接口、不需要密钥；某个源失败就跳过，不会整体失败。
pub fn ref_search(rq: Request, raw_query: &str) {
    let raw = query_get(raw_query, "q").unwrap_or_default();
    let raw = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if raw.is_empty() {
        return send_json(rq, 400, &err_json("缺少 q"));
    }
    let raw: String = raw.chars().take(300).collect();
    // 标题认不出来（单字母 / 碎片）就别拿它去搜 —— 退回整条文献串。
    // 事故回顾：`V. Sindhwani, …` 猜成 `V`，arXiv 就按「标题含 V」返回了一堆无关论文。
    let guessed = guess_title(&raw);
    let confident = title_is_searchable(&guessed);
    let title = if confident { guessed } else { raw.clone() };
    let reading = query_get(raw_query, "scope").as_deref() == Some("reading");
    let agent = if reading { http_agent_with(2, 3) } else { http_agent() };
    let mut results: Vec<Value> = Vec::new();

    // 1) arXiv
    for q in [format!("ti:\"{}\"", title), format!("all:\"{}\"", title)].into_iter().take(if reading { 1 } else { 2 }) {
        let url = format!(
            "https://export.arxiv.org/api/query?search_query={}&max_results=3",
            encode_uri_component(&q)
        );
        if let Some(xml) = fetch_text(&agent, &url) {
            let before = results.len();
            for entry in xml.split("<entry>").skip(1) {
                let id = tag_text(entry, "id").unwrap_or_default();
                if !id.contains("arxiv.org/abs/") {
                    continue;
                }
                results.push(json!({
                    "source": "arXiv",
                    "title": tag_text(entry, "title").unwrap_or_default(),
                    "year": tag_text(entry, "published").map(|p| p.chars().take(4).collect::<String>()).unwrap_or_default(),
                    "venue": "arXiv",
                    "url": id,
                    "pdfUrl": id.replace("/abs/", "/pdf/"),
                    "snippet": tag_text(entry, "summary").unwrap_or_default().chars().take(4000).collect::<String>(),
                    "excerptKind": "abstract",
                }));
            }
            if results.len() > before {
                break;
            }
        }
    }

    // 2) OpenAlex
    let have_abstract = reading && results.iter().any(|r| {
        !r.get("snippet").and_then(|v| v.as_str()).unwrap_or("").is_empty()
            && result_matches_title(&title, confident, r.get("title").and_then(|v| v.as_str()).unwrap_or(""))
    });
    if !have_abstract {
    let url = format!(
        "https://api.openalex.org/works?search={}&per-page=4&select=title,publication_year,doi,open_access,primary_location,abstract_inverted_index",
        encode_uri_component(&title)
    );
    if let Some(txt) = fetch_text(&agent, &url) {
        if let Ok(v) = serde_json::from_str::<Value>(&txt) {
            if let Some(arr) = v.get("results").and_then(|x| x.as_array()) {
                for w in arr {
                    let oa = w
                        .pointer("/open_access/oa_url")
                        .and_then(|x| x.as_str())
                        .unwrap_or("");
                    let pdf = if oa.to_lowercase().contains(".pdf") { oa.to_string() } else { String::new() };
                    // 与 server.js:464 一致：doi 缺失时回落到 primary_location.landing_page_url。
                    // 不回落的话，没有 DOI 的条目在 exe 上点不开（Node 版还能落到落地页）——
                    // 这是用户可见差异（desktop/README.md D8）。
                    let doi = w.get("doi").and_then(|x| x.as_str()).unwrap_or("");
                    let landing = w
                        .pointer("/primary_location/landing_page_url")
                        .and_then(|x| x.as_str())
                        .unwrap_or("");
                    let link = openalex_link(doi, landing);
                    results.push(json!({
                        "source": "OpenAlex",
                        "title": w.get("title").and_then(|x| x.as_str()).unwrap_or(""),
                        "year": w.get("publication_year").and_then(|x| x.as_i64()).map(|y| y.to_string()).unwrap_or_default(),
                        "venue": w.pointer("/primary_location/source/display_name").and_then(|x| x.as_str()).unwrap_or(""),
                        "url": link,
                        "pdfUrl": pdf,
                        "snippet": openalex_abstract(w),
                        "excerptKind": "abstract",
                    }));
                }
            }
        }
    }

    }
    if !reading {
    // 3) Crossref（用整条文献串检索，覆盖最广）
    let url = format!(
        "https://api.crossref.org/works?query.bibliographic={}&rows=3&select=title,DOI,URL,issued,container-title",
        encode_uri_component(&raw.chars().take(220).collect::<String>())
    );
    if let Some(txt) = fetch_text(&agent, &url) {
        if let Ok(v) = serde_json::from_str::<Value>(&txt) {
            if let Some(arr) = v.pointer("/message/items").and_then(|x| x.as_array()) {
                for w in arr {
                    let doi = w.get("DOI").and_then(|x| x.as_str()).unwrap_or("");
                    let link = w
                        .get("URL")
                        .and_then(|x| x.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| if doi.is_empty() { String::new() } else { format!("https://doi.org/{}", doi) });
                    results.push(json!({
                        "source": "Crossref",
                        "title": w.get("title").and_then(|x| x.as_array()).and_then(|a| a.first()).and_then(|x| x.as_str()).unwrap_or(""),
                        "year": w.pointer("/issued/date-parts/0/0").and_then(|x| x.as_i64()).map(|y| y.to_string()).unwrap_or_default(),
                        "venue": w.get("container-title").and_then(|x| x.as_array()).and_then(|a| a.first()).and_then(|x| x.as_str()).unwrap_or(""),
                        "url": link,
                        "pdfUrl": "",
                    }));
                }
            }
        }
    }

    // 4) Semantic Scholar：能通就补一条（公开接口经常 429，失败无所谓）。
    //    与 server.js:490 对齐 —— 少这一个源时，同一条文献在 exe 上可能少几条、排序也不同
    //    （desktop/README.md D9，用户可见）。
    let url = format!(
        "https://api.semanticscholar.org/graph/v1/paper/search?query={}&limit=3&fields=title,year,venue,url,openAccessPdf",
        encode_uri_component(&title)
    );
    if let Some(txt) = fetch_text(&agent, &url) {
        if let Ok(v) = serde_json::from_str::<Value>(&txt) {
            if let Some(arr) = v.get("data").and_then(|x| x.as_array()) {
                for p in arr {
                    results.push(json!({
                        "source": "Semantic Scholar",
                        "title": p.get("title").and_then(|x| x.as_str()).unwrap_or(""),
                        "year": p.get("year").and_then(|x| x.as_i64()).map(|y| y.to_string()).unwrap_or_default(),
                        "venue": p.get("venue").and_then(|x| x.as_str()).unwrap_or(""),
                        "url": p.get("url").and_then(|x| x.as_str()).unwrap_or(""),
                        "pdfUrl": p.pointer("/openAccessPdf/url").and_then(|x| x.as_str()).unwrap_or(""),
                    }));
                }
            }
        }
    }

    }
    // 去重 → 丢掉和标题无关的 → 按「标题相似度 + 有没有 PDF 直链」排序
    results.sort_by_key(|r| r.get("snippet").and_then(|v| v.as_str()).unwrap_or("").is_empty());
    let mut seen: Vec<String> = Vec::new();
    let mut scored: Vec<(f64, Value)> = Vec::new();
    let mut dropped = 0usize;
    for mut r in results {
        let key: String = r
            .get("title")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_lowercase()
            .chars()
            .filter(|c| c.is_alphanumeric())
            .take(60)
            .collect();
        if key.is_empty() || seen.contains(&key) {
            continue;
        }
        seen.push(key);
        let t = r.get("title").and_then(|x| x.as_str()).unwrap_or("");
        // 相关性判据：和标题无关的直接丢掉，不再列给用户（JSON 里回报 dropped，
        // 前端据此解释「为什么一条都没有」）。与 server.js 的 resultMatchesTitle 同口径。
        if !result_matches_title(&title, confident, t) {
            dropped += 1;
            continue;
        }
        let has_pdf = r.get("pdfUrl").and_then(|x| x.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
        // 与 server.js:515 一致：doi.org / arxiv.org 链接再 +0.1。
        // 少这一项会让「有稳定 DOI 的正式版本」排不过随手抓到的条目（D9）。
        let link = r.get("url").and_then(|x| x.as_str()).unwrap_or("");
        let s = ref_score(&title, t, has_pdf, link);
        if let Some(obj) = r.as_object_mut() {
            obj.remove("score");
        }
        scored.push((s, r));
    }
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let list: Vec<Value> = scored.into_iter().take(6).map(|(_, v)| v).collect();

    let search_url = format!(
        "https://www.bing.com/search?q={}",
        encode_uri_component(&format!("{} pdf", title))
    );
    let scholar_url = format!(
        "https://scholar.google.com/scholar?q={}",
        encode_uri_component(&title)
    );

    send_json(
        rq,
        200,
        &json!({
            "query": raw,
            "title": title,
            // false = 没认出标题，这次是拿整条文献串搜的（前端据此提示用户）
            "titleGuessed": confident,
            // 被相关性判据丢掉的条数（前端据此解释「为什么一条都没有」）
            "dropped": dropped,
            "results": list,
            "searchUrl": search_url,
            "scholarUrl": scholar_url,
        }),
    );
}

/* ------------------------------------------------- 契约一致性测试 */

/// 这一组测试锁死「与 server.js 逐条等价」的那几处用户可见差异（desktop/README.md D5/D8/D9/D11）。
/// 它们都是纯函数，所以不需要联网就能验证 —— 这正是把它们从大函数里抽出来的原因。
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefs_merge_sets_removes_and_rejects_bad_input() {
        let cur = json!({"prefs":{"reader.ui":"{}","reader.locale":"en","bad key":"x"}});
        let next = merge_prefs(&cur, &json!({"prefs":{"reader.locale":null,"reader.startupPage":"library"}})).unwrap();
        assert_eq!(next["prefs"]["reader.ui"], "{}");
        assert_eq!(next["prefs"]["reader.startupPage"], "library");
        assert!(next["prefs"].get("reader.locale").is_none());
        assert!(next["prefs"].get("bad key").is_none(), "stored invalid keys are dropped");
        assert!(merge_prefs(&cur, &json!({"prefs":{"a b":"x"}})).is_err());
        assert!(merge_prefs(&cur, &json!({"prefs":{"k":1}})).is_err());
        assert!(merge_prefs(&cur, &json!({"other":{}})).is_err());
        assert!(merge_prefs(&cur, &json!({"prefs":{"k":"x".repeat(PREFS_MAX_VALUE + 1)}})).is_err());
        let safe = script_safe_json(&json!({"k":"</script><b>&\u{2028}"}));
        assert!(!safe.contains('<') && !safe.contains('>') && !safe.contains('&') && !safe.contains('\u{2028}'));
        assert_eq!(serde_json::from_str::<Value>(&safe).unwrap()["k"], "</script><b>&\u{2028}");
    }

    #[test]
    fn memory_patches_preserve_chat_and_support_edit_remove_and_clear() {
        let now = 1795200000000;
        let mut saved = json!({"entries":[{"id":"question","text":"unchanged"}],"history":[],"contentRev":3})
            .as_object().unwrap().clone();
        let apply = |saved: &mut Map<String, Value>, patch: Value| {
            SessionMemoryPatch::parse(&patch).unwrap().apply(saved, now).unwrap();
        };
        apply(&mut saved, json!({"memoryOp":{"action":"add","memory":{"id":"mem-one","content":"First"}}}));
        apply(&mut saved, json!({"memoryOp":{"action":"add","memory":{"id":"mem-two","content":"Second"}}}));
        apply(&mut saved, json!({"memoryOp":{"action":"edit","memory":{"id":"mem-one","content":"Edited","category":"reference"}}}));
        assert_eq!(saved["entries"][0]["text"], "unchanged");
        assert_eq!(saved["memories"].as_array().unwrap().len(), 2);
        let edited = saved["memories"].as_array().unwrap().iter().find(|row| row["id"] == "mem-one").unwrap();
        assert_eq!(edited["content"], "Edited");
        assert_eq!(edited["category"], "reference");
        assert_eq!(edited["createdAt"], now);
        apply(&mut saved, json!({"memoryOp":{"action":"remove","memory":{"id":"mem-one"}}}));
        assert_eq!(saved["memories"].as_array().unwrap().len(), 1);
        apply(&mut saved, json!({"memoryOp":{"action":"remove","memory":{"id":"mem-two"}}}));
        assert!(!saved.contains_key("memories"));
        apply(&mut saved, json!({"memoryOp":{"action":"add","memory":{"id":"mem-three","content":"Third"}}}));
        apply(&mut saved, json!({"memoryOp":{"action":"clear"}}));
        assert!(!saved.contains_key("memories"));
        assert_eq!(saved["contentRev"], 10);
    }

    #[test]
    fn memory_replacement_is_validated_and_creates_only_with_content() {
        let now = 1795200000000;
        for patch in [
            json!({"memoryOp":{"action":"unknown"}}),
            json!({"memoryOp":{"action":"add","memory":{"id":"bad","content":"  "}}}),
            json!({"memoryOp":{"action":"remove","memory":{"id":"../bad"}}}),
            json!({"memories":null}),
            json!({"memories":[null]}),
        ] { assert!(SessionMemoryPatch::parse(&patch).is_err(), "{patch}"); }
        let empty = SessionMemoryPatch::parse(&json!({"memories":[]})).unwrap();
        assert!(!empty.can_create());
        let replacement = SessionMemoryPatch::parse(&json!({"memories":[{"id":"mem-one","content":" new "}]})).unwrap();
        assert!(replacement.can_create());
        let mut saved = json!({"entries":[],"memories":[{"id":"old","content":"Old"}]}).as_object().unwrap().clone();
        replacement.apply(&mut saved, now).unwrap();
        assert_eq!(saved["memories"].as_array().unwrap().len(), 1);
        assert_eq!(saved["memories"][0]["content"], "new");
        empty.apply(&mut saved, now).unwrap();
        assert!(!saved.contains_key("memories"));
        let edit = SessionMemoryPatch::parse(&json!({"memoryOp":{"action":"edit","memory":{"id":"missing","content":"Value"}}})).unwrap();
        assert!(!edit.can_create());
        assert!(edit.apply(&mut saved, now).is_err());
    }

    #[test]
    fn chat_replacement_keeps_saved_memories_but_cannot_restore_removed_items() {
        let old = json!({"entries":[{"id":"question","text":"Old question"}],
            "memories":[{"id":"mem-one","content":"Remember this","createdAt":1795200000000u64,"updatedAt":1795200000000u64}]});
        let cleared_chat = prepare_session_record(&json!({"entries":[],"history":[]}), Some(&old));
        assert_eq!(cleared_chat["memories"], old["memories"]);
        assert_eq!(cleared_chat["entries"], json!([]));
        let mut without_memory = cleared_chat.as_object().unwrap().clone();
        SessionMemoryPatch::parse(&json!({"memoryOp":{"action":"remove","memory":{"id":"mem-one"}}})).unwrap()
            .apply(&mut without_memory, 1795200000001).unwrap();
        let saved = prepare_session_record(&json!({"entries":[{"id":"new","text":"New question"}]}), Some(&Value::Object(without_memory)));
        assert!(saved.get("memories").is_none());
    }

    #[test]
    fn session_regeneration_merge_matches_shared_fixtures() {
        let cases: Value = serde_json::from_str(include_str!("../../test/fixtures/session-regeneration.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let mut saved = json!({});
            for write in case["writes"].as_array().unwrap() {
                saved = merge_session_payload(Some(&saved), write);
            }
            assert_eq!(saved["entries"], case["expectedEntries"], "{}", case["name"]);
            if let Some(history) = case.get("expectedHistory") {
                assert_eq!(&saved["history"], history, "{} history", case["name"]);
            }
        }
    }

    #[test]
    fn openalex_abstract_keeps_word_order_and_repetition() {
        let work = json!({"abstract_inverted_index": {"fast": [2], "a": [0, 3], "transform": [1], "invalid": [-1, 10000]}});
        assert_eq!(openalex_abstract(&work), "a transform fast a");
        assert_eq!(openalex_abstract(&json!({"abstract_inverted_index": null})), "");
    }

    /// D11：词元只能以字母开头 —— 纯数字 / 数字开头的串不算词元。
    /// server.js: `s.match(/[a-z][a-z0-9+#._-]*/g)`，`if (w.length >= 2)`。
    #[test]
    fn query_tokens_require_leading_letter() {
        let t = query_tokens("attention 2017 3 x is all you need");
        assert!(t.contains(&"attention".to_string()), "{:?}", t);
        assert!(t.contains(&"is".to_string()), "{:?}", t);
        assert!(t.contains(&"all".to_string()), "{:?}", t);
        // 数字开头的一律不要 —— 这是 D11 的核心
        assert!(!t.contains(&"2017".to_string()), "2017 不该是词元: {:?}", t);
        assert!(!t.contains(&"3".to_string()), "3 不该是词元: {:?}", t);
        // 单字母也不算
        assert!(!t.contains(&"x".to_string()), "单字母不该是词元: {:?}", t);
    }

    /// SSRF 主机分类：公开地址放行，回环 / 私网 / 链路本地 / 云元数据 / 各种等价写法全挡。
    /// 与 server.js 的 `isPrivateHost()` 必须给出完全相同的结论。
    #[test]
    fn private_host_classification() {
        for bad in [
            "127.0.0.1", "127.0.0.1.", "10.0.0.5", "192.168.1.1", "172.16.0.1", "172.31.255.255",
            "169.254.169.254",          // 云元数据
            "100.64.0.1",               // CGNAT
            "0.0.0.0", "198.18.0.1", "224.0.0.1", "255.255.255.255",
            "999.1.1.1",                // 不合法字面量 → 宁严勿松
            "localhost", "localhost.", "LOCALHOST.", "foo.localhost", "x.local", "y.internal",
            "x.home.arpa", "z.lan", "w.intranet",
            "::1", "::", "[::1]", "[::]", "fe80::1", "fec0::1", "fc00::1", "fd12:3456::1",
            "::ffff:127.0.0.1", "::ffff:169.254.169.254",
            "::ffff:7f00:1", "::ffff:a9fe:a9fe",   // IPv4-mapped 被规范化成十六进制后的形态
            "[::ffff:a9fe:a9fe]", "[::ffff:7f00:1]",
            "ff02::1", "2001:db8::1", "64:ff9b::1", "2002::1",
        ] {
            assert!(is_private_host(bad), "{} 应该被判为内网/保留", bad);
        }
        for good in [
            "example.com", "api.deepseek.com", "arxiv.org", "export.arxiv.org",
            "8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1", "172.15.0.1", "198.20.0.1",
            "223.5.5.5", "100.63.0.1", "100.128.0.1",
            "fcmontreal.example", "fdic.example",   // 不能因为前缀像 fc/fd 就被误伤
        ] {
            assert!(!is_private_host(good), "{} 是公网地址，不该被挡", good);
        }
    }

    /// D11 补充：`gpt-4o` / `c++` / `a_b.c` 这类带符号的照旧可用（首字符是字母）。
    #[test]
    fn query_tokens_keep_symbolic_terms() {        let t = query_tokens("gpt-4o c++ a_b.c");
        assert!(t.contains(&"gpt-4o".to_string()), "{:?}", t);
        assert!(t.contains(&"c++".to_string()), "{:?}", t);
        assert!(t.contains(&"a_b.c".to_string()), "{:?}", t);
    }

    /// D11 补充：中文二字组照旧（与 Node 的 CJK 分支一致），且不受「首字符是字母」影响。
    #[test]
    fn query_tokens_keep_cjk_bigrams() {
        let t = query_tokens("注意力机制");
        assert!(t.contains(&"注意".to_string()), "{:?}", t);
        assert!(t.contains(&"意力".to_string()), "{:?}", t);
    }

    /// D8：有 doi 用 doi；没有就回落到落地页（不能返回空串）。
    #[test]
    fn openalex_link_falls_back_to_landing_page() {
        assert_eq!(openalex_link("https://doi.org/10.1/x", "https://ex.com/land"), "https://doi.org/10.1/x");
        assert_eq!(openalex_link("", "https://ex.com/land"), "https://ex.com/land");
        assert_eq!(openalex_link("", ""), "");
    }

    /// D9：doi.org / arxiv.org 的链接额外 +0.1；有 PDF 直链 +0.35。
    #[test]
    fn ref_score_matches_node_weights() {
        // 标题完全相同 → 相似度 1.0
        let base = ref_score("attention is all you need", "attention is all you need", false, "https://ex.com/a");
        assert!((base - 1.0).abs() < 1e-9, "base={}", base);

        let with_pdf = ref_score("attention is all you need", "attention is all you need", true, "https://ex.com/a");
        assert!((with_pdf - 1.35).abs() < 1e-9, "with_pdf={}", with_pdf);

        let doi = ref_score("attention is all you need", "attention is all you need", true, "https://doi.org/10.1/x");
        assert!((doi - 1.45).abs() < 1e-9, "doi={}", doi);

        let arxiv = ref_score("attention is all you need", "attention is all you need", false, "https://arxiv.org/abs/1706.03762");
        assert!((arxiv - 1.1).abs() < 1e-9, "arxiv={}", arxiv);
    }

    /// D9：加分必须真的影响排序 —— 同相似度下带 DOI 的排前面。
    #[test]
    fn ref_score_boost_actually_reorders() {
        let t = "attention is all you need";
        let plain = ref_score(t, t, false, "https://random.example/x");
        let doi = ref_score(t, t, false, "https://doi.org/10.1/x");
        assert!(doi > plain, "doi={} 应大于 plain={}", doi, plain);
    }


    /// 用户报的那条：作者缩写点不能被当成句子边界
    #[test]
    fn guess_title_does_not_treat_initial_as_title() {
        let r = "V. Sindhwani, T. Sainath, and S. Kumar. Structured transforms for small-footprint deep learning. In Advances in Neural Information Processing Systems, pages 3088–3096, 2015.";
        assert_eq!(guess_title(r), "Structured transforms for small-footprint deep learning");
        assert_ne!(guess_title(r), "V");
        assert!(title_is_searchable(&guess_title(r)), "猜出来的标题必须可检索");
    }

    #[test]
    fn guess_title_table() {
        let cases: [(&str, &str); 12] = [
            (
                "[1] V. Sindhwani, T. Sainath, and S. Kumar. Structured transforms for small-footprint deep learning. In Advances in Neural Information Processing Systems, pages 3088-3096, 2015.",
                "Structured transforms for small-footprint deep learning",
            ),
            (
                "Ashish Vaswani, Noam Shazeer, Niki Parmar. Attention is all you need. NeurIPS 2017.",
                "Attention is all you need",
            ),
            (
                "K. He, X. Zhang, S. Ren, and J. Sun. Deep residual learning for image recognition. CVPR 2016.",
                "Deep residual learning for image recognition",
            ),
            (
                "Jacob Devlin, Ming-Wei Chang, Kenton Lee, and Kristina Toutanova. BERT: Pre-training of deep bidirectional transformers for language understanding. NAACL 2019.",
                "BERT: Pre-training of deep bidirectional transformers for language understanding",
            ),
            (
                "Vaswani, A., Shazeer, N., Parmar, N., et al. Attention is all you need. In NIPS, 2017.",
                "Attention is all you need",
            ),
            (
                "Hochreiter, S. and Schmidhuber, J. Long short-term memory. Neural computation, 9(8):1735-1780, 1997.",
                "Long short-term memory",
            ),
            (
                "J. Smith. A survey of neural machine translation. ACM Computing Surveys, 2020.",
                "A survey of neural machine translation",
            ),
            (
                "Structured transforms for small-footprint deep learning. NeurIPS 2015.",
                "Structured transforms for small-footprint deep learning",
            ),
            (
                "Y. LeCun, Y. Bengio, and G. Hinton. Deep learning. Nature, 521(7553):436-444, 2015.",
                "Deep learning",
            ),
            (
                "张三, 李四. 基于深度学习的图像识别综述. 计算机学报, 2020, 43(5): 1-20.",
                "基于深度学习的图像识别综述",
            ),
            (
                "王五、赵六. 注意力机制研究进展. 软件学报, 2021.",
                "注意力机制研究进展",
            ),
            (
                "Sindhwani, V., Sainath, T., Kumar, S. Structured transforms for small-footprint deep learning. NIPS 2015.",
                "Structured transforms for small-footprint deep learning",
            ),
        ];
        for (r, want) in cases {
            assert_eq!(guess_title(r), want, "输入：{}", r);
        }
    }

    /// 单字母 / 碎片不能算「可检索的标题」（否则又要拿它去搜）
    #[test]
    fn title_is_searchable_rejects_fragments() {
        assert!(!title_is_searchable("V"));
        assert!(!title_is_searchable("V."));
        assert!(!title_is_searchable(""));
        assert!(!title_is_searchable("2020"));
        assert!(title_is_searchable("Deep learning"));
        assert!(title_is_searchable("AlphaFold"));
        assert!(title_is_searchable("注意力机制"));
    }

    /// 相关性判据：V-rings 那类垃圾必须丢掉，真匹配必须留着
    #[test]
    fn result_matches_title_filters_unrelated() {
        let q = "Structured transforms for small-footprint deep learning";
        assert!(!result_matches_title(q, true, "$V$-rings versus $\\Sigma$-$V$ Rings"));
        assert!(!result_matches_title(q, true, "On a conjecture of V. V. Shchigolev"));
        assert!(!result_matches_title(q, true, "Deep learning"));
        assert!(result_matches_title(q, true, "Structured Transforms for Small-Footprint Deep Learning"));
        assert!(result_matches_title(
            "Attention is all you need",
            true,
            "Attention Is All You Need: A Survey of Transformer Architectures"
        ));

        // 标题认不出来时退回整条文献串：真匹配要留，垃圾要丢
        let raw = "V. Sindhwani, T. Sainath, and S. Kumar. Structured transforms for small-footprint deep learning. In Advances in Neural Information Processing Systems, pages 3088-3096, 2015.";
        assert!(result_matches_title(raw, false, "Structured Transforms for Small-Footprint Deep Learning"));
        assert!(!result_matches_title(raw, false, "$V$-rings versus $\\Sigma$-$V$ Rings"));
    }

    #[test]
    fn split_ref_segments_keeps_initials() {
        let segs = split_ref_segments("V. Sindhwani, T. Sainath, and S. Kumar. Structured transforms. In NIPS, 2015.");
        assert_eq!(segs[0], "V. Sindhwani, T", "{:?}", segs);
        assert_eq!(segs[2], "Structured transforms", "{:?}", segs);
        assert_eq!(guess_title("V. Sindhwani, T. Sainath, and S. Kumar. Structured transforms. In NIPS, 2015."), "Structured transforms");
        let cn = split_ref_segments("张三, 李四. 深度学习综述. 计算机学报, 2020.");
        assert_eq!(cn.len(), 3, "{:?}", cn);
        assert_eq!(cn[0], "张三, 李四", "{:?}", cn);
    }
}
