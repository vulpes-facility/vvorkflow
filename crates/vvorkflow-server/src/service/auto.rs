//! The user timer calls the same signed installer as a manual apply. Only
//! the manager adapter knows how to schedule a job on this host.
use super::{ENGINE_VERSION, Layout, Manager, Profile, display, error, systemd, update};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{self, Read};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use vvorkflow_protocol::locks::lock;

pub(super) const DEBIAN: &str =
    "Debian packages require manual installation. Run vvorkflow-server update apply.";

pub(super) async fn eligible(
    manager: &impl Manager,
    profile: &Profile,
    layout: &Layout,
    resume: bool,
) -> Result<(), String> {
    layout.archive_only()?;
    layout.check_root(profile.root.as_path())?;
    manager.environment().await?;
    let unit = manager.unit(ENGINE_VERSION).await?;
    layout.check_loaded(&unit, ENGINE_VERSION)?;
    // A failed link change can leave the previous service disabled. Only
    // the signed pending release can resume the switch in that case.
    if !resume && unit.enabled != "enabled" {
        return Err("Run service install to enable the selected engine first.".into());
    }
    Ok(())
}

pub(super) async fn on(
    manager: &impl Manager,
    profile: &Profile,
    layout: &Layout,
) -> Result<(), String> {
    let _lock = layout.lock()?;
    eligible(manager, profile, layout, false).await?;
    layout.schedule_files(true)?;
    manager.enable_schedule(layout).await?;
    println!("Automatic updates: on. The timer checks daily.");
    Ok(())
}

pub(super) async fn off(manager: &impl Manager, layout: &Layout) -> Result<(), String> {
    let _lock = layout.lock()?;
    manager.disable_schedule(layout).await?;
    println!("Automatic updates: off.");
    Ok(())
}

