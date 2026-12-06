//! Both reader backends own the same source-built core inside their process.
use std::{path::PathBuf, sync::Mutex, thread};
use tokio::{runtime::Builder, sync::oneshot};
use verre_core::{home::Home, registry::Registry, server::Server, Core};

struct Running {
    url: String,
    stop: oneshot::Sender<()>,
    thread: thread::JoinHandle<()>,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);

pub fn start(root: PathBuf, preferred_port: u16) -> Result<String, String> {
    let mut slot = RUNNING.lock().map_err(|_| "AI chat unavailable")?;
    if let Some(running) = slot.as_ref() {
        if !running.thread.is_finished() {
            return Ok(running.url.clone());
        }
    }
    slot.take();
    let (ready, address) = std::sync::mpsc::sync_channel(1);
    let (stop, stopped) = oneshot::channel();
    let thread = thread::Builder::new()
        .name("prt-verre".into())
        .spawn(move || {
            let run = || -> Result<(), String> {
                let runtime = Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                    .map_err(|e| e.to_string())?;
                runtime.block_on(async {
                    let local_home = root.join("agent-home");
                    std::fs::create_dir_all(&local_home).map_err(|e| e.to_string())?;
                    let home = Home::open(root, local_home).map_err(|e| e.message)?;
                    let registry = Registry::for_reader(&home).map_err(|e| e.message)?;
                    let core = Core::new_reader(home, registry).map_err(|e| e.message)?;
                    let server = match Server::bind(core.clone(), Some(preferred_port)).await {
                        Err(_) if preferred_port != 0 => Server::bind(core, Some(0)).await,
                        result => result,
                    }
                    .map_err(|e| e.message)?;
                    if ready.send(Ok(server.local_url())).is_ok() {
                        server
                            .serve(async {
                                let _ = stopped.await;
                            })
                            .await
                            .map_err(|e| e.to_string())?;
                    }
                    Ok(())
                })
            };
            if let Err(error) = run() {
                let _ = ready.send(Err(error));
            }
        })
        .map_err(|e| e.to_string())?;
    let url = address
        .recv()
        .map_err(|_| "AI chat initialization stopped")??;
    *slot = Some(Running {
        url: url.clone(),
        stop,
        thread,
    });
    Ok(url)
}

pub fn shutdown() {
    if let Ok(mut slot) = RUNNING.lock() {
        if let Some(running) = slot.take() {
            let _ = running.stop.send(());
            let _ = running.thread.join();
        }
    }
}

#[cfg(feature = "node")]
#[napi_derive::napi]
pub fn start_reader_assistant(root: String, preferred_port: u16) -> napi::Result<String> {
    start(PathBuf::from(root), preferred_port).map_err(napi::Error::from_reason)
}

#[cfg(feature = "node")]
#[napi_derive::napi]
pub fn stop_reader_assistant() {
    shutdown();
}
