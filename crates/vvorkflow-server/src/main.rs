//! `vvorkflow-server`: the engine process. It reads the projects root from
//! `VVORKFLOW_ROOT`, or uses `~/vvorkflow`, and serves the engine on the
//! endpoint of the user until a client stops it or no client comes for
//! the idle time of [`Limits::default`]. With a port in
//! `VVORKFLOW_REMOTE_PORT` and a token in `VVORKFLOW_TOKEN`, it also serves
//! remote clients on 127.0.0.1. `VVORKFLOW_DIRECT_ADDR` enables a separate
//! listener for mutual TLS. Either disables idle shutdown. It writes each
//! error to stderr and stops with exit code 1.

use std::io::Write;
use std::process::ExitCode;
use std::sync::Arc;

use vvorkflow_engine::{Engine, projects_root_from_env};
use vvorkflow_server::{Device, DirectListener, Endpoint, Limits, Remote, serve_configured};

fn main() -> ExitCode {
    let status = match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            // Stderr can be a closed pipe; the process stops in any case.
            let _ = writeln!(std::io::stderr(), "{message}");
            ExitCode::FAILURE
        }
    };
    // Terminals close at exit. Show the result once before waiting for Enter.
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mail-plugin")) {
        println!("Press Enter to close this terminal.");
        let _ = std::io::stdin().read_line(&mut String::new());
    }
    status
}

fn run() -> Result<(), String> {
    let mut args = std::env::args_os().skip(1);
    let command = args.next();
    if command.as_deref() == Some(std::ffi::OsStr::new("--version")) {
        println!("vvorkflow-server {}", vvorkflow_server::ENGINE_VERSION);
        return Ok(());
    }
    if command.as_deref() == Some(std::ffi::OsStr::new("--mail-plugin")) {
        let agent = args
            .next()
            .and_then(|s| s.into_string().ok())
            .ok_or("Missing agent.")?;
        return vvorkflow_server::agent_tools::install(&agent);
    }
    if command.as_deref() == Some(std::ffi::OsStr::new("usage")) {
        return tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?
            .block_on(vvorkflow_server::status_line(args.collect()));
    }
    if command.as_deref() == Some(std::ffi::OsStr::new("msg")) {
        return tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?
            .block_on(vvorkflow_server::cli(args.collect()));
    }
    if command.as_deref() == Some(std::ffi::OsStr::new("device")) {
        let device = Device::load()?;
        println!("Certificate: {}", device.certificate());
        println!("SHA-256: {}", device.fingerprint()?);
        println!("Trust file: {}", Device::trust_path()?.display());
        return Ok(());
    }
    let settings = if command.as_deref() == Some(std::ffi::OsStr::new("--app-settings")) {
        Some(std::path::PathBuf::from(
            args.next().ok_or("Missing app settings path.")?,
        ))
    } else {
        None
    };
    let root = projects_root_from_env().map_err(|error| error.message)?;
    let engine = Engine::new(&root).map_err(|error| error.message)?;
    let endpoint = Endpoint::of_user()?;
    let remote = Remote::from_env()?;
    let limits = Limits::default();
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(limits.workers)
        .enable_all()
        .build()
        .map_err(|error| format!("The engine cannot start its runtime: {error}."))?
        .block_on(async {
            let direct = DirectListener::from_env(&root).await?;
            serve_configured(
                &endpoint,
                Arc::new(engine),
                limits,
                remote,
                direct,
                settings,
            )
            .await
        })
}
