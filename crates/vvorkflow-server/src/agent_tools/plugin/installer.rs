//! The user starts an update in a terminal. Check a clean installation before
//! touching the user's profile. Never trust a package in the open workspace.
use super::{ID, Locations, NAME, ORG_ID, Plugin, catalog, json, manifest, registered, version};
use semver::Version;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

type Result<T> = std::result::Result<T, String>;
const CHECK: &str =
    "Could not verify the installed mail plugin. Check its source and version in the agent.";
const AMBIGUOUS: &str = "The mail plugin is disabled, unrecognized or installed more than once. Check the plugin in your agent before updating.";
fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[derive(Clone, Copy)]
struct Agent<'a> {
    name: &'a str,
    program: &'a Path,
    root: &'a Path,
    dirs: &'a Locations,
    probe: bool,
}

impl Agent<'_> {
    fn cli(&self, args: &[&str]) -> Command {
        let mut cmd = Command::new(self.program);
        cmd.current_dir(self.root)
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_ALLOW_PROTOCOL", "https:ssh")
            .env_remove("VVORKFLOW_CLI")
            .env_remove("VVORKFLOW_MAILBOX_KEY")
            .env_remove("VVORKFLOW_AGENT_TOKEN")
            .env_remove("VVORKFLOW_CODEX_TURN");
        if self.probe {
            let home = &self.dirs.home;
            cmd.env("HOME", home)
                .env("USERPROFILE", home)
                .env("CODEX_HOME", &self.dirs.codex)
                .env("CLAUDE_CONFIG_DIR", &self.dirs.claude)
                .env("XDG_CONFIG_HOME", home.join(".config"))
                .env("XDG_DATA_HOME", home.join(".local/share"))
                .env("XDG_CACHE_HOME", home.join(".cache"))
                .env("APPDATA", home.join("AppData/Roaming"))
                .env("LOCALAPPDATA", home.join("AppData/Local"))
                .stdin(Stdio::null());
        }
        cmd
    }

    fn run(&self, args: &[&str]) -> Result<()> {
        println!("> {} {}", self.name, args.join(" "));
        let status = self.cli(args).status().map_err(message)?;
        if !status.success() {
            return Err(format!(
                "{} could not finish the plugin command ({status}).",
                self.name
            ));
        }
        Ok(())
    }

    fn report(&self, args: &[&str]) -> Result<Value> {
        let out = self.cli(args).output().map_err(message)?;
        if !out.status.success() {
            return Err(format!(
                "Could not read the {} plugin list. Check the CLI version and marketplace.",
                self.name
            ));
        }
        serde_json::from_slice(&out.stdout).map_err(|_| CHECK.into())
    }

    fn marketplace(&self) -> Result<bool> {
        catalog::registered(
            self.name,
            &self.report(&["plugin", "marketplace", "list", "--json"])?,
        )
    }

    fn prepare(&self) -> Result<()> {
        use catalog::{MARKET, REPO};
        if self.name == "agy" {
            let folder = self.root.join("catalog");
            let status = Command::new("git")
                .current_dir(self.root)
                .env("GIT_TERMINAL_PROMPT", "0")
                .env("GIT_ALLOW_PROTOCOL", "https")
                .args([
                    "clone",
                    "--quiet",
                    "--depth",
                    "1",
                    "--single-branch",
                    "--branch",
                    "main",
                    "--no-tags",
                    catalog::URL,
                ])
                .arg(&folder)
                .stdin(Stdio::null())
                .status()
                .map_err(message)?;
            if !status.success() {
                return Err("Cannot fetch the organization marketplace.".into());
            }
            catalog::manifest(&folder)?;
            return self.run(&["plugin", "validate", catalog::AGY_SOURCE, "--strict"]);
        }
        let configured = self.marketplace()?;
        if !configured {
            self.run(&["plugin", "marketplace", "add", REPO])?;
        } else if self.name == "claude" {
            self.run(&["plugin", "marketplace", "update", MARKET])?;
        }
        let markets = self.report(&["plugin", "marketplace", "list", "--json"])?;
        if !catalog::registered(self.name, &markets)? {
            return Err(CHECK.into());
        }
        if self.name == "codex" {
            // Codex marketplace upgrade reinstalls all configured plugins.
            // The separate probe already checked the current public source.
            // Use only plugin add on the verified local git-subdir entry.
            let listing = self.report(&[
                "plugin",
                "list",
                "--marketplace",
                MARKET,
                "--available",
                "--json",
            ])?;
            catalog::listed(&listing).map_err(|reason| {
                if configured {
                    "Cannot verify vvorkflow-mail in the local vulpes catalog. Check its source in Codex. Refreshing the entire marketplace can update other plugins.".to_string()
                } else {
                    reason
                }
            })
        } else {
            // Installed Claude plugins are absent from 'available'. Read the
            // manifest in the location the verified marketplace reports.
            let path = markets
                .as_array()
                .and_then(|entries| entries.iter().find(|m| m["name"] == MARKET))
                .and_then(|m| m["installLocation"].as_str())
                .map(Path::new)
                .filter(|p| p.is_absolute())
                .ok_or(CHECK)?;
            catalog::manifest(path)
        }
    }

    fn install(&self, update: bool, candidate: &Locations) -> Result<()> {
        match self.name {
            "codex" => self.run(&["plugin", "add", ORG_ID]),
            "claude" => self.run(&[
                "plugin",
                if update { "update" } else { "install" },
                ORG_ID,
                "--scope",
                "user",
            ]),
            "agy" if self.probe => self.run(&["plugin", "install", catalog::AGY_SOURCE]),
            // Reuse the exact plugin we just checked. Antigravity accepts a
            // directory, and can replace the installed copy itself.
            _ => {
                let path = candidate.gemini.join("config/plugins").join(NAME);
                self.run(&["plugin", "install", path.to_str().ok_or(CHECK)?])
            }
        }
    }

    // Ask the actual agent. A leftover cache can be newer than the registered
    // plugin, and Claude may also have project or managed installations.
    fn active(&self, expected: Option<&str>) -> Result<Option<Version>> {
        let data = self.report(&["plugin", "list", "--json"])?;
        let installed = if self.name == "codex" {
            &data["installed"]
        } else {
            &data
        };
        let mut current = None;
        for plugin in installed.as_array().ok_or(CHECK)? {
            let id = match self.name {
                "codex" => &plugin["pluginId"],
                "claude" => &plugin["id"],
                _ => &plugin["name"],
            }
            .as_str()
            .ok_or(CHECK)?;
            if id.split('@').next() != Some(NAME) {
                continue;
            }
            if self.name == "claude" && plugin["scope"] != "user" {
                return Err(AMBIGUOUS.into());
            }
            if plugin["enabled"] == false && id == ID && expected == Some(ORG_ID) {
                continue;
            }
            if plugin["enabled"] != true || expected != Some(id) || current.is_some() {
                return Err(AMBIGUOUS.into());
            }
            let number = version(plugin).ok_or(CHECK)?;
            let path = match self.name {
                "codex" => self
                    .dirs
                    .codex
                    .join("plugins/cache")
                    .join(id.split_once('@').ok_or(CHECK)?.1)
                    .join(NAME)
                    .join(number.to_string()),
                "claude" => PathBuf::from(plugin["installPath"].as_str().ok_or(CHECK)?),
                _ => self.dirs.gemini.join("config/plugins").join(NAME),
            };
            if self.probe
                && !path
                    .canonicalize()
                    .map_err(message)?
                    .starts_with(self.dirs.home.canonicalize().map_err(message)?)
            {
                return Err(CHECK.into());
            }
            let data = json(&path.join(manifest(self.name).0)).ok_or(CHECK)?;
            if !path.is_absolute()
                || data["name"] != NAME
                || version(&data).as_ref() != Some(&number)
                || !path.join("skills/vvorkflow-mail/SKILL.md").is_file()
            {
                return Err(CHECK.into());
            }
            current = Some(number);
        }
        if current.is_some() != expected.is_some() {
            return Err(AMBIGUOUS.into());
        }
        Ok(current)
    }
}

