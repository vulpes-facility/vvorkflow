//! `vvorkflow-server`: the engine process. It reads the projects root from
//! `VVORKFLOW_ROOT`, or uses `~/vvorkflow`, and serves the engine on the
//! endpoint of the user until a client stops it or no client comes for
//! the idle time of [`Limits::default`]. With a port in
//! `VVORKFLOW_REMOTE_PORT` and a token in `VVORKFLOW_TOKEN`, it also serves
//! remote clients on 127.0.0.1. `VVORKFLOW_DIRECT_ADDR` enables a separate
//! listener for mutual TLS. Either disables idle shutdown. It writes each
//! error to stderr. The Linux service reserves exit codes 73 and 78 for
//! an occupied endpoint and invalid startup settings.

mod admin;
#[cfg(target_os = "linux")]
mod service;

use std::io::Write;
use std::process::ExitCode;
use std::sync::Arc;

use vvorkflow_engine::{Engine, projects_root_from_env};
use vvorkflow_server::{
    Device, DirectListener, Endpoint, HiddenStore, Limits, Remote, RemoteListener, serve_configured,
};

fn main() -> ExitCode {
    let mut failure = ExitCode::FAILURE;
    match run(&mut failure) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            // Stderr can be a closed pipe; the process stops in any case.
            let _ = writeln!(std::io::stderr(), "{message}");
            failure
        }
    }
}

fn run(_failure: &mut ExitCode) -> Result<(), String> {
    let mut args = std::env::args_os();
    let is_vv = args.next().is_some_and(|path| {
        std::path::Path::new(&path)
            .file_stem()
            .is_some_and(|stem| stem.eq_ignore_ascii_case(std::ffi::OsStr::new("vv")))
    });
    let command = args.next().or_else(|| is_vv.then(|| "help".into()));
    if command.as_deref() == Some(std::ffi::OsStr::new("--run-agent")) {
        return vvorkflow_server::run_agent();
    }
    if command.as_deref() == Some(std::ffi::OsStr::new("--version")) {
        println!("vvorkflow-server {}", vvorkflow_server::BUILD_LABEL);
        return Ok(());
    }
    if command.as_deref() == Some(std::ffi::OsStr::new("plugin")) {
        return vvorkflow_server::agent_tools::mail_plugin(args.collect());
    }
    if command.as_deref() == Some(std::ffi::OsStr::new("usage")) {
        return tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?
            .block_on(vvorkflow_server::status_line(args.collect()));
    }
    if let Some(
        group @ ("agent" | "dm" | "room" | "event" | "ide" | "--session" | "inbox" | "ack" | "help"
        | "--help" | "-h"),
    ) = command.as_deref().and_then(|arg| arg.to_str())
    {
        return tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?
            .block_on(vvorkflow_server::cli(group, args.collect()));
    }
    if is_vv {
        return Err("Unknown command. Use vv help.".into());
    }
    #[cfg(target_os = "linux")]
    if let Some(group @ ("service" | "--service" | "update")) =
        command.as_deref().and_then(|s| s.to_str())
    {
        return service::run(group, args.collect(), _failure).map_err(|e| admin::display(&e));
    }
    if command.as_deref() == Some(std::ffi::OsStr::new("device")) {
        let device = Device::load().map_err(|error| error.message)?;
        println!("Certificate: {}", device.certificate());
        println!("SHA-256: {}", device.fingerprint()?);
        println!("Trust file: {}", Device::trust_path()?.display());
        return Ok(());
    }
    if let Some(group @ ("remote" | "devices" | "pair" | "workspaces")) =
        command.as_deref().and_then(|s| s.to_str())
    {
        return tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?
            .block_on(admin::run(group, args))
            .map_err(|e| admin::display(&e));
    }
    let settings = if command.as_deref() == Some(std::ffi::OsStr::new("--app-settings")) {
        let path = args.next().ok_or("Missing app settings path.")?;
        // The engine leaves the folder that a relative path starts from.
        Some(std::path::absolute(path).map_err(|error| error.to_string())?)
    } else if command.is_some() {
        return Err("Unknown server command.".into());
    } else {
        None
    };
    // The terminals of this engine get Ctrl+C, also when the app started it
    // in a group of its own (docs/architecture/engine.md, "Child processes").
    vvorkflow_engine::process::restore_ctrl_c();
    let root = projects_root_from_env().map_err(|error| error.message)?;
    let engine = local_engine(&root)?;
    let endpoint = Endpoint::of_user()?;
    let remote = Remote::from_env()?;
    let limits = Limits::default();
    limits
        .runtime()
        .map_err(|error| format!("The engine cannot start its runtime: {error}."))?
        .block_on(async {
            let remote = match remote {
                Some(remote) => Some(RemoteListener::bind(remote).await?),
                None => None,
            };
            let direct = DirectListener::from_env(&root).await?;
            serve_configured(&endpoint, engine, limits, remote, direct, settings).await
        })
}

/// Both launch paths leave their start folder, and use the hidden list of the
/// same projects root.
fn local_engine(root: &std::path::Path) -> Result<Arc<Engine>, String> {
    vvorkflow_engine::process::leave_folder();
    // A burst of PTYs starts three threads per shell. A separate glibc
    // arena per worker can retain hundreds of MiB after the workers exit.
    // Apply this to the engine process only, before starting its threads.
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    if std::env::var_os("MALLOC_ARENA_MAX").is_none()
        && !std::env::var("GLIBC_TUNABLES").is_ok_and(|list| {
            list.split(':')
                .any(|v| v.starts_with("glibc.malloc.arena_max="))
        })
    {
        // SAFETY: mallopt takes an integer option and value, no pointers.
        unsafe {
            libc::mallopt(libc::M_ARENA_MAX, 8);
        }
    }
    let engine = Engine::new(root).map_err(|error| error.message)?;
    engine.set_hidden_workspaces(HiddenStore::of_engine(engine.canonical_projects_root()));
    Ok(Arc::new(engine))
}
