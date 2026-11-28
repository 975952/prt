use super::*;

pub(super) fn folder_action(action: &str) -> bool {
    matches!(action, "rename_folder" | "move_folder" | "remove_folder" | "restore_folder")
}
fn folder_path(value: &str, internal: bool) -> Result<&str> {
    if value.is_empty() { return Err(err("INVALID_ARGUMENT")); }
    pdf_path(&format!("{value}/placeholder.pdf"), internal)?;
    if !internal && value.split('/').any(|part| part.eq_ignore_ascii_case(TRASH)) { return Err(err("UNSAFE_PATH")); }
    Ok(value)
}
fn scope_all(actor: &Value, check: Check) -> Result<()> {
    authorize(actor, "library:write", None, check)?;
    if actor["paperIds"] != "*" { return Err(err("PERMISSION_DENIED")); }
    Ok(())
}
fn directory_rename(source: &Path, destination: &Path) -> Result<()> {
    #[cfg(windows)]
    let result = {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn MoveFileW(source: *const u16, destination: *const u16) -> i32;
        }
        let source: Vec<_> = source.as_os_str().encode_wide().chain([0]).collect();
        let destination: Vec<_> = destination.as_os_str().encode_wide().chain([0]).collect();
        if unsafe { MoveFileW(source.as_ptr(), destination.as_ptr()) } != 0 { Ok(()) }
        else { Err(std::io::Error::last_os_error()) }
    };
    #[cfg(not(windows))]
    let result = fs::rename(source, destination);
    result.map_err(|error| {
        if error.raw_os_error() == Some(if cfg!(windows) { 17 } else { 18 }) { err("CROSS_VOLUME_MOVE") }
        else if error.kind() == std::io::ErrorKind::AlreadyExists { err("PATH_CONFLICT") }
        else { err("LIBRARY_IO_ERROR") }
    })
}
impl Service {
    fn folder_snapshot(&self, source_path: &str, internal: bool) -> Result<(String, Value)> {
        let root = self.papers.join(folder_path(source_path, internal)?);
        let chain = directory(&root)?;
        let mut entries = Vec::new();
        self.folder_walk(&root, "", &mut entries)?;
        validate_chain(&chain)?;
        Ok((chain[0].1.clone(), json!(entries)))
    }
    fn folder_walk(&self, absolute: &Path, prefix: &str, entries: &mut Vec<Value>) -> Result<()> {
        let chain = directory(absolute)?;
        let mut names = Vec::new();
        for entry in io_error(fs::read_dir(absolute))? {
            names.push(io_error(entry)?.file_name().into_string().map_err(|_| err("UNSAFE_PATH"))?);
        }
        names.sort_by(|a, b| utf16_compare(a, b));
        for name in names {
            let relative = format!("{prefix}{name}");
            folder_path(&relative, false)?;
            if entries.len() >= LIMIT { return Err(err("CAPACITY_EXCEEDED")); }
            let target = absolute.join(&name);
            let metadata = optional_metadata(&target)?.ok_or(err("UNSAFE_PATH"))?;
            let metadata_stamp = stat(&target, &metadata)?;
            let mut entry = json!({"path": relative, "fileId": metadata_stamp.id, "hash": null,
                "kind": if metadata.is_dir() { "folder" } else { "file" }});
            if !metadata.is_dir() {
                regular(&metadata, &metadata_stamp, MAX_PDF, 1)?;
                if name.to_ascii_lowercase().ends_with(".pdf") {
                    let (verified, _) = read_verified(&target, MAX_PDF, false, true, self.cache.get(&target))?;
                    entry["hash"] = json!(format!("sha256:{}", verified.hash));
                }
            }
            entries.push(entry);
            if metadata.is_dir() { self.folder_walk(&target, &format!("{relative}/"), entries)?; }
        }
        validate_chain(&chain)
    }
    fn folder_affected(&self, entries: &Value, source: &str, destination: &str, action: &str) -> Result<Value> {
        let known: HashMap<_, _> = self.papers().iter().map(|paper| (paper["pathKey"].as_str().unwrap(), paper)).collect();
        let trashed: HashMap<_, _> = self.value["removed"].as_object().unwrap().iter().filter_map(|(paper_id, removed)| {
            Some((path_key(removed["trashPath"].as_str()?), paper_id))
        }).collect();
        let mut affected = Vec::new();
        for entry in entries.as_array().unwrap().iter().filter(|entry| !entry["hash"].is_null()) {
            let suffix = text(&entry["path"])?;
            let key = path_key(&format!("{source}/{suffix}"));
            let next = format!("{destination}/{suffix}");
            let paper = if action == "restore_folder" {
                self.raw_paper(trashed.get(&key).ok_or(err("FOLDER_CHANGED"))?, true)?
            } else {
                *known.get(key.as_str()).ok_or(err("FOLDER_CHANGED"))?
            };
            if paper["contentHash"] != entry["hash"] || paper["status"] != if action == "restore_folder" { "missing" } else { "active" } {
                return Err(err("FOLDER_CHANGED"));
            }
            if action != "remove_folder" {
                pdf_path(&next, false)?;
                if known.get(path_key(&next).as_str()).is_some_and(|other| other["paperId"] != paper["paperId"]) {
                    return Err(err("PATH_CONFLICT"));
                }
            }
            affected.push(json!({"paperId": paper["paperId"], "path": paper["path"], "documentRevision": paper["documentRevision"],
                "locationRevision": paper["locationRevision"], "destinationPath": next}));
        }
        Ok(json!(affected))
    }
    fn folder_destination(&self, destination: &str, action: &str) -> Result<PathBuf> {
        let destination = self.papers.join(folder_path(destination, action == "remove_folder")?);
        if optional_metadata(&destination)?.is_some() { return Err(err("PATH_CONFLICT")); }
        if action != "remove_folder" { directory(parent(&destination)?)?; }
        Ok(destination)
    }
    pub(super) fn plan_folder(&mut self, params: &Value, actor: &Value, check: Check) -> Result<Value> {
        keys(params, &["action", "sourcePath", "destinationPath"])?;
        let assert = || scope_all(actor, check);
        assert()?;
        let action = text(&params["action"])?;
        let requested = folder_path(text(&params["sourcePath"])?, false)?;
        let removed_key = hash(path_key(requested).as_bytes());
        let removed = self.value["removedFolders"].get(&removed_key);
        if action == "remove_folder" && (params.get("destinationPath").is_some() || removed.is_some())
            || action == "restore_folder" && removed.is_none()
        {
            return Err(err("INVALID_ARGUMENT"));
        }
        let source = if action == "restore_folder" { text(&removed.unwrap()["trashPath"])? } else { requested };
        let plan_id = new_id("plan_")?;
        let destination = if action == "remove_folder" { format!("{TRASH}/folder-{plan_id}") } else {
            let chosen = params.get("destinationPath").or_else(|| removed.map(|removed| &removed["originalPath"]));
            folder_path(text(chosen.ok_or(err("INVALID_ARGUMENT"))?)?, false)?.to_owned()
        };
        let source_key = path_key(source);
        let destination_key = path_key(&destination);
        if source_key == destination_key || source_key.starts_with(&format!("{destination_key}/")) || destination_key.starts_with(&format!("{source_key}/")) {
            return Err(err("PATH_CONFLICT"));
        }
        if action == "rename_folder" && source_key.rsplit_once('/').map(|(folder, _)| folder)
            != destination_key.rsplit_once('/').map(|(folder, _)| folder)
        {
            return Err(err("INVALID_ARGUMENT"));
        }
        self.folder_destination(&destination, action)?;
        let (file_id, entries) = self.folder_snapshot(source, action == "restore_folder")?;
        let affected = self.folder_affected(&entries, source, &destination, action)?;
        let plan = json!({"planId": plan_id, "scopeId": actor["scopeId"], "libraryId": self.value["registry"]["libraryId"], "action": action,
            "sourcePath": source, "destinationPath": destination, "originalPath": requested, "affected": affected, "entryCount": entries.as_array().unwrap().len(),
            "treeDigest": digest(&entries), "fileId": file_id, "expiresAt": number(&actor["expiresAt"])?.min(now() + 5 * 60 * 1000)});
        let signature = digest(&plan);
        let mut state = self.value.clone();
        let plans = state["plans"].as_object_mut().unwrap();
        plans.retain(|_, saved| saved["plan"]["expiresAt"].as_u64().is_some_and(|expiry| expiry > now()));
        if plans.len() >= 1000 { return Err(err("STORE_CAPACITY")); }
        plans.insert(plan_id, json!({"plan": plan, "digest": signature, "approved": false}));
        self.save(state, &assert)?;
        let mut result = plan;
        result["digest"] = json!(signature);
        result["approved"] = json!(false);
        Ok(result)
    }
    pub(super) fn verify_folder_plan(&self, plan: &Value) -> Result<PathBuf> {
        let action = text(&plan["action"])?;
        let source = text(&plan["sourcePath"])?;
        let destination = text(&plan["destinationPath"])?;
        let absolute = self.folder_destination(destination, action)?;
        let (file_id, entries) = self.folder_snapshot(source, action == "restore_folder")?;
        if plan["fileId"] != file_id || plan["treeDigest"] != digest(&entries)
            || plan["affected"] != self.folder_affected(&entries, source, destination, action)?
        {
            return Err(err("FOLDER_CHANGED"));
        }
        Ok(absolute)
    }
    pub(super) fn apply_folder(&mut self, plan: &Value, params: &Value, actor: &Value, check: Check, key: String, fingerprint: String) -> Result<Value> {
        let assert = || scope_all(actor, check);
        assert()?;
        if plan["action"] == "remove_folder" { subdirectory(&self.papers, TRASH)?; }
        let destination = self.verify_folder_plan(plan)?;
        let source = self.papers.join(text(&plan["sourcePath"])?);
        let source_chain = directory(&source)?;
        let destination_chain = directory(parent(&destination)?)?;
        let mut state = self.value.clone();
        let pending = json!({"plan": plan, "fileId": plan["fileId"], "key": key, "operationId": params["operationId"]});
        state["pending"] = pending.clone();
        state["operations"][key] = json!({"kind": "library", "paperId": null, "documentRevision": null, "fingerprint": fingerprint,
            "scopeId": actor["scopeId"], "operationId": params["operationId"], "createdAt": now(), "method": "prt_apply_library_change"});
        self.save(state, &assert)?;
        validate_chain(&source_chain)?;
        validate_chain(&destination_chain)?;
        if optional_metadata(&destination)?.is_some() { return Err(err("PATH_CONFLICT")); }
        assert()?;
        directory_rename(&source, &destination)?;
        let result = self.recover_folder(&pending, true)?;
        assert().map_err(|_| err("COMMITTED_PERMISSION_DENIED"))?;
        Ok(result)
    }
    pub(super) fn recover_folder(&mut self, pending: &Value, committing: bool) -> Result<Value> {
        let plan = &pending["plan"];
        let action = text(&plan["action"])?;
        let source_path = folder_path(text(&plan["sourcePath"])?, action == "restore_folder")?;
        let destination_path = folder_path(text(&plan["destinationPath"])?, action == "remove_folder")?;
        let source = self.papers.join(source_path);
        let destination = self.papers.join(destination_path);
        let before = optional_metadata(&source)?;
        let after = optional_metadata(&destination)?;
        if !committing && before.as_ref().is_some_and(|metadata| metadata.is_dir() && !linked(metadata))
            && plan["fileId"] == stat(&source, before.as_ref().unwrap())?.id
            && after.as_ref().map_or(true, |metadata| stat(&destination, metadata).map_or(true, |stamp| plan["fileId"] != stamp.id))
        {
            let mut state = self.value.clone();
            state["pending"] = Value::Null;
            self.save(state, &unchecked)?;
            return Ok(Value::Null);
        }
        if before.is_some() || after.is_none() { return Err(err("RECOVERY_REQUIRED")); }
        let (file_id, entries) = self.folder_snapshot(destination_path, action == "remove_folder")?;
        if plan["fileId"] != file_id || plan["treeDigest"] != digest(&entries) { return Err(err("RECOVERY_REQUIRED")); }
        let mut state = self.value.clone();
        let papers = state["registry"]["papers"].as_array_mut().unwrap();
        let mut by_id: HashMap<_, _> = papers.iter_mut().filter_map(|paper| Some((paper["paperId"].as_str()?.to_owned(), paper))).collect();
        let affected = plan["affected"].as_array().ok_or(err("RECOVERY_REQUIRED"))?;
        let mut removed = self.value["removed"].as_object().unwrap().clone();
        for affected in affected {
            let paper_id = text(&affected["paperId"])?;
            let paper = by_id.get_mut(paper_id).ok_or(err("RECOVERY_REQUIRED"))?;
            if paper["documentRevision"] != affected["documentRevision"] || paper["locationRevision"] != affected["locationRevision"] {
                return Err(err("RECOVERY_REQUIRED"));
            }
            if action == "remove_folder" {
                paper["status"] = json!("missing");
                removed.insert(paper_id.to_owned(), json!({"originalPath": paper["path"], "trashPath": affected["destinationPath"]}));
            } else {
                paper["status"] = json!("active");
                paper["path"] = affected["destinationPath"].clone();
                paper["pathKey"] = json!(path_key(text(&paper["path"])?));
                removed.remove(paper_id);
            }
            next(&mut paper["locationRevision"])?;
        }
        let folder_key = hash(path_key(text(&plan["originalPath"])?).as_bytes());
        let mut removed_folders = self.value["removedFolders"].as_object().cloned().unwrap_or_default();
        if action == "remove_folder" {
            removed_folders.insert(folder_key, json!({"originalPath": plan["originalPath"], "trashPath": destination_path}));
        } else if action == "restore_folder" {
            removed_folders.remove(&folder_key);
        }
        next(&mut state["registry"]["revision"])?;
        let result = json!({"status": "applied", "operationId": pending["operationId"], "action": action, "sourcePath": source_path,
            "path": if action == "remove_folder" { text(&plan["originalPath"])? } else { destination_path }, "affected": affected.len()});
        state["removed"] = Value::Object(removed);
        state["removedFolders"] = Value::Object(removed_folders);
        state["operations"][text(&pending["key"])?]["result"] = result.clone();
        state["plans"].as_object_mut().unwrap().remove(text(&plan["planId"])?);
        state["pending"] = Value::Null;
        self.save(state, &unchecked)?;
        Ok(result)
    }
}