impl Agent<'_> {
    fn previous(&self, on: bool) -> Result<()> {
        match self.name {
            "codex" => super::codex::set_legacy_enabled(&self.dirs.codex, on),
            _ => self.run(&[
                "plugin",
                if on { "enable" } else { "disable" },
                ID,
                "--scope",
                "user",
            ]),
        }
    }

    fn remove(&self, id: &str) -> Result<()> {
        if self.name == "codex" {
            self.run(&["plugin", "remove", id])
        } else {
            self.run(&["plugin", "uninstall", id, "--scope", "user", "--keep-data"])
        }
    }

    // A failed installer may leave a partial registration. Remove only the
    // new registration for this user before restoring the working copy.
    fn restore(&self, before: &Version) -> Result<()> {
        if registered(self.dirs, self.name, ORG_ID) {
            self.remove(ORG_ID)?;
        }
        if registered(self.dirs, self.name, ORG_ID) {
            return Err(AMBIGUOUS.into());
        }
        self.previous(true)?;
        if self.active(Some(ID))?.as_ref() != Some(before) {
            return Err(CHECK.into());
        }
        Ok(())
    }

    fn apply(
        &self,
        from: Option<&str>,
        before: Option<&Version>,
        candidate: &Locations,
        number: &Version,
    ) -> Result<()> {
        let target = if self.name == "agy" { NAME } else { ORG_ID };
        let legacy = if from == Some(ID) {
            let current = before.ok_or(CHECK)?;
            self.previous(false)?;
            Some(current)
        } else {
            None
        };
        let result = self
            .install(from == Some(target), candidate)
            .and_then(|()| {
                if self.active(Some(target))?.as_ref() != Some(number) {
                    return Err(CHECK.into());
                }
                Ok(())
            });
        let Some(legacy) = legacy else { return result };
        if let Err(error) = result {
            return match self.restore(legacy) {
                Ok(()) => Err(format!("{error} Restored the previous mail plugin.")),
                Err(_) => Err(format!(
                    "{error} Check the mail plugins in your agent before enabling either one. The previous files were kept."
                )),
            };
        }
        self.remove(ID).map_err(|_| {
            "The new plugin is active. Remove the disabled vvorkflow-mail@vvorkflow plugin in your agent."
        })?;
        if registered(self.dirs, self.name, ID)
            || self.active(Some(target))?.as_ref() != Some(number)
        {
            return Err(CHECK.into());
        }
        Ok(())
    }
}

