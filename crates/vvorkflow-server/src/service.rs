//! Linux service entry points. Only the CLI talks to the service manager.
mod auto;
mod files;
mod systemd;
mod update;

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use tokio::time::{Instant, sleep, timeout};
use vvorkflow_engine::{RealPath, projects_root_from_env};
use vvorkflow_server::{ENGINE_VERSION, Endpoint, Limits, LocalEngine, access, local_engines};

use crate::admin::{check_environment, display, settings_path};
use files::Layout;
use systemd::{Manager, Systemd, Unit, instance};

const USAGE: &str = "Use vvorkflow-server service install|status|uninstall or vvorkflow-server update check|apply or vvorkflow-server update auto on|off|status.";
const WAIT: Duration = Duration::from_secs(30);

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(super) fn run(group: &str, args: Vec<OsString>, failure: &mut ExitCode) -> Result<(), String> {
    if group != "--service" && (args.is_empty() || args == ["--help"] || args == ["-h"]) {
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
        let engine = crate::local_engine(&root)?;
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
    let words: Vec<_> = args.iter().map(|arg| arg.to_str().unwrap_or("")).collect();
    let action = match (group, words.as_slice()) {
        ("service", [action @ ("install" | "status" | "uninstall")])
        | ("update", [action @ ("check" | "apply")]) => *action,
        ("update", ["auto", "on"]) => "auto on",
        ("update", ["auto", "off"]) => "auto off",
        ("update", ["auto", "status"]) => "auto status",
        ("update", ["auto", "run"]) => "auto run",
        _ => return Err(USAGE.into()),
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
    probe: &impl AsyncFn() -> Result<(), String>,
    wait: Duration,
) -> Result<(), String> {
    let end = Instant::now() + wait;
    let mut last = "The service has not answered.".to_string();
    loop {
        let result = tokio::time::timeout_at(end, probe()).await;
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
    install_locked(manager, profile, layout, deb).await
}

async fn install_locked(
    manager: &impl Manager,
    profile: &Profile,
    layout: &Layout,
    deb: bool,
) -> Result<(), String> {
    let unit = manager.unit(ENGINE_VERSION).await?;
    if unit.load != "not-found" {
        layout.check_loaded(&unit, ENGINE_VERSION)?;
    }
    let previous = previous(manager, profile, layout, &unit).await?;
    let switch = layout.switch(profile.root.as_path(), previous)?;
    layout.check_enabled(&switch)?;
    layout.check_command()?;
    layout.prepare(profile.root.as_path(), deb)?;
    switch_service(manager, layout, switch, deb, WAIT, async || {
        layout.check_root(profile.root.as_path())?;
        let unit = manager.unit(ENGINE_VERSION).await?;
        layout.check_loaded(&unit, ENGINE_VERSION)?;
        ready(profile, &unit).await?;
        layout.check_binary(&unit)
    })
    .await
}

async fn switch_service(
    manager: &impl Manager,
    layout: &Layout,
    mut switch: files::Switch,
    deb: bool,
    wait: Duration,
    probe: impl AsyncFn() -> Result<(), String>,
) -> Result<(), String> {
    let name = instance(ENGINE_VERSION);
    layout.save(&switch)?;
    manager.control(&["daemon-reload"]).await?;
    layout.check_loaded(&manager.unit(ENGINE_VERSION).await?, ENGINE_VERSION)?;
    manager.control(&["start", &name]).await?;
    wait_ready(&probe, wait).await?;
    switch.phase = files::Phase::Enable;
    layout.save(&switch)?;
    manager.control(&["enable", &name]).await?;
    wait_ready(&probe, wait).await?;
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
    if deb {
        manager.disable_schedule(layout).await?;
    }
    layout.link_command(ENGINE_VERSION, deb)?;
    layout.finish()?;
    println!("{name} is ready and enabled.");
    layout.show_path_hint();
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
        layout.cancel_switch()?;
        return auto::unlink(manager, layout).await;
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
    layout.cancel_switch()?;
    manager.control(&["disable", &name]).await?;
    layout.remove_override()?;
    manager.control(&["daemon-reload"]).await?;
    println!("Disabled {name}. The shared template, settings, device and trust files remain.");
    auto::unlink(manager, layout).await
}

async fn manage(
    manager: &impl Manager,
    uid: u32,
    settings: PathBuf,
    action: &str,
) -> Result<(), String> {
    let layout = Layout::new()?;
    match action {
        "auto status" => return auto::status(manager, &layout, uid).await,
        "auto off" => return auto::off(manager, &layout).await,
        _ => {}
    }
    let root =
        RealPath::resolve(projects_root_from_env().map_err(|e| e.message)?).map_err(error)?;
    let profile = Profile {
        endpoint: Endpoint::of_user()?,
        settings,
        root,
    };
    if action == "auto on" {
        return auto::on(manager, &profile, &layout).await;
    }
    if action == "auto run" {
        return auto::tick(manager, &profile, &layout, uid).await;
    }
    if matches!(action, "check" | "apply") {
        return update::run(manager, &profile, &layout, uid, action == "apply").await;
    }
    let name = instance(ENGINE_VERSION);
    println!("Unit: {name}\nLog: journalctl --user -u {name}");
    if action == "status" {
        layout.show_path_hint();
    }
    systemd::linger(uid).await;
    manager.environment().await?;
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
                    let owner = peer(&endpoint).await.ok();
                    println!(
                        "Primary: {}  PID: {}",
                        display(endpoint.name()),
                        owner.map_or_else(|| "unknown".to_owned(), |pid| pid.to_string())
                    );
                    if endpoint.name() != profile.endpoint.name()
                        || owner.is_some_and(|pid| pid != unit.pid)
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    struct Fake {
        events: RefCell<Vec<String>>,
        fragment: String,
    }

    impl Manager for Fake {
        async fn control(&self, args: &[&str]) -> Result<String, String> {
            self.events.borrow_mut().push(args.join(" "));
            Ok(String::new())
        }

        async fn unit(&self, version: &str) -> Result<Unit, String> {
            self.events
                .borrow_mut()
                .push(format!("inspect {}", instance(version)));
            Ok(Unit {
                fragment: self.fragment.clone(),
                load: "loaded".into(),
                enabled: "enabled".into(),
                ..Default::default()
            })
        }
    }

    #[tokio::test]
    async fn only_two_ready_checks_allow_disabling_the_previous_instance() {
        let folder = tempfile::tempdir().unwrap();
        let home = folder.path();
        let layout = Layout::under(home.into(), home.into());
        let _lock = layout.lock().unwrap();
        layout.prepare(home, false).unwrap();
        let command = home.join(".local/bin/vvorkflow-server");
        let earlier = layout.binary("0.0.1", false);
        layout.link_command("0.0.1", false).unwrap();
        let new = instance(ENGINE_VERSION);
        let old = instance("0.0.1");
        let manager = Fake {
            events: RefCell::default(),
            fragment: home
                .join("systemd/user/vvorkflow-engine@.service")
                .display()
                .to_string(),
        };
        for fail_at in [1, 2, 0] {
            let switch = layout.switch(home, Some("0.0.1".into())).unwrap();
            let checks = Cell::new(0);
            let result = switch_service(
                &manager,
                &layout,
                switch,
                false,
                Duration::ZERO,
                async || {
                    assert_eq!(std::fs::read_link(&command).unwrap(), earlier);
                    checks.set(checks.get() + 1);
                    manager.events.borrow_mut().push("probe".into());
                    if checks.get() == fail_at {
                        Err("not ready".into())
                    } else {
                        Ok(())
                    }
                },
            )
            .await;
            assert_eq!(result.is_ok(), fail_at == 0);
            let expected_command = if fail_at == 0 {
                layout.binary(ENGINE_VERSION, false)
            } else {
                earlier.clone()
            };
            assert_eq!(std::fs::read_link(&command).unwrap(), expected_command);
            let mut expected = vec![
                "daemon-reload".to_owned(),
                format!("inspect {new}"),
                format!("start {new}"),
                "probe".into(),
            ];
            if fail_at != 1 {
                expected.extend([format!("enable {new}"), "probe".into()]);
            }
            if fail_at == 0 {
                expected.extend([
                    format!("inspect {new}"),
                    format!("inspect {old}"),
                    format!("disable {old}"),
                ]);
            }
            assert_eq!(manager.events.take(), expected);
        }
    }
}
