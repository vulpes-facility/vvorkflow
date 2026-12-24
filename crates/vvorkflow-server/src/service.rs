//! Linux service entry points. Only the CLI talks to the service manager.
mod files;
mod systemd;

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use tokio::time::{Instant, sleep, timeout};
use vvorkflow_engine::{Engine, RealPath, projects_root_from_env};
use vvorkflow_server::{ENGINE_VERSION, Endpoint, Limits, LocalEngine, access, local_engines};

use crate::admin::{check_environment, display, settings_path};
use files::Layout;
use systemd::{Manager, Systemd, Unit, instance};

const USAGE: &str = "Use vvorkflow-server service install|status|uninstall.";
const WAIT: Duration = Duration::from_secs(30);

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(super) fn run(group: &str, args: Vec<OsString>, failure: &mut ExitCode) -> Result<(), String> {
    if group == "service" && (args.is_empty() || args == ["--help"] || args == ["-h"]) {
        println!("{USAGE}");
        return Ok(());
    }
    let daemon = group == "--service";
    if daemon {
        *failure = ExitCode::from(78);
    }
    // SAFETY: geteuid has no preconditions.
    let uid = unsafe { libc::geteuid() };
    if uid == 0 {
        return Err("Run the user service as your login user, without sudo.".into());
    }
    if vvorkflow_server::PROFILE_DIR != "vvorkflow" {
        return Err("The preview profile cannot install or run the service.".into());
    }
    check_environment()?;
    let settings = settings_path()?;
    if daemon {
        if args != ["--app-settings".into(), settings.clone().into_os_string()] {
            return Err(format!(
                "Use --service --app-settings {}",
                settings.display()
            ));
        }
        let endpoint = Endpoint::of_user()?;
        let root = projects_root_from_env().map_err(|e| e.message)?;
        let engine = Arc::new(Engine::new(&root).map_err(|e| e.message)?);
        let limits = Limits::default();
        let runtime = limits.runtime().map_err(error)?;
        let result = runtime.block_on(vvorkflow_server::serve_service(
            &endpoint, engine, limits, settings,
        ));
        // A cancelled manager request may still have a blocking worker.
        runtime.shutdown_background();
        if let Err(message) = &result {
            *failure = if vvorkflow_server::endpoint_busy(message) {
                ExitCode::from(73)
            } else {
                ExitCode::FAILURE
            };
        }
        return result;
    }
    let [command] = args.as_slice() else {
        return Err(USAGE.into());
    };
    let Some(action @ ("install" | "status" | "uninstall")) = command.to_str() else {
        return Err(USAGE.into());
    };
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(error)?
        .block_on(manage(&Systemd, uid, settings, action))
}

struct Profile {
    endpoint: Endpoint,
    settings: PathBuf,
    root: RealPath,
}

impl Profile {
    fn running(&self) -> Result<Vec<LocalEngine>, String> {
        local_engines(&self.endpoint).map_err(error)
    }

    async fn primary(&self) -> Result<(Endpoint, access::State), String> {
        let (endpoint, _, state) =
            access::managed(&self.endpoint, &self.root, &self.settings).await?;
        Ok((endpoint, state))
    }
}

async fn peer(endpoint: &Endpoint) -> Result<u32, String> {
    let socket = timeout(Duration::from_secs(2), endpoint.connect())
        .await
        .map_err(error)?
        .map_err(error)?;
    socket
        .peer_cred()
        .map_err(error)?
        .pid()
        .and_then(|pid| u32::try_from(pid).ok())
        .ok_or_else(|| "Cannot identify the process on the engine socket.".into())
}

async fn owns(unit: &Unit, endpoint: &Endpoint) -> Result<(), String> {
    if unit.pid == 0 || peer(endpoint).await? != unit.pid {
        return Err(format!(
            "{} belongs to a desktop or another process. Check service status and the desktop before continuing.",
            endpoint.name()
        ));
    }
    Ok(())
}