pub(super) async fn unlink(manager: &impl Manager, layout: &Layout) -> Result<(), String> {
    if layout.selected_archive()? {
        manager.disable_schedule(layout).await?;
    }
    layout.unlink_command()
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub(super) enum Outcome {
    Started,
    Busy,
    SetupFailed,
    VerificationFailed,
    CompatibilityCheckFailed,
    InstallationFailed,
    Current,
    Updated,
}

impl Outcome {
    // Persist only a bounded category. Detailed errors belong in the journal.
    fn message(&self) -> &'static str {
        match self {
            Self::Started => "started",
            Self::Busy => "skipped because another operation holds the installation lock",
            Self::SetupFailed => "could not prepare the service",
            Self::VerificationFailed => "could not download or verify the release",
            Self::CompatibilityCheckFailed => {
                "release or running engine compatibility check failed"
            }
            Self::InstallationFailed => "installation or service switch failed",
            Self::Current => "up to date",
            Self::Updated => "updated",
        }
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Attempt {
    started: i64,
    finished: Option<i64>,
    version: String,
    pub target: Option<String>,
    pub result: Outcome,
}

const RECORD: &str = "engine-auto-update.json";

impl Attempt {
    pub(super) fn start() -> Self {
        Self {
            started: OffsetDateTime::now_utc().unix_timestamp(),
            finished: None,
            version: ENGINE_VERSION.into(),
            target: None,
            result: Outcome::Started,
        }
    }

    fn load(layout: &Layout, uid: u32) -> Result<Option<Self>, String> {
        let file = match File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(layout.data.join(RECORD))
        {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(error(e)),
        };
        let meta = file.metadata().map_err(error)?;
        if !meta.is_file() || meta.uid() != uid || meta.mode() & 0o077 != 0 || meta.len() > 4096 {
            return Err("Expected a private automatic update record for this user.".into());
        }
        serde_json::from_reader(file.take(4096))
            .map(Some)
            .map_err(error)
    }
}

pub(super) async fn tick(
    manager: &impl Manager,
    profile: &Profile,
    layout: &Layout,
    uid: u32,
) -> Result<(), String> {
    layout.archive_only()?;
    if !layout.schedule_files(false)? {
        return Err("Automatic updates are off.".into());
    }
    let schedule = manager.schedule(layout).await?;
    if !schedule.enabled || !schedule.active || !schedule.running {
        return Err("Only the enabled user timer can start an automatic update.".into());
    }
    let mut check = Attempt::start();
    layout.persist(&layout.data.join(RECORD), &check)?;
    check.result = Outcome::SetupFailed;
    let result = match layout.try_lock() {
        Ok(Some(lock)) => {
            update::execute(manager, profile, layout, uid, Some(lock), Some(&mut check)).await
        }
        Ok(None) => {
            check.result = Outcome::Busy;
            Ok(())
        }
        Err(e) => Err(e),
    };
    check.finished = Some(OffsetDateTime::now_utc().unix_timestamp());
    layout.persist(&layout.data.join(RECORD), &check)?;
    println!("Automatic update: {}.", check.result.message());
    result
}

fn when(seconds: i64) -> Result<String, String> {
    OffsetDateTime::from_unix_timestamp(seconds)
        .map_err(error)?
        .format(&Rfc3339)
        .map_err(error)
}

pub(super) async fn status(
    manager: &impl Manager,
    layout: &Layout,
    uid: u32,
) -> Result<(), String> {
    let mut running = false;
    match layout.archive_only() {
        Err(reason) => println!("Automatic updates: off. {}", display(&reason)),
        Ok(()) if !layout.schedule_files(false)? => println!("Automatic updates: off."),
        Ok(()) => {
            let state = manager.schedule(layout).await?;
            running = state.running;
            let mode = if state.enabled && state.active {
                "on"
            } else {
                "off"
            };
            println!(
                "Automatic updates: {mode}. Timer enabled: {}. Active: {}.",
                state.enabled, state.active
            );
        }
    }
    println!("Log: journalctl --user -u {}", systemd::UPDATER);
    if let Some(last) = Attempt::load(layout, uid)? {
        println!(
            "Last check: {}. Engine: {}. Target: {}.",
            when(last.started)?,
            display(&last.version),
            display(last.target.as_deref().unwrap_or("unknown"))
        );
        if let Some(end) = last.finished {
            println!(
                "Finished: {}. Result: {}.",
                when(end)?,
                last.result.message()
            );
        } else if running {
            println!("Result: running.");
        } else {
            println!("Result: interrupted.");
        }
    } else {
        println!("Last check: never.");
    }
    Ok(())
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::service::{
        Unit,
        systemd::{Schedule, TIMER, UPDATER},
    };
    use std::cell::Cell;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use vvorkflow_engine::RealPath;
    use vvorkflow_server::Endpoint;

    pub struct Host {
        enabled: Cell<bool>,
        pub layout: Layout,
        pub profile: Profile,
        pub uid: u32,
        _home: tempfile::TempDir,
        _runtime: tempfile::TempDir,
    }

    impl Manager for Host {
        async fn control(&self, args: &[&str]) -> Result<String, String> {
            match args {
                ["daemon-reload"] => {}
                ["show", TIMER, "--property=ActiveState"] => return Ok("ActiveState=active".into()),
                ["stop", TIMER] => self.enabled.set(false),
                ["enable", "--now", TIMER] => self.enabled.set(true),
                ["disable", "--now", TIMER] => self.enabled.set(false),
                _ => panic!("unexpected service change: {args:?}"),
            }
            Ok(String::new())
        }

        async fn environment(&self) -> Result<(), String> {
            Ok(())
        }

        async fn schedule(&self, layout: &Layout) -> Result<Schedule, String> {
            if layout.unit_path(&format!("{TIMER}.d")).exists() {
                return Err("Unexpected timer override.".into());
            }
            let enabled = self.enabled.get();
            Ok(Schedule {
                enabled,
                active: enabled,
                running: enabled,
            })
        }

        async fn unit(&self, _: &str) -> Result<Unit, String> {
            Ok(Unit {
                fragment: self
                    .layout
                    .unit_path("vvorkflow-engine@.service")
                    .display()
                    .to_string(),
                load: "loaded".into(),
                enabled: "enabled".into(),
                ..Default::default()
            })
        }
    }

    impl Host {
        pub fn new() -> Self {
            let exe = std::env::current_exe().unwrap();
            let home = tempfile::tempdir_in(exe.parent().unwrap()).unwrap();
            let runtime = tempfile::tempdir().unwrap();
            fs::set_permissions(runtime.path(), fs::Permissions::from_mode(0o700)).unwrap();
            let root = home.path();
            let profile = Profile {
                endpoint: Endpoint::in_folder(runtime.path().join("run")),
                settings: root.join("settings.json"),
                root: RealPath::resolve(root).unwrap(),
            };
            let layout = Layout::under(root.into(), root.into());
            let binary = layout.binary(ENGINE_VERSION, false);
            fs::create_dir_all(binary.parent().unwrap()).unwrap();
            fs::hard_link(exe, binary).unwrap();
            layout.prepare(root, false).unwrap();
            layout.link_command(ENGINE_VERSION, false).unwrap();
            Self {
                enabled: Cell::new(false),
                layout,
                profile,
                uid: fs::metadata(root).unwrap().uid(),
                _home: home,
                _runtime: runtime,
            }
        }
    }

    #[tokio::test]
    async fn opt_in_contention_and_retired_service_removal() {
        let host = Host::new();
        let layout = &host.layout;
        assert!(!layout.schedule_files(false).unwrap());
        assert!(tick(&host, &host.profile, layout, host.uid).await.is_err());
        for _ in 0..2 {
            on(&host, &host.profile, layout).await.unwrap();
            assert!(host.enabled.get());
        }
        let lock = lock(&layout);
        tick(&host, &host.profile, layout, host.uid).await.unwrap();
        let record = Attempt::load(layout, host.uid).unwrap().unwrap();
        assert_eq!(record.result, Outcome::Busy);
        assert!(record.finished.is_some());
        assert!(Attempt::load(layout, host.uid + 1).is_err());
        assert!(!layout.data.join("engine-update.json").exists());
        drop(lock);
        layout.link_command("999.0.0", false).unwrap();
        unlink(&host, layout).await.unwrap();
        assert!(host.enabled.get());
        assert!(on(&host, &host.profile, layout).await.is_err());
        layout.link_command(ENGINE_VERSION, false).unwrap();
        unlink(&host, layout).await.unwrap();
        assert!(!host.enabled.get());
        assert!(layout.binary(ENGINE_VERSION, false).exists());
        off(&host, layout).await.unwrap();
    }

    #[test]
    fn scheduled_times_use_utc() {
        assert_eq!(when(0).unwrap(), "1970-01-01T00:00:00Z");
    }

    #[tokio::test]
    async fn disable_or_uninstall_even_after_an_edit_or_missing_fragment() {
        for change in ["timer", "override", "missing service", "missing timer"] {
            for uninstall in [false, true] {
                let host = Host::new();
                let layout = &host.layout;
                on(&host, &host.profile, layout).await.unwrap();
                let timer = layout.unit_path(TIMER);
                let wants = layout.unit_path("timers.target.wants").join(TIMER);
                match change {
                    "timer" => fs::write(&timer, "edited").unwrap(),
                    "override" => {
                        let dir = layout.unit_path(&format!("{TIMER}.d"));
                        fs::create_dir(&dir).unwrap();
                        fs::write(dir.join("override.conf"), "[Timer]\nAccuracySec=1min").unwrap();
                    }
                    "missing service" => fs::remove_file(layout.unit_path(UPDATER)).unwrap(),
                    _ => {
                        fs::create_dir_all(wants.parent().unwrap()).unwrap();
                        std::os::unix::fs::symlink(&timer, &wants).unwrap();
                        fs::remove_file(&timer).unwrap();
                    }
                }
                assert!(tick(&host, &host.profile, layout, host.uid).await.is_err());
                if uninstall {
                    unlink(&host, layout).await.unwrap();
                    assert!(!layout.selected_archive().unwrap());
                } else {
                    off(&host, layout).await.unwrap();
                    assert!(layout.selected_archive().unwrap());
                }
                assert!(!host.enabled.get());
                assert!(fs::symlink_metadata(wants).is_err());
                if change == "timer" {
                    assert_eq!(fs::read_to_string(timer).unwrap(), "edited");
                }
            }
        }
    }

    #[tokio::test]
    async fn preserve_edits_and_refuse_packaged_instances() {
        let host = Host::new();
        let layout = &host.layout;
        let path = layout.unit_path(TIMER);
        fs::write(&path, "local customization").unwrap();
        assert!(on(&host, &host.profile, layout).await.is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "local customization");
        assert!(!layout.unit_path(UPDATER).exists());
        fs::remove_file(path).unwrap();
        layout.prepare(host.profile.root.as_path(), true).unwrap();
        assert_eq!(on(&host, &host.profile, layout).await.unwrap_err(), DEBIAN);
        assert!(!host.enabled.get());
    }
}
