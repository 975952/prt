#![allow(dead_code, unused_imports)]

#[path = "../desktop/src/integration_notes.rs"]
mod integration_notes;
#[path = "../desktop/src/integration_registry.rs"]
mod integration_registry;
#[path = "../desktop/src/integration_library.rs"]
mod integration_library;

use integration_library::{lock_library, IntegrationLibrary};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::path::PathBuf;

fn main() {
    let mut args = std::env::args_os().skip(1).map(PathBuf::from);
    let data = args.next().unwrap();
    let papers = args.next().unwrap();
    let _lock = match lock_library(&data, &papers) {
        Ok(lock) => lock,
        Err(error) => {
            println!("{}", json!({"error": error.code}));
            return;
        },
    };
    let library = IntegrationLibrary::new(data, papers);
    println!("{}", json!({"status": "ready"}));
    io::stdout().flush().unwrap();
    for line in io::stdin().lock().lines() {
        let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let result = match request["method"].as_str().unwrap() {
            "pinPdf" => library.pin_pdf(&request["params"], &request["actor"]).map(|bytes| {
                json!({"bytes": String::from_utf8(bytes).unwrap()})
            }),
            "importPdf" => library.import_pdf(request["params"]["destinationPath"].as_str().unwrap(),
                request["params"]["bytes"].as_str().unwrap().as_bytes(), request["params"]["operationId"].as_str().unwrap(), &request["actor"]),
            method => library.call(method, &request["params"], &request["actor"]),
        };
        match result {
            Ok(reply) => println!("{}", json!({"ok": reply})),
            Err(error) => println!("{}", json!({"error": error.code})),
        }
        io::stdout().flush().unwrap();
    }
}