fn listener_ready(state: &access::State) -> Result<(), String> {
    match state.enabled {
        Some(false) if state.address.is_none() && state.problem.is_none() => Ok(()),
        Some(true)
            if !state.retrying
                && state.address.is_some()
                && state.address == state.preferred_address
                && state.problem.is_none() =>
        {
            Ok(())
        }
        _ => Err(state.problem.clone().unwrap_or_else(|| {
            format!(
                "Listener not ready. Saved {:?}, listening {:?}, retrying {}.",
                state.preferred_address, state.address, state.retrying
            )
        })),
    }
}

async fn ready(profile: &Profile, unit: &Unit) -> Result<(), String> {
    if unit.active != "active" {
        return Err(format!("The service is {}.", unit.active));
    }
    let (endpoint, state) = profile.primary().await?;
    if profile.endpoint.name() != endpoint.name() {
        return Err(format!(
            "{} is primary. The service may be draining after a desktop takeover.",
            endpoint.name()
        ));
    }
    owns(unit, &endpoint).await?;
    listener_ready(&state)
}

async fn wait_ready(
    manager: &impl Manager,
    profile: &Profile,
    layout: &Layout,
) -> Result<(), String> {
    let end = Instant::now() + WAIT;
    let mut last = "The service has not answered.".to_string();
    loop {
        let result = tokio::time::timeout_at(end, async {
            layout.check_root(profile.root.as_path())?;
            let unit = manager.unit(ENGINE_VERSION).await?;
            layout.check_loaded(&unit, ENGINE_VERSION)?;
            ready(profile, &unit).await?;
            layout.check_binary(&unit)
        })
        .await;
        match result {
            Ok(Ok(())) => return Ok(()),
            Ok(Err(problem)) => last = problem,
            Err(_) => break,
        }
        if Instant::now() >= end {
            break;
        }
        sleep(Duration::from_millis(250)).await;
    }
    Err(format!(
        "{last} Check service status and the journal. The new engine may already own the profile."
    ))
}

/// Refuse another owner of this release even if it uses another projects
/// root. Only a managed, older primary of this profile can be replaced.
async fn previous(
    manager: &impl Manager,
    profile: &Profile,
    layout: &Layout,
    unit: &Unit,
) -> Result<Option<String>, String> {
    let running = profile.running()?;
    if running.is_empty() {
        if unit.pid != 0 {
            return Err("The service has no matching engine endpoint.".into());
        }
        return Ok(None);
    }
    if running
        .iter()
        .any(|e| e.endpoint.name() == profile.endpoint.name())
    {
        owns(unit, &profile.endpoint).await?;
        layout.check_binary(unit)?;
    }
    let (owner, _) = profile.primary().await?;
    if owner.name() == profile.endpoint.name() {
        return Ok(None);
    }
    let engine = running
        .iter()
        .find(|e| e.endpoint.name() == owner.name())
        .ok_or("The primary changed during installation.")?;
    let version = engine.version().ok_or("Unknown primary version.")?;
    if !files::previous_release(&version) {
        return Err(format!(
            "A newer or incompatible engine owns this profile: {version}."
        ));
    }
    let old = manager.unit(&version).await?;
    owns(&old, &engine.endpoint).await?;
    layout.check_loaded(&old, &version)?;
    Ok(Some(version))
}

async fn install(manager: &impl Manager, profile: &Profile, layout: &Layout) -> Result<(), String> {
    let deb = layout.candidate()?;
    let _lock = layout.lock()?;
    let name = instance(ENGINE_VERSION);
    let unit = manager.unit(ENGINE_VERSION).await?;
    if unit.load != "not-found" {
        layout.check_loaded(&unit, ENGINE_VERSION)?;
    }
    let previous = previous(manager, profile, layout, &unit).await?;
    let mut switch = layout.switch(profile.root.as_path(), previous)?;
    layout.check_enabled(&switch)?;
    layout.prepare(profile.root.as_path(), deb)?;
    layout.save(&switch)?;
    manager.control(&["daemon-reload"]).await?;
    layout.check_loaded(&manager.unit(ENGINE_VERSION).await?, ENGINE_VERSION)?;
    manager.control(&["start", &name]).await?;
    wait_ready(manager, profile, layout).await?;
    switch.phase = files::Phase::Enable;
    layout.save(&switch)?;
    manager.control(&["enable", &name]).await?;
    wait_ready(manager, profile, layout).await?;
    if manager.unit(ENGINE_VERSION).await?.enabled != "enabled" {
        return Err(format!(
            "{name} is not enabled. The previous service was preserved."
        ));
    }
    if let Some(version) = &switch.previous {
        switch.phase = files::Phase::Disable;
        layout.save(&switch)?;
        let old = manager.unit(version).await?;
        layout.check_loaded(&old, version)?;
        manager.control(&["disable", &instance(version)]).await?;
    }
    layout.finish()?;
    println!("{name} is ready and enabled.");
    Ok(())
}

