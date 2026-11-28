use super::*;

impl Service {
    pub(super) fn assign_legacy(&mut self, params: &Value, actor: &Value, check: Check, skipped: Value) -> Result<Value> {
        keys(params, &["legacyDocId", "paperId", "expectedDigest"])?;
        local_admin(actor, check)?;
        if self.value["migration"]["enabled"] != true { return Err(err("MIGRATION_REQUIRED")); }
        let alias = legacy_name(text(&params["legacyDocId"])?)?;
        let paper_id = id(&params["paperId"])?;
        if let Some(owner) = self.value["migration"]["assignments"].get(alias) {
            if owner == paper_id { return Ok(self.status(skipped)); }
            return Err(err("ALIAS_ALREADY_ASSIGNED"));
        }
        let (preview, imports) = self.preview_migration(&skipped)?;
        if preview["digest"] != params["expectedDigest"] { return Err(err("MIGRATION_PREVIEW_CHANGED")); }
        let matching = preview["entries"].as_array().unwrap().iter().find(|entry| entry["legacyDocId"] == alias).cloned();
        let paper = self.raw_paper(paper_id, false)?.clone();
        if !paper["legacyDocIds"].as_array().unwrap().iter().any(|value| value == alias)
            || self.alias_owners().get(alias).is_some_and(|owner| !owner.is_null() && owner != paper_id)
            || matching.as_ref().is_some_and(|entry| entry["status"] == "invalid_source")
        {
            return Err(err("INVALID_ARGUMENT"));
        }
        let assert = || local_admin(actor, check);
        let pending = json!({"legacyDocId": alias, "paperId": paper_id, "expectedDigest": params["expectedDigest"]});
        let already_pending = !self.value["migration"]["assignmentPending"].is_null();
        if already_pending && self.value["migration"]["assignmentPending"] != pending { return Err(err("MIGRATION_ASSIGNMENT_PENDING")); }
        if let Some(items) = imports.get(alias) {
            let notes = self.note_store(&paper["documentRevision"], false)?;
            let scope = note_actor(actor, &paper, true);
            if !already_pending {
                match notes.read(paper_id, &scope) {
                    Ok(_) => return Err(err("NOTE_STORE_ALREADY_INITIALIZED")),
                    Err(error) if error.code != "NOT_INITIALIZED" => return Err(error.into()),
                    _ => {},
                }
                let mut state = self.value.clone();
                state["migration"]["assignmentPending"] = pending;
                self.save(state, &assert)?;
            }
            let result = notes.initialize_checked(&json!({"paperId": paper_id, "documentRevision": paper["documentRevision"], "legacyItems": items}),
                &scope, &|| note_check(&assert));
            if let Err(error) = result {
                if error.code != "ALREADY_INITIALIZED" { return Err(error.into()); }
            }
        }
        let mut state = self.value.clone();
        if !state["migration"]["assignments"].is_object() { state["migration"]["assignments"] = json!({}); }
        state["migration"]["assignments"][alias] = json!(paper_id);
        state["migration"]["assignmentPending"] = Value::Null;
        let assigned = state["migration"]["assignments"].as_object().unwrap();
        let blocked: BTreeSet<_> = preview["entries"].as_array().unwrap().iter().filter(|entry| {
            entry["status"] != "mapped" && !assigned.contains_key(entry["legacyDocId"].as_str().unwrap())
        }).flat_map(|entry| entry["candidatePaperIds"].as_array().unwrap().iter().map(|id| id.as_str().unwrap())).collect();
        state["migration"]["blockedPaperIds"] = json!(blocked);
        self.save(state, &assert)?;
        Ok(self.status(skipped))
    }
    pub(super) fn plan(&mut self, params: &Value, actor: &Value, check: Check) -> Result<Value> {
        if actor["localAdmin"] != true && !full_internal(actor) && self.value["migration"]["enabled"] != true { return Err(err("MIGRATION_REQUIRED")); }
        if params["action"] == "import" { return self.plan_import(params, actor, check); }
        self.clear_expired_imports()?;
        if folder_action(params["action"].as_str().unwrap_or("")) { return self.plan_folder(params, actor, check); }
        keys(params, &["action", "paperId", "documentRevision", "locationRevision", "destinationPath"])?;
        let paper_id = id(&params["paperId"])?;
        let action = text(&params["action"])?;
        let assert = || authorize(actor, "library:write", Some(paper_id), check);
        assert()?;
        if !matches!(action, "move" | "rename" | "remove" | "restore") || action == "remove" && params.get("destinationPath").is_some() {
            return Err(err("INVALID_ARGUMENT"));
        }
        let paper = self.raw_paper(paper_id, action == "restore")?;
        let removed = self.value["removed"].get(paper_id);
        if (action == "restore") != removed.is_some() { return Err(err("LOCATION_CONFLICT")); }
        if params["documentRevision"] != paper["documentRevision"] { return Err(err("DOCUMENT_CHANGED")); }
        if params["locationRevision"] != paper["locationRevision"] { return Err(err("LOCATION_CONFLICT")); }
        let source = text(removed.map_or(&paper["path"], |removed| &removed["trashPath"]))?;
        let destination = if action == "remove" { format!("{TRASH}/{paper_id}-{}.pdf", new_id("")?) } else {
            let chosen = params.get("destinationPath").or_else(|| removed.map(|removed| &removed["originalPath"]));
            pdf_path(text(chosen.ok_or(err("INVALID_ARGUMENT"))?)?, false)?.to_owned()
        };
        if action == "rename" && source.rsplit_once('/').map(|(folder, _)| folder) != destination.rsplit_once('/').map(|(folder, _)| folder) {
            return Err(err("INVALID_ARGUMENT"));
        }
        if path_key(source) == path_key(&destination) { return Err(err("PATH_CONFLICT")); }
        self.verify_destination(&destination, paper_id, action)?;
        let expires = number(&actor["expiresAt"])?.min(now() + 5 * 60 * 1000);
        let plan_id = new_id("plan_")?;
        let plan = json!({"planId": plan_id, "scopeId": actor["scopeId"], "libraryId": self.value["registry"]["libraryId"],
            "action": action, "paperId": paper_id, "documentRevision": paper["documentRevision"], "locationRevision": paper["locationRevision"],
            "sourcePath": source, "destinationPath": destination, "contentHash": paper["contentHash"], "expiresAt": expires});
        let signature = digest(&plan);
        let mut state = self.value.clone();
        let plans = state["plans"].as_object_mut().unwrap();
        plans.retain(|_, saved| saved["plan"]["expiresAt"].as_u64().is_some_and(|expires| expires > now()));
        if plans.len() >= 1000 { return Err(err("STORE_CAPACITY")); }
        plans.insert(plan_id, json!({"plan": plan, "digest": signature, "approved": false}));
        self.save(state, &assert)?;
        let mut result = plan;
        result["digest"] = json!(signature);
        result["approved"] = json!(false);
        Ok(result)
    }
    pub(super) fn verify_destination(&self, destination: &str, paper_id: &str, action: &str) -> Result<()> {
        let destination = pdf_path(destination, action == "remove")?;
        let key = path_key(destination);
        if self.papers().iter().any(|paper| paper["paperId"] != paper_id && paper["pathKey"] == key) {
            return Err(err("PATH_CONFLICT"));
        }
        let destination = self.papers.join(destination);
        if optional_metadata(&destination)?.is_some() { return Err(err("PATH_CONFLICT")); }
        if action != "remove" { directory(parent(&destination)?)?; }
        Ok(())
    }
    fn saved_plan(&self, params: &Value) -> Result<&Value> {
        let saved = self.value["plans"].get(id(&params["planId"])?).ok_or(err("PLAN_MISMATCH"))?;
        if saved["digest"] != params["digest"] || saved["digest"] != digest(&saved["plan"]) { return Err(err("PLAN_MISMATCH")); }
        if number(&saved["plan"]["expiresAt"])? <= now() { return Err(err("PLAN_EXPIRED")); }
        Ok(saved)
    }
    pub(super) fn approve(&mut self, params: &Value, actor: &Value, check: Check) -> Result<Value> {
        let assert = || local_admin(actor, check);
        assert()?;
        let mut saved = self.saved_plan(params)?.clone();
        let plan = &saved["plan"];
        let action = text(&plan["action"])?;
        if action == "import" {
            self.verify_import_plan(plan)?;
        } else if folder_action(action) {
            self.verify_folder_plan(plan)?;
        } else {
            let paper_id = text(&plan["paperId"])?;
            let paper = self.raw_paper(paper_id, action == "restore")?;
            if paper["documentRevision"] != plan["documentRevision"] { return Err(err("DOCUMENT_CHANGED")); }
            if paper["locationRevision"] != plan["locationRevision"] { return Err(err("LOCATION_CONFLICT")); }
            self.verify_destination(text(&plan["destinationPath"])?, paper_id, action)?;
        }
        let mut result = plan.clone();
        if action == "import" {
            let public = result.as_object_mut().unwrap();
            public.remove("sourcePath");
            public.remove("fileId");
        }
        result["digest"] = saved["digest"].clone();
        result["approved"] = json!(true);
        let mut state = self.value.clone();
        saved["approved"] = json!(true);
        state["plans"][text(&result["planId"])?] = saved;
        self.save(state, &assert)?;
        Ok(result)
    }
    pub(super) fn apply_change(&mut self, params: &Value, actor: &Value, check: Check) -> Result<Value> {
        keys(params, &["planId", "digest", "operationId"])?;
        authorize(actor, "library:write", None, check)?;
        let (key, fingerprint, _) = self.journal(actor, params, "prt_apply_library_change")?;
        if self.value["operations"][&key].get("result").is_some() { return self.operation(params, actor, check); }
        let saved = self.saved_plan(params)?.clone();
        let plan = &saved["plan"];
        if plan["scopeId"] != actor["scopeId"] { return Err(err("PERMISSION_DENIED")); }
        let autonomous = full_internal(actor);
        if saved["approved"] != true && !autonomous { return Err(err("APPROVAL_REQUIRED")); }
        if actor["localAdmin"] != true && !autonomous && self.value["migration"]["enabled"] != true { return Err(err("MIGRATION_REQUIRED")); }
        if plan["action"] == "import" { return self.apply_import_plan(plan, params, actor, check, key, fingerprint); }
        if folder_action(text(&plan["action"])?) { return self.apply_folder(plan, params, actor, check, key, fingerprint); }
        let paper_id = text(&plan["paperId"])?;
        let assert = || authorize(actor, "library:write", Some(paper_id), check);
        assert()?;
        let action = text(&plan["action"])?;
        let paper = self.raw_paper(paper_id, action == "restore")?;
        if paper["documentRevision"] != plan["documentRevision"] || paper["contentHash"] != plan["contentHash"] { return Err(err("DOCUMENT_CHANGED")); }
        if paper["locationRevision"] != plan["locationRevision"] { return Err(err("LOCATION_CONFLICT")); }
        let destination = text(&plan["destinationPath"])?;
        self.verify_destination(destination, paper_id, action)?;
        if action == "remove" { subdirectory(&self.papers, TRASH)?; }
        let source = self.papers.join(pdf_path(text(&plan["sourcePath"])?, action == "restore")?);
        let destination = self.papers.join(destination);
        let source_chain = directory(parent(&source)?)?;
        let destination_chain = directory(parent(&destination)?)?;
        let (pinned, _) = read_verified(&source, MAX_PDF, false, true, None)?;
        if plan["contentHash"] != format!("sha256:{}", pinned.hash) { return Err(err("DOCUMENT_CHANGED")); }
        let mut state = self.value.clone();
        state["pending"] = json!({"plan": plan, "fileId": pinned.stamp.id, "key": key, "operationId": params["operationId"]});
        state["operations"][&key] = json!({"kind": "library", "paperId": paper_id, "documentRevision": plan["documentRevision"], "fingerprint": fingerprint,
            "scopeId": actor["scopeId"], "operationId": params["operationId"], "createdAt": now(), "method": "prt_apply_library_change"});
        self.save(state, &assert)?;
        validate_chain(&source_chain)?;
        validate_chain(&destination_chain)?;
        let current = optional_metadata(&source)?.ok_or(err("FILE_CHANGED"))?;
        if stat(&source, &current)? != pinned.stamp { return Err(err("FILE_CHANGED")); }
        assert()?;
        if let Err(error) = fs::hard_link(&source, &destination) {
            let code = if error.kind() == std::io::ErrorKind::AlreadyExists { "PATH_CONFLICT" }
                else if error.raw_os_error() == Some(if cfg!(windows) { 17 } else { 18 }) { "CROSS_VOLUME_MOVE" }
                else if error.kind() == std::io::ErrorKind::Unsupported || cfg!(windows) && matches!(error.raw_os_error(), Some(1 | 50)) {
                    "ATOMIC_MOVE_UNSUPPORTED"
                }
                else { "LIBRARY_IO_ERROR" };
            return Err(err(code));
        }
        let result = self.recover(true)?;
        assert().map_err(|_| err("COMMITTED_PERMISSION_DENIED"))?;
        Ok(result)
    }
    pub(super) fn recover(&mut self, committing: bool) -> Result<Value> {
        let pending = self.value["pending"].clone();
        if pending.is_null() { return Ok(Value::Null); }
        let plan = &pending["plan"];
        let action = text(&plan["action"])?;
        if folder_action(action) { return self.recover_folder(&pending, committing); }
        if matches!(action, "import_pdf" | "import") { return self.recover_import(&pending, committing); }
        let source = self.papers.join(pdf_path(text(&plan["sourcePath"])?, action == "restore")?);
        let destination = self.papers.join(pdf_path(text(&plan["destinationPath"])?, action == "remove")?);
        let source_chain = directory(parent(&source)?)?;
        let destination_chain = directory(parent(&destination)?)?;
        let before = optional_metadata(&source)?;
        let after = optional_metadata(&destination)?;
        let expected = text(&pending["fileId"])?;
        let first = before.as_ref().map(|metadata| stat(&source, metadata)).transpose()?;
        let second = after.as_ref().map(|metadata| stat(&destination, metadata)).transpose()?;
        if !committing && first.as_ref().is_some_and(|first| first.id == expected && first.links == 1)
            && second.as_ref().map_or(true, |second| second.id != expected)
        {
            let mut state = self.value.clone();
            state["pending"] = Value::Null;
            self.save(state, &unchecked)?;
            return Ok(Value::Null);
        }
        let target = second.filter(|second| second.id == expected).ok_or(err("RECOVERY_REQUIRED"))?;
        regular(after.as_ref().unwrap(), &target, MAX_PDF, if first.is_some() { 2 } else { 1 })?;
        validate_chain(&source_chain)?;
        validate_chain(&destination_chain)?;
        if let Some(first) = first {
            if first.id != expected { return Err(err("RECOVERY_REQUIRED")); }
            regular(before.as_ref().unwrap(), &first, MAX_PDF, 2)?;
            let current = optional_metadata(&source)?.ok_or(err("RECOVERY_REQUIRED"))?;
            let current_destination = optional_metadata(&destination)?.ok_or(err("RECOVERY_REQUIRED"))?;
            if stat(&source, &current)?.id != expected || stat(&destination, &current_destination)?.id != expected {
                return Err(err("RECOVERY_REQUIRED"));
            }
            io_error(fs::remove_file(&source))?;
        }
        let (verified, _) = read_verified(&destination, MAX_PDF, false, true, None)?;
        if verified.stamp.id != expected || plan["contentHash"] != format!("sha256:{}", verified.hash) { return Err(err("RECOVERY_REQUIRED")); }
        let mut state = self.value.clone();
        let paper_id = text(&plan["paperId"])?;
        let papers = state["registry"]["papers"].as_array_mut().unwrap();
        let paper = papers.iter_mut().find(|paper| paper["paperId"] == paper_id).ok_or(err("RECOVERY_REQUIRED"))?;
        if paper["documentRevision"] != plan["documentRevision"] || paper["locationRevision"] != plan["locationRevision"] {
            return Err(err("RECOVERY_REQUIRED"));
        }
        let mut removed = self.value["removed"].as_object().unwrap().clone();
        let removed_now = action == "remove";
        if removed_now {
            paper["status"] = json!("missing");
            removed.insert(paper_id.to_owned(), json!({"originalPath": paper["path"], "trashPath": plan["destinationPath"]}));
        } else {
            let destination = text(&plan["destinationPath"])?;
            paper["status"] = json!("active");
            paper["path"] = json!(destination);
            paper["pathKey"] = json!(path_key(destination));
            let alias = json!(legacy_id(destination.rsplit('/').next().unwrap()));
            let aliases = paper["legacyDocIds"].as_array_mut().unwrap();
            if !aliases.contains(&alias) { aliases.push(alias); }
            removed.remove(paper_id);
        }
        next(&mut paper["locationRevision"])?;
        let result = json!({"status": "applied", "operationId": pending["operationId"], "paperId": paper_id,
            "action": action, "documentRevision": paper["documentRevision"], "locationRevision": paper["locationRevision"],
            "path": paper["path"], "removed": removed_now});
        next(&mut state["registry"]["revision"])?;
        state["removed"] = Value::Object(removed);
        state["operations"][text(&pending["key"])?]["result"] = result.clone();
        state["plans"].as_object_mut().unwrap().remove(text(&plan["planId"])?);
        state["pending"] = Value::Null;
        self.save(state, &unchecked)?;
        Ok(result)
    }
}
