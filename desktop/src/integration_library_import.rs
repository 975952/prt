use super::*;
use std::fs::OpenOptions;
use std::io::Write;

const STAGED_MAX_PDF: u64 = 32 * 1024 * 1024;
const STAGED_MAX_FILES: usize = 8;

fn assert_import_scope(actor: &Value, check: Check) -> Result<()> {
    authorize(actor, "library:write", None, check)?;
    if actor["paperIds"] == "*" { Ok(()) } else { Err(err("PERMISSION_DENIED")) }
}
fn publish(source: &Path, destination: &Path) -> Result<()> {
    fs::hard_link(source, destination).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists { err("PATH_CONFLICT") }
        else if error.raw_os_error() == Some(if cfg!(windows) { 17 } else { 18 }) { err("CROSS_VOLUME_MOVE") }
        else if error.kind() == std::io::ErrorKind::Unsupported || cfg!(windows) && matches!(error.raw_os_error(), Some(1 | 50)) {
            err("ATOMIC_MOVE_UNSUPPORTED")
        } else { err("LIBRARY_IO_ERROR") }
    })
}
pub(super) fn public_plan(saved: &Value) -> Value {
    let mut plan = saved["plan"].clone();
    if plan["action"] == "import" {
        let fields = plan.as_object_mut().unwrap();
        fields.remove("sourcePath");
        fields.remove("fileId");
    }
    plan["digest"] = saved["digest"].clone();
    plan["approved"] = saved["approved"].clone();
    plan
}

impl Service {
    pub(super) fn plan_import(&mut self, params: &Value, actor: &Value, check: Check) -> Result<Value> {
        keys(params, &["action", "sourceUrl", "destinationPath"])?;
        let assert = || assert_import_scope(actor, check);
        assert()?;
        let destination = pdf_path(text(&params["destinationPath"])?, false)?;
        let paper_id = new_id("paper_")?;
        self.verify_destination(destination, &paper_id, "import")?;
        self.clear_expired_imports()?;
        let mut state = self.value.clone();
        let plans = state["plans"].as_object_mut().unwrap();
        plans.retain(|_, saved| saved["plan"]["expiresAt"].as_u64().is_some_and(|expiry| expiry > now()));
        if plans.len() >= 1000 || plans.values().filter(|saved| saved["plan"]["action"] == "import").count() >= STAGED_MAX_FILES {
            return Err(err("STORE_CAPACITY"));
        }
        let downloaded = download::download_public_pdf(text(&params["sourceUrl"])?, STAGED_MAX_PDF, &assert)?;
        self.verify_destination(destination, &paper_id, "import")?;
        let stage = subdirectory(&self.papers, TRASH)?;
        let plan_id = new_id("plan_")?;
        let file_name = format!("stage-{plan_id}.pdf");
        let source_path = format!("{TRASH}/{file_name}");
        let source = stage.join(file_name);
        let result = (|| {
            let mut file = io_error(OpenOptions::new().write(true).create_new(true).open(&source))?;
            io_error(file.write_all(&downloaded.bytes))?;
            io_error(file.sync_all())?;
            drop(file);
            let metadata = optional_metadata(&source)?.ok_or(err("FILE_CHANGED"))?;
            let stamp = stat(&source, &metadata)?;
            regular(&metadata, &stamp, STAGED_MAX_PDF, 1)?;
            let plan = json!({"action": "import", "planId": plan_id, "scopeId": actor["scopeId"], "libraryId": self.value["registry"]["libraryId"],
                "sourcePath": source_path, "sourceHost": downloaded.source_host, "destinationPath": destination, "byteLength": downloaded.bytes.len(),
                "contentHash": format!("sha256:{}", hash(&downloaded.bytes)), "fileId": stamp.id, "paperId": paper_id, "documentRevision": "rev_1",
                "expiresAt": number(&actor["expiresAt"])?.min(now() + 5 * 60 * 1000)});
            let saved = json!({"plan": plan, "digest": digest(&plan), "approved": false});
            let reply = public_plan(&saved);
            state["plans"].as_object_mut().unwrap().insert(plan_id, saved);
            self.save(state, &assert)?;
            Ok(reply)
        })();
        if result.is_err() { let _ = fs::remove_file(source); }
        result
    }
    pub(super) fn clear_expired_imports(&self) -> Result<()> {
        for saved in self.value["plans"].as_object().unwrap().values() {
            let plan = &saved["plan"];
            if plan["action"] != "import" || number(&plan["expiresAt"])? > now() { continue; }
            let source = self.papers.join(pdf_path(text(&plan["sourcePath"])?, true)?);
            let chain = directory(parent(&source)?)?;
            if let Some(metadata) = optional_metadata(&source)? {
                let stamp = stat(&source, &metadata)?;
                if plan["fileId"] == stamp.id {
                    regular(&metadata, &stamp, STAGED_MAX_PDF, 1)?;
                    validate_chain(&chain)?;
                    io_error(fs::remove_file(source))?;
                }
            }
        }
        Ok(())
    }
    pub(super) fn verify_import_plan(&self, plan: &Value) -> Result<VerifiedPdf> {
        self.verify_destination(text(&plan["destinationPath"])?, text(&plan["paperId"])?, "import")?;
        let stage = self.papers.join(pdf_path(text(&plan["sourcePath"])?, true)?);
        let (verified, _) = read_verified(&stage, STAGED_MAX_PDF, false, true, None)?;
        if plan["fileId"] != verified.stamp.id || plan["contentHash"] != format!("sha256:{}", verified.hash) {
            return Err(err("IMPORT_SOURCE_CHANGED"));
        }
        Ok(verified)
    }
    pub(super) fn apply_import_plan(&mut self, plan: &Value, params: &Value, actor: &Value, check: Check,
        key: String, fingerprint: String) -> Result<Value>
    {
        let assert = || assert_import_scope(actor, check);
        assert()?;
        if self.papers().len() >= LIMIT { return Err(err("STORE_CAPACITY")); }
        let staged = self.verify_import_plan(plan)?;
        let source = self.papers.join(text(&plan["sourcePath"])?);
        let destination = self.papers.join(text(&plan["destinationPath"])?);
        let source_chain = directory(parent(&source)?)?;
        let destination_chain = directory(parent(&destination)?)?;
        let mut state = self.value.clone();
        let pending = json!({"plan": plan, "fileId": staged.stamp.id, "key": key, "operationId": params["operationId"]});
        state["pending"] = pending.clone();
        state["operations"][&key] = json!({"kind": "library", "paperId": plan["paperId"], "documentRevision": "rev_1", "fingerprint": fingerprint,
            "scopeId": actor["scopeId"], "operationId": params["operationId"], "createdAt": now(), "method": "prt_apply_library_change"});
        self.save(state, &assert)?;
        validate_chain(&source_chain)?;
        validate_chain(&destination_chain)?;
        let current = optional_metadata(&source)?.ok_or(err("IMPORT_SOURCE_CHANGED"))?;
        if stat(&source, &current)? != staged.stamp { return Err(err("IMPORT_SOURCE_CHANGED")); }
        assert()?;
        publish(&source, &destination)?;
        let reply = self.recover_import(&pending, true)?;
        assert().map_err(|_| err("COMMITTED_PERMISSION_DENIED"))?;
        Ok(reply)
    }

