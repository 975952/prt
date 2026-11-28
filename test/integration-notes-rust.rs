//! Standalone JSON-lines harness. Compile only in an isolated test directory.
#[path = "../desktop/src/integration_notes.rs"]
mod integration_notes;
use integration_notes::NoteStore;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static CLOCK: Mutex<VecDeque<u64>> = Mutex::new(VecDeque::new());
fn test_clock() -> u64 {
    CLOCK.lock().unwrap().pop_front().unwrap_or_else(|| SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64)
}

fn main() {
    let root = std::env::args().nth(1).expect("isolated test root argument");
    let store = NoteStore::with_clock(root, test_clock).expect("trusted test path");
    for line in io::stdin().lock().lines() {
        let line = line.expect("test input");
        let command: Value = serde_json::from_str(&line).expect("valid test JSON");
        *CLOCK.lock().unwrap() = command["clockSequence"].as_array().map(|sequence| sequence.iter().map(|v| v.as_u64().expect("test clock integer")).collect()).unwrap_or_default();
        let paper = command["paperId"].as_str().unwrap_or("");
        let result = match command["method"].as_str().unwrap_or("") {
            "initialize" => store.initialize(&command["input"], &command["scope"]),
            "read" => store.read(paper, &command["scope"]),
            "apply" => store.apply(paper, &command["input"], &command["scope"]),
            "getOperation" => store.get_operation(paper, command["operationId"].as_str().unwrap_or(""), &command["scope"]),
            _ => panic!("unknown test command"),
        };
        let response = match result { Ok(value) => json!({"ok":value}), Err(e) => json!({"error":{"code":e.code}}) };
        println!("{}", response); io::stdout().flush().unwrap();
    }
}
