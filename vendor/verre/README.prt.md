# Verre in prt

The reader includes the web UI, Rust core, agent adapters and stores from [Verre 0.6.1](https://github.com/EveningStudy/verre/tree/453f46b2c653932c2a3c2674c502678113a21a32). These are editable sources licensed under MIT. The upstream CLI and Tauri application are separate distribution targets and are excluded here.

The chat composer and reader integration live in `apps/web/src`. Both reader layouts use the same mounted React application. `desktop/verre-host` links the core and its agent adapters into the Windows application and the development Node add-on. The authenticated loopback UI belongs to that process. Agent sessions and PDF references use the existing prt Verre data directory.