    pub(super) fn import_pdf(&mut self, destination: &str, bytes: &[u8], operation_id: &str, actor: &Value) -> Result<Value> {
        let assert = || local_admin(actor, &unchecked);
        assert()?;
        let destination = pdf_path(destination, false)?;
        if bytes.len() as u64 > MAX_PDF || !bytes[..bytes.len().min(1024)].windows(5).any(|bytes| bytes == b"%PDF-") {
            return Err(err("INVALID_PDF"));
        }
        let operation = json!(operation_id);
        id(&operation)?;
        let content_hash = format!("sha256:{}", hash(bytes));
        let request = json!({"destinationPath": destination, "operationId": operation, "contentHash": content_hash});
        let (key, fingerprint, _) = self.journal(actor, &request, "import_pdf")?;
        if self.value["operations"][&key].get("result").is_some() {
            return Ok(self.value["operations"][&key]["result"]["paper"].clone());
        }
        self.scan()?;
        if self.papers().len() >= LIMIT { return Err(err("STORE_CAPACITY")); }
        let paper_id = new_id("paper_")?;
        self.verify_destination(destination, &paper_id, "import_pdf")?;
        let directory_path = subdirectory(&self.papers, TRASH)?;
        let temporary = format!("import-{}.pdf", new_id("")?);
        let source_path = format!("{TRASH}/{temporary}");
        let source = directory_path.join(&temporary);
        let absolute = self.papers.join(destination);
        let source_chain = directory(&directory_path)?;
        let destination_chain = directory(parent(&absolute)?)?;
        let mut committed_intent = false;
        let result = (|| {
            let mut file = io_error(OpenOptions::new().create_new(true).write(true).open(&source))?;
            io_error(file.write_all(bytes))?;
            io_error(file.sync_all())?;
            drop(file);
            let metadata = optional_metadata(&source)?.ok_or(err("FILE_CHANGED"))?;
            let staged = stat(&source, &metadata)?;
            regular(&metadata, &staged, MAX_PDF, 1)?;
            let plan = json!({"action": "import_pdf", "paperId": paper_id, "destinationPath": destination, "sourcePath": source_path,
                "contentHash": content_hash});
            let pending = json!({"plan": plan, "fileId": staged.id, "key": key, "operationId": operation_id});
            let mut state = self.value.clone();
            state["pending"] = pending.clone();
            state["operations"][&key] = json!({"kind": "library", "paperId": paper_id, "documentRevision": "rev_1",
                "fingerprint": fingerprint, "scopeId": actor["scopeId"], "operationId": operation_id, "createdAt": now(), "method": "import_pdf"});
            self.save(state, &assert)?;
            committed_intent = true;
            validate_chain(&source_chain)?;
            validate_chain(&destination_chain)?;
            let now_staged = optional_metadata(&source)?.ok_or(err("FILE_CHANGED"))?;
            if stat(&source, &now_staged)? != staged { return Err(err("FILE_CHANGED")); }
            assert()?;
            publish(&source, &absolute)?;
            let result = self.recover_import(&pending, true)?;
            assert().map_err(|_| err("COMMITTED_PERMISSION_DENIED"))?;
            Ok(result["paper"].clone())
        })();
        if !committed_intent { let _ = fs::remove_file(source); }
        result
    }
    pub(super) fn recover_import(&mut self, pending: &Value, committing: bool) -> Result<Value> {
        let plan = &pending["plan"];
        let destination_path = pdf_path(text(&plan["destinationPath"])?, false)?;
        let source = self.papers.join(pdf_path(text(&plan["sourcePath"])?, true)?);
        let destination = self.papers.join(destination_path);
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
            validate_chain(&source_chain)?;
            let mut state = self.value.clone();
            state["pending"] = Value::Null;
            self.save(state, &unchecked)?;
            if plan["action"] != "import" { let _ = fs::remove_file(source); }
            return Ok(Value::Null);
        }
        let second = second.filter(|second| second.id == expected).ok_or(err("RECOVERY_REQUIRED"))?;
        regular(after.as_ref().unwrap(), &second, MAX_PDF, if first.is_some() { 2 } else { 1 })?;
        validate_chain(&source_chain)?;
        validate_chain(&destination_chain)?;
        if let Some(first) = first {
            if first.id != expected { return Err(err("RECOVERY_REQUIRED")); }
            regular(before.as_ref().unwrap(), &first, MAX_PDF, 2)?;
            io_error(fs::remove_file(source))?;
        }
        let (verified, _) = read_verified(&destination, MAX_PDF, false, true, None)?;
        if verified.stamp.id != expected || plan["contentHash"] != format!("sha256:{}", verified.hash) { return Err(err("RECOVERY_REQUIRED")); }
        let mut state = self.value.clone();
        let destination_key = path_key(destination_path);
        if self.papers().len() >= LIMIT || self.papers().iter().any(|paper| {
            paper["pathKey"] == destination_key || paper["paperId"] == plan["paperId"]
        }) {
            return Err(err("RECOVERY_REQUIRED"));
        }
        let alias = legacy_id(destination_path.rsplit('/').next().unwrap());
        let paper = json!({"paperId": plan["paperId"], "path": destination_path, "pathKey": destination_key, "legacyDocIds": [alias],
            "contentHash": plan["contentHash"], "documentRevision": "rev_1", "locationRevision": 1, "status": "active"});
        let papers = state["registry"]["papers"].as_array_mut().unwrap();
        papers.push(paper.clone());
        papers.sort_by(|a, b| a["paperId"].as_str().cmp(&b["paperId"].as_str()));
        next(&mut state["registry"]["revision"])?;
        let mut aliases = self.alias_owners();
        if self.value["migration"]["enabled"] != true {
            if !aliases.contains_key(&alias) {
                aliases.insert(alias, paper["paperId"].clone());
            } else if self.value["migration"]["assignments"].get(&alias).is_none() {
                aliases.insert(alias, Value::Null);
            }
        }
        let result = json!({"status": "applied", "operationId": pending["operationId"], "action": "import", "paperId": paper["paperId"],
            "path": paper["path"], "documentRevision": paper["documentRevision"], "paper": self.public_paper_with(&paper, &aliases)});
        state["operations"][text(&pending["key"])?]["result"] = result.clone();
        if let Some(plan_id) = plan["planId"].as_str() { state["plans"].as_object_mut().unwrap().remove(plan_id); }
        state["pending"] = Value::Null;
        self.save(state, &unchecked)?;
        Ok(result)
    }
}
