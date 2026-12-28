//! The service manager of the current login user.
use super::error;
use std::time::Duration;
use tokio::process::Command;
use tokio::time::timeout;

pub(super) fn instance(version: &str) -> String {
    format!("vvorkflow-engine@{version}.service")
}

#[derive(Debug, Default)]
pub(super) struct Unit {
    pub pid: u32,
    pub active: String,
    pub enabled: String,
    pub fragment: String,
    pub overrides: String,
    pub load: String,
}

fn field<'a>(output: &'a str, key: &str) -> Option<&'a str> {
    output
        .lines()
        .filter_map(|line| line.split_once('='))
        .find(|(name, _)| *name == key)
        .map(|(_, value)| value)
}

fn config_home(home: &str, config: Option<&str>) -> std::path::PathBuf {
    match config.filter(|value| !value.is_empty()) {
        Some(path) => path.into(),
        None => std::path::Path::new(home).join(".config"),
    }
}

pub(super) const TIMER: &str = "vvorkflow-engine-update.timer";
pub(super) const UPDATER: &str = "vvorkflow-engine-update.service";

#[derive(Default, Debug)]
pub(super) struct Schedule {
    pub enabled: bool,
    pub active: bool,
    pub running: bool,
}

pub(super) trait Manager {
    async fn control(&self, args: &[&str]) -> Result<String, String>;

    async fn unit(&self, version: &str) -> Result<Unit, String> {
        let text = self
            .control(&[
                "show",
                &instance(version),
                "--property=MainPID,ActiveState,UnitFileState,FragmentPath,DropInPaths,LoadState",
            ])
            .await?;
        let value = |key| field(&text, key).unwrap_or("").to_owned();
        Ok(Unit {
            pid: value("MainPID").parse().map_err(error)?,
            active: value("ActiveState"),
            enabled: value("UnitFileState"),
            fragment: value("FragmentPath"),
            overrides: value("DropInPaths"),
            load: value("LoadState"),
        })
    }

    /// Check the manager's view as well as the installed files. A different
    /// fragment or a unit override can select an unrelated executable.
    async fn schedule(&self, layout: &super::Layout) -> Result<Schedule, String> {
        let mut schedule = Schedule::default();
        for name in [UPDATER, TIMER] {
            let text = self.control(&["show", name,
                "--property=ActiveState,UnitFileState,FragmentPath,DropInPaths,LoadState,NeedDaemonReload"]).await?;
            if field(&text, "LoadState") != Some("loaded")
                || field(&text, "FragmentPath").map(std::path::Path::new)
                    != Some(layout.unit_path(name).as_path())
                || field(&text, "NeedDaemonReload") != Some("no")
                || field(&text, "DropInPaths")
                    .unwrap_or("")
                    .split_whitespace()
                    .any(|path| {
                        let dir = std::path::Path::new(path)
                            .parent()
                            .and_then(std::path::Path::file_name);
                        !matches!(dir.and_then(|s| s.to_str()), Some("service.d" | "timer.d"))
                    })
            {
                return Err(format!(
                    "Unexpected update unit. Inspect systemctl --user cat {name}."
                ));
            }
            if name == TIMER {
                schedule.enabled = field(&text, "UnitFileState") == Some("enabled");
                schedule.active = field(&text, "ActiveState") == Some("active");
            } else {
                schedule.running = field(&text, "ActiveState") == Some("activating");
            }
        }
        Ok(schedule)
    }

    async fn enable_schedule(&self, layout: &super::Layout) -> Result<(), String> {
        self.control(&["daemon-reload"]).await?;
        self.schedule(layout).await?;
        self.control(&["enable", "--now", TIMER]).await?;
        let state = self.schedule(layout).await?;
        if !state.enabled || !state.active {
            return Err("The update timer is not enabled and active.".into());
        }
        Ok(())
    }

    async fn disable_schedule(&self, layout: &super::Layout) -> Result<(), String> {
        // Disabling must still work after a local edit or an override.
        // Only enabling and running require the known unit contents.
        if layout.unit_path(TIMER).try_exists().map_err(error)? {
            self.control(&["disable", "--now", TIMER]).await?;
        } else if layout.timer_link()? {
            // systemctl disable refuses a deleted fragment, even when the
            // manager has the timer in memory and its wants link remains.
            let state = self
                .control(&["show", TIMER, "--property=ActiveState"])
                .await?;
            if field(&state, "ActiveState") != Some("inactive") {
                self.control(&["stop", TIMER]).await?;
            }
            layout.remove_timer_link()?;
            self.control(&["daemon-reload"]).await?;
        }
        Ok(())
    }