/// A non-forced shutdown reserves the session gate inside the exact local
/// engine. A status file alone cannot exclude a concurrent session start.
async fn uninstall(
    manager: &impl Manager,
    profile: &Profile,
    layout: &Layout,
) -> Result<(), String> {
    let _lock = layout.lock()?;
    let name = instance(ENGINE_VERSION);
    let unit = manager.unit(ENGINE_VERSION).await?;
    if unit.load == "not-found" {
        return Ok(());
    }
    layout.check_loaded(&unit, ENGINE_VERSION)?;
    layout.check_root(profile.root.as_path())?;
    if unit.pid != 0 {
        owns(&unit, &profile.endpoint).await?;
        layout.check_binary(&unit)?;
        let engine = profile
            .running()?
            .into_iter()
            .find(|e| e.endpoint.name() == profile.endpoint.name())
            .ok_or("The service changed. Check its status.")?;
        timeout(Duration::from_secs(10), engine.stop(false))
            .await
            .map_err(error)?
            .map_err(|e| e.message)?;
    } else if unit.active != "inactive" && unit.active != "failed" {
        return Err("The unit is changing. Check its status.".into());
    }
    manager.control(&["disable", &name]).await?;
    layout.remove_override()?;
    manager.control(&["daemon-reload"]).await?;
    println!("Disabled {name}. The shared template, settings, device and trust files remain.");
    Ok(())
}

async fn manage(
    manager: &impl Manager,
    uid: u32,
    settings: PathBuf,
    action: &str,
) -> Result<(), String> {
    let name = instance(ENGINE_VERSION);
    println!("Unit: {name}\nLog: journalctl --user -u {name}");
    systemd::linger(uid).await;
    manager.environment().await?;
    let layout = Layout::new()?;
    let root =
        RealPath::resolve(projects_root_from_env().map_err(|e| e.message)?).map_err(error)?;
    let profile = Profile {
        endpoint: Endpoint::of_user()?,
        settings,
        root,
    };
    match action {
        "install" => install(manager, &profile, &layout).await,
        "uninstall" => uninstall(manager, &profile, &layout).await,
        _ => {
            let unit = manager.unit(ENGINE_VERSION).await?;
            println!(
                "Load: {}  Unit file: {}  Active: {}  MainPID: {}",
                display(&unit.load),
                display(&unit.enabled),
                display(&unit.active),
                unit.pid
            );
            match profile.primary().await {
                Ok((endpoint, state)) => {
                    println!(
                        "Primary: {}  PID: {}",
                        display(endpoint.name()),
                        peer(&endpoint).await?
                    );
                    if endpoint.name() != profile.endpoint.name()
                        || owns(&unit, &endpoint).await.is_err()
                    {
                        println!(
                            "Another engine is primary. A desktop can take over the profile while older service sessions drain. The service does not restart after a clean exit."
                        );
                    }
                    if let Some(reason) = state.problem {
                        println!("Listener: {}", display(&reason));
                    }
                }
                Err(e) => println!("Primary: unknown. {}", display(&e)),
            }
            if unit.load == "not-found" {
                println!("Ready: no. The service is not installed.");
            } else if let Err(e) = layout
                .check_loaded(&unit, ENGINE_VERSION)
                .and_then(|()| layout.check_root(profile.root.as_path()))
            {
                println!("Ready: no. {}", display(&e));
            } else {
                match ready(&profile, &unit)
                    .await
                    .and_then(|()| layout.check_binary(&unit))
                {
                    Ok(()) => println!("Ready: yes"),
                    Err(e) => println!("Ready: no. {}", display(&e)),
                }
            }
            Ok(())
        }
    }
}