fn compatible(candidate: &Version, minimum: &str, before: Option<&Version>) -> Result<()> {
    let minimum = Version::parse(minimum).map_err(message)?;
    if candidate.cmp_precedence(&minimum).is_lt()
        || (minimum.pre.is_empty() && !candidate.pre.is_empty())
        || before.is_some_and(|v| candidate.cmp_precedence(v).is_lt())
    {
        return Err(format!(
            "The public plugin is {candidate}. This engine needs at least {minimum}. Kept the current installation."
        ));
    }
    Ok(())
}

pub(super) fn update(dirs: &Locations, program: &Path, plugin: &Plugin) -> Result<()> {
    let name = plugin.command;
    let from = match (name, &plugin.previous, &plugin.installed) {
        ("agy", None, Some(_)) => Some(NAME),
        (_, Some(_), None) => Some(ID),
        (_, None, Some(_)) => Some(ORG_ID),
        (_, None, None) => None,
        _ => return Err(AMBIGUOUS.into()),
    };
    let temp = tempfile::tempdir().map_err(message)?;
    let real = Agent {
        name,
        program,
        root: temp.path(),
        dirs,
        probe: false,
    };
    if name != "agy" {
        real.marketplace()?;
    }
    let before = real.active(from)?;
    if before.as_ref().map(Version::to_string).as_ref()
        != plugin.previous.as_ref().or(plugin.installed.as_ref())
    {
        return Err(AMBIGUOUS.into());
    }

    println!("Checking the public vulpes marketplace in a temporary profile.");
    let home = temp.path().join("home");
    let clean = Locations {
        claude: home.join(".claude"),
        codex: home.join(".codex"),
        gemini: home.join(".gemini"),
        home,
    };
    for dir in [&clean.claude, &clean.codex, &clean.gemini] {
        fs::create_dir_all(dir).map_err(message)?;
    }
    let probe = Agent {
        dirs: &clean,
        probe: true,
        ..real
    };
    probe.prepare()?;
    probe.install(false, &clean)?;
    let target = if name == "agy" { NAME } else { ORG_ID };
    let candidate = probe.active(Some(target))?.ok_or(CHECK)?;
    compatible(&candidate, &plugin.bundled, before.as_ref())?;

    // Two windows can request the same operation. Only serialize the part
    // that can change the real profile. Recheck state after the network calls.
    let folder = match name {
        "codex" => &dirs.codex,
        "claude" => &dirs.claude,
        _ => &dirs.gemini,
    };
    fs::create_dir_all(folder).map_err(message)?;
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(folder.join(".vvorkflow-mail.lock"))
        .map_err(message)?;
    lock.try_lock()
        .map_err(|_| "Another window is updating the mail plugin.")?;
    if name != "agy" {
        real.prepare()?;
    }
    if real.active(from)? != before {
        return Err(AMBIGUOUS.into());
    }
    println!("Installing {NAME} {candidate} for {name}.");
    real.apply(from, before.as_ref(), &clean, &candidate)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_incompatible_public_versions_before_changing_the_user_profile() {
        let version = |s| Version::parse(s).unwrap();
        assert!(compatible(&version("1.2.1"), "1.2.1", Some(&version("1.2.1"))).is_ok());
        assert!(compatible(&version("1.1.2"), "1.2.1", None).is_err());
        assert!(compatible(&version("1.2.2"), "1.2.1", Some(&version("1.2.3"))).is_err());
        assert!(compatible(&version("2.0.0-beta.1"), "1.2.1", None).is_err());
    }
}