    async fn environment(&self) -> Result<(), String> {
        let env = self.control(&["show-environment"]).await.map_err(|e| {
            format!("Cannot reach systemd --user. Check your login and user bus. {e}")
        })?;
        for key in ["HOME", "XDG_RUNTIME_DIR", "TMPDIR"] {
            let shell = std::env::var(key).ok();
            if shell.as_deref() != field(&env, key)
                || (key != "TMPDIR" && shell.as_ref().is_some_and(|s| !s.starts_with('/')))
            {
                return Err(format!(
                    "{key} differs between the shell and systemd --user or is not absolute. Use the same profile."
                ));
            }
        }
        let home = field(&env, "HOME").ok_or("Missing HOME in systemd --user.")?;
        let config = config_home(home, field(&env, "XDG_CONFIG_HOME"));
        if !config.is_absolute()
            || config != config_home(home, std::env::var("XDG_CONFIG_HOME").ok().as_deref())
        {
            return Err("XDG_CONFIG_HOME differs between the shell and systemd --user or is not absolute. Use the same profile.".into());
        }
        Ok(())
    }
}

pub(super) struct Systemd;

pub(super) async fn run(program: &str, args: &[&str]) -> Result<String, String> {
    let output = timeout(
        Duration::from_secs(15),
        Command::from(vvorkflow_engine::process::helper(program))
            .args(args)
            .env("LC_ALL", "C")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| format!("{program} did not answer in time."))?
    .map_err(error)?;
    if !output.status.success() {
        return Err(format!(
            "{program} {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    String::from_utf8(output.stdout).map_err(error)
}

impl Manager for Systemd {
    async fn control(&self, args: &[&str]) -> Result<String, String> {
        let mut options = vec!["--user", "--no-pager", "--no-ask-password"];
        options.extend_from_slice(args);
        run("/usr/bin/systemctl", &options).await
    }
}

pub(super) async fn linger(uid: u32) {
    match run(
        "/usr/bin/loginctl",
        &[
            "show-user",
            &uid.to_string(),
            "--property=Linger",
            "--value",
        ],
    )
    .await
    {
        Ok(text) if text.trim() == "yes" => println!("Linger: yes"),
        Ok(text) if text.trim() == "no" => println!(
            "Linger: no. To keep the service after logout, run loginctl enable-linger. If refused, ask an administrator to enable linger for your account."
        ),
        _ => println!("Linger: unknown. Check loginctl show-user {uid} --property=Linger."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_explicit_default_and_an_unset_config_home_match() {
        let default = config_home("/home/test", None);
        assert_eq!(
            default,
            config_home("/home/test", Some("/home/test/.config"))
        );
        assert_eq!(default, config_home("/home/test", Some("")));
        assert_ne!(default, config_home("/home/test", Some("/other")));
    }

    struct Fake(Result<&'static str, &'static str>);
    impl Manager for Fake {
        async fn control(&self, _args: &[&str]) -> Result<String, String> {
            self.0.map(str::to_string).map_err(str::to_string)
        }
    }

    #[tokio::test]
    async fn an_unavailable_bus_and_a_different_home_are_distinct() {
        let no_bus = Fake(Err("unavailable")).environment().await.unwrap_err();
        assert!(no_bus.contains("user bus"));
        let other = Fake(Ok("HOME=/another-account\n"))
            .environment()
            .await
            .unwrap_err();
        assert!(other.contains("HOME"));
    }

    #[tokio::test]
    async fn a_missing_process_id_is_not_a_stopped_unit() {
        assert!(Fake(Ok("ActiveState=active")).unit("1.0.0").await.is_err());
        let unit = Fake(Ok(
            "MainPID=42\nActiveState=active\nUnitFileState=disabled\n",
        ))
        .unit("1.0.0")
        .await
        .unwrap();
        assert_eq!(unit.pid, 42);
        assert_eq!(unit.enabled, "disabled");
        assert_eq!(unit.active, "active");
    }
}
