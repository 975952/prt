//! Pure stable-identity rules. Not a scanner, persistence layer or authorization
//! boundary. A trusted scanner owns path canonicalization, file/link checks and
//! leases. The future coordinator must persist successful results using a
//! cross-process compare-and-swap. Production routes do not use this module.

use serde_json::{json, Value};
use std::collections::HashSet;

const MAX: u64 = 9_007_199_254_740_991;
const LIMIT: usize = 20_000;
type Result<T> = std::result::Result<T, &'static str>;

fn keys(value: &Value, allowed: &[&str]) -> Result<()> {
    let map = value.as_object().ok_or("INVALID_ARGUMENT")?;
    if map.keys().any(|key| !allowed.contains(&key.as_str())) { return Err("INVALID_ARGUMENT"); }
    Ok(())
}
fn integer(value: &Value) -> Option<u64> {
    let n = value.as_f64()?;
    if n.is_finite() && n >= 0.0 && n <= MAX as f64 && n.fract() == 0.0 { Some(n as u64) } else { None }
}
fn string(value: &Value, max: usize) -> Result<&str> {
    let s = value.as_str().ok_or("INVALID_ARGUMENT")?;
    if s.is_empty() || s.len() > max || s.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}') { return Err("INVALID_ARGUMENT"); }
    Ok(s)
}
fn identifier(value: &Value, prefix: &str, digits: usize) -> Result<()> {
    let s = value.as_str().ok_or("INVALID_ARGUMENT")?;
    let hex = s.strip_prefix(prefix).ok_or("INVALID_ARGUMENT")?;
    if hex.len() != digits || !hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) { return Err("INVALID_ARGUMENT"); }
    Ok(())
}
fn legacy(value: &Value) -> Result<()> {
    if string(value, 256)?.contains(['\\', '/', ':']) { return Err("INVALID_ARGUMENT"); }
    Ok(())
}
fn location(value: &Value) -> Result<()> {
    let s = string(value, 4096)?;
    if s.contains(['\\', ':']) || s.starts_with('/') || s.ends_with('/')
        || s.split('/').any(|p| p.is_empty() || p == "." || p == "..") { return Err("INVALID_ARGUMENT"); }
    Ok(())
}
fn revision(value: &Value) -> Result<u64> {
    let s = value.as_str().and_then(|s| s.strip_prefix("rev_")).ok_or("INVALID_ARGUMENT")?;
    if s.starts_with('0') || s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) { return Err("INVALID_ARGUMENT"); }
    let n = s.parse::<u64>().map_err(|_| "INVALID_ARGUMENT")?;
    if n < 1 || n > MAX { return Err("INVALID_ARGUMENT"); }
    Ok(n)
}
fn next(value: u64) -> Result<u64> { if value >= MAX { Err("REVISION_EXHAUSTED") } else { Ok(value + 1) } }
fn alias_list(value: &Value) -> Result<()> {
    let list = value.as_array().ok_or("INVALID_ARGUMENT")?;
    if list.is_empty() || list.len() > LIMIT { return Err("INVALID_ARGUMENT"); }
    let mut seen = HashSet::new();
    for item in list { legacy(item)?; if !seen.insert(item.as_str().unwrap()) { return Err("INVALID_ARGUMENT"); } }
    Ok(())
}
fn validate(snapshot: &Value) -> Result<()> {
    keys(snapshot, &["schemaVersion", "libraryId", "revision", "papers"])?;
    if integer(&snapshot["schemaVersion"]) != Some(1) || integer(&snapshot["revision"]).is_none() { return Err("INVALID_ARGUMENT"); }
    identifier(&snapshot["libraryId"], "lib_", 32)?;
    let papers = snapshot["papers"].as_array().ok_or("INVALID_ARGUMENT")?;
    if papers.len() > LIMIT { return Err("INVALID_ARGUMENT"); }
    let mut ids = HashSet::new(); let mut paths = HashSet::new();
    for paper in papers {
        keys(paper, &["paperId", "path", "pathKey", "legacyDocIds", "contentHash", "documentRevision", "locationRevision", "status"])?;
        identifier(&paper["paperId"], "paper_", 32)?; identifier(&paper["contentHash"], "sha256:", 64)?;
        location(&paper["path"])?; location(&paper["pathKey"])?; alias_list(&paper["legacyDocIds"])?; revision(&paper["documentRevision"])?;
        if integer(&paper["locationRevision"]).map_or(true, |n| n < 1)
            || !matches!(paper["status"].as_str(), Some("active" | "missing" | "needs_reconciliation"))
            || !ids.insert(paper["paperId"].as_str().unwrap()) || !paths.insert(paper["pathKey"].as_str().unwrap()) { return Err("INVALID_ARGUMENT"); }
    }
    Ok(())
}
fn expected(snapshot: &Value, command: &Value) -> Result<()> {
    let expected = integer(&command["expectedRegistryRevision"]).ok_or("INVALID_ARGUMENT")?;
    if integer(&snapshot["revision"]) != Some(expected) { return Err("REVISION_CONFLICT"); }
    Ok(())
}
fn aliases<'a>(papers: &'a [Value], id: &Value) -> Vec<&'a Value> {
    papers.iter().filter(|paper| paper["legacyDocIds"].as_array().unwrap().contains(id)).collect()
}
fn active(paper: Option<&Value>) -> Result<&Value> {
    let paper = paper.ok_or("PAPER_NOT_FOUND")?;
    if paper["status"] != "active" { return Err("NEEDS_RECONCILIATION"); }
    Ok(paper)
}
fn result_paper(papers: &[Value], paper: &Value) -> Value {
    let ambiguous = paper["legacyDocIds"].as_array().unwrap().iter().any(|id| aliases(papers, id).len() != 1);
    json!({"paper":paper,"legacyAmbiguous":ambiguous})
}

