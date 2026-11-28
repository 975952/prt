#[path = "../desktop/src/codex_runtime.rs"]
mod codex_runtime;

use std::ffi::OsString;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;

use codex_runtime::CodexRuntime;
use serde_json::{json, Value};

fn main() {
    let mut args = std::env::args_os().skip(1);
    let root = PathBuf::from(args.next().unwrap());
    let executable = PathBuf::from(args.next().unwrap());
    let fixture: Vec<OsString> = args.collect();
    let runtime = CodexRuntime::with_executable(root.join("store"), root.join("work"), Value::Null, executable, fixture);
    let stdin = io::stdin().lock();
    let mut stdout = io::stdout().lock();
    for line in stdin.lines() {
        let message: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let params = message["params"].clone();
        let method = message["method"].as_str().unwrap();
        let result = match method {
            "setBridgeConfig" => runtime.set_bridge_config(params["conversationId"].as_str().unwrap(), params["config"].clone()).map(|set| json!(set)),
            "close" => { runtime.close(); Ok(Value::Null) }
            _ => runtime.call(method, params),
        };
        let answer = match result {
            Ok(result) => json!({"result":result}),
            Err(error) => json!({"error":error.code}),
        };
        writeln!(stdout, "{answer}").unwrap();
        stdout.flush().unwrap();
        if method == "close" { break; }
    }
    runtime.close();
}