fn execute(snapshot: &Value, command: &Value) -> Result<Value> {
    let kind = command.as_object().and_then(|_| command["type"].as_str()).ok_or("INVALID_ARGUMENT")?;
    if kind == "init" {
        keys(command, &["type", "libraryId"])?; identifier(&command["libraryId"], "lib_", 32)?;
        if !snapshot.is_null() { return Err("ALREADY_INITIALIZED"); }
        return Ok(json!({"ok":true,"registry":{"schemaVersion":1,"libraryId":command["libraryId"],"revision":0,"papers":[]},"result":{"changed":true}}));
    }
    validate(snapshot)?;
    let mut registry = snapshot.clone();
    let mut papers = registry["papers"].as_array().unwrap().clone();
    let result = match kind {
        "reconcile" => {
            keys(command, &["type", "expectedRegistryRevision", "complete", "entries"])?; expected(snapshot, command)?;
            if command["complete"] != true { return Err("PARTIAL_SCAN"); }
            let entries = command["entries"].as_array().ok_or("INVALID_ARGUMENT")?;
            if entries.len() > LIMIT { return Err("INVALID_ARGUMENT"); }
            let mut seen = HashSet::new();
            let mut ids: HashSet<String> = papers.iter().map(|p| p["paperId"].as_str().unwrap().to_string()).collect();
            let mut added = Vec::<String>::new(); let mut changed = Vec::<String>::new(); let mut missing = Vec::<String>::new();
            for entry in entries {
                keys(entry, &["path", "pathKey", "legacyDocId", "contentHash", "newPaperId"])?;
                location(&entry["path"])?; location(&entry["pathKey"])?; legacy(&entry["legacyDocId"])?; identifier(&entry["contentHash"], "sha256:", 64)?;
                if !seen.insert(entry["pathKey"].as_str().unwrap().to_string()) { return Err("DUPLICATE_PATH"); }
                if let Some(paper) = papers.iter_mut().find(|p| p["pathKey"] == entry["pathKey"]) {
                    if entry.get("newPaperId").is_some_and(|id| *id != paper["paperId"]) { return Err("IDENTITY_CONFLICT"); }
                    let before = paper.clone();
                    if paper["path"] != entry["path"] {
                        paper["path"] = entry["path"].clone(); paper["locationRevision"] = json!(next(integer(&paper["locationRevision"]).unwrap())?);
                    }
                    let legacy_ids = paper["legacyDocIds"].as_array_mut().unwrap();
                    if !legacy_ids.contains(&entry["legacyDocId"]) { legacy_ids.push(entry["legacyDocId"].clone()); }
                    if paper["contentHash"] != entry["contentHash"] {
                        paper["contentHash"] = entry["contentHash"].clone();
                        paper["documentRevision"] = json!(format!("rev_{}", next(revision(&paper["documentRevision"])?)?));
                    }
                    if paper["status"] == "missing" {
                        paper["status"] = json!("needs_reconciliation"); paper["locationRevision"] = json!(next(integer(&paper["locationRevision"]).unwrap())?);
                    }
                    if before != *paper { changed.push(paper["paperId"].as_str().unwrap().to_string()); }
                } else {
                    identifier(&entry["newPaperId"], "paper_", 32)?;
                    let id = entry["newPaperId"].as_str().unwrap().to_string();
                    if !ids.insert(id.clone()) { return Err("IDENTITY_CONFLICT"); }
                    papers.push(json!({"paperId":id,"path":entry["path"],"pathKey":entry["pathKey"],"legacyDocIds":[entry["legacyDocId"]],
                        "contentHash":entry["contentHash"],"documentRevision":"rev_1","locationRevision":1,"status":"active"}));
                    added.push(id);
                }
            }
            if papers.len() > LIMIT { return Err("CAPACITY_EXCEEDED"); }
            for paper in &mut papers {
                if !seen.contains(paper["pathKey"].as_str().unwrap()) && paper["status"] != "missing" {
                    paper["status"] = json!("missing"); paper["locationRevision"] = json!(next(integer(&paper["locationRevision"]).unwrap())?);
                    missing.push(paper["paperId"].as_str().unwrap().to_string());
                }
            }
            let has_changes = !added.is_empty() || !changed.is_empty() || !missing.is_empty();
            if has_changes { registry["revision"] = json!(next(integer(&registry["revision"]).unwrap())?); }
            papers.sort_by(|a,b| a["paperId"].as_str().cmp(&b["paperId"].as_str()));
            added.sort(); changed.sort(); missing.sort();
            json!({"changed":has_changes,"addedPapers":added,"changedPapers":changed,"missingPapers":missing})
        }
        "resolve" => {
            keys(command, &["type", "paperId", "legacyDocId"])?;
            if command.get("paperId").is_some() == command.get("legacyDocId").is_some() { return Err("INVALID_ARGUMENT"); }
            let paper = if command.get("paperId").is_some() {
                identifier(&command["paperId"], "paper_", 32)?;
                papers.iter().find(|p| p["paperId"] == command["paperId"])
            } else {
                legacy(&command["legacyDocId"])?;
                let found = aliases(&papers, &command["legacyDocId"]);
                if found.len() > 1 { return Err("AMBIGUOUS_LEGACY_ID"); }
                found.first().copied()
            };
            result_paper(&papers, active(paper)?)
        }
        "move" => {
            keys(command, &["type", "expectedRegistryRevision", "paperId", "expectedDocumentRevision", "expectedLocationRevision", "path", "pathKey", "legacyDocId"])?;
            expected(snapshot, command)?; identifier(&command["paperId"], "paper_", 32)?; revision(&command["expectedDocumentRevision"])?;
            location(&command["path"])?; location(&command["pathKey"])?; legacy(&command["legacyDocId"])?;
            let location_revision = integer(&command["expectedLocationRevision"]).filter(|n| *n > 0).ok_or("INVALID_ARGUMENT")?;
            let paper = active(papers.iter().find(|p| p["paperId"] == command["paperId"]))?;
            if paper["documentRevision"] != command["expectedDocumentRevision"] { return Err("DOCUMENT_CHANGED"); }
            if integer(&paper["locationRevision"]) != Some(location_revision) { return Err("LOCATION_CONFLICT"); }
            if papers.iter().any(|p| p["paperId"] != paper["paperId"] && p["pathKey"] == command["pathKey"]) { return Err("PATH_CONFLICT"); }
            let changed = paper["path"] != command["path"] || paper["pathKey"] != command["pathKey"]
                || !paper["legacyDocIds"].as_array().unwrap().contains(&command["legacyDocId"]);
            if changed {
                let paper = papers.iter_mut().find(|p| p["paperId"] == command["paperId"]).unwrap();
                paper["path"] = command["path"].clone(); paper["pathKey"] = command["pathKey"].clone();
                let aliases = paper["legacyDocIds"].as_array_mut().unwrap();
                if !aliases.contains(&command["legacyDocId"]) { aliases.push(command["legacyDocId"].clone()); }
                paper["locationRevision"] = json!(next(integer(&paper["locationRevision"]).unwrap())?);
                registry["revision"] = json!(next(integer(&registry["revision"]).unwrap())?);
            }
            let paper = papers.iter().find(|p| p["paperId"] == command["paperId"]).unwrap();
            let mut result = result_paper(&papers, paper); result["changed"] = json!(changed); result
        }
        "migrationPlan" => {
            keys(command, &["type", "legacyDocIds"])?;
            let ids = command["legacyDocIds"].as_array().ok_or("INVALID_ARGUMENT")?;
            if ids.len() > LIMIT { return Err("INVALID_ARGUMENT"); }
            let mut seen = HashSet::new(); let mut entries = Vec::new(); let mut can_write = true;
            for id in ids {
                legacy(id)?; if !seen.insert(id.as_str().unwrap()) { return Err("INVALID_ARGUMENT"); }
                let candidates = aliases(&papers, id);
                let status = if candidates.is_empty() { "unresolved" } else if candidates.len() == 1 && candidates[0]["status"] == "active" { "mapped" } else { "needs_reconciliation" };
                let mut candidate_ids: Vec<&str> = candidates.iter().map(|p| p["paperId"].as_str().unwrap()).collect(); candidate_ids.sort();
                let mut entry = json!({"legacyDocId":id,"status":status,"candidatePaperIds":candidate_ids});
                if status == "mapped" { entry["paperId"] = candidates[0]["paperId"].clone(); } else { can_write = false; }
                entries.push(entry);
            }
            json!({"entries":entries,"canEnableLegacyWrites":can_write})
        }
        _ => return Err("INVALID_ARGUMENT"),
    };
    registry["papers"] = json!(papers);
    Ok(json!({"ok":true,"registry":registry,"result":result}))
}

/// Same JSON contract as executeRegistryCommand in integration/paper-registry.js.
pub fn execute_registry_command(snapshot: &Value, command: &Value) -> Value {
    match execute(snapshot, command) {
        Ok(value) => value,
        Err(code) => json!({"ok":false,"error":{"code":code,"message":code}}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_registry_contract() {
        let cases: Value = serde_json::from_str(include_str!("../../test/fixtures/integration-registry.json")).unwrap();
        for case in cases.as_array().unwrap() {
            assert_eq!(execute_registry_command(&case["snapshot"], &case["command"]), case["expected"], "{}", case["name"]);
        }
    }
    #[test]
    fn malformed_utf16_is_rejected_at_json_boundary() {
        for raw in [r#"{"path":"\ud800.pdf"}"#, r#"{"path":"\udfff.pdf"}"#,
            r#"{"pathKey":"\ud800.pdf"}"#, r#"{"pathKey":"\udfff.pdf"}"#,
            r#"{"legacyDocId":"\ud800-123456"}"#, r#"{"legacyDocId":"\udfff-123456"}"#] {
            assert!(serde_json::from_str::<Value>(raw).is_err(), "Malformed UTF16 must not reach the registry: {raw}");
        }
    }
}
