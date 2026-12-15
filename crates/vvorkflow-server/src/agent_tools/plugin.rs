use super::Locations;
use semver::Version;
use serde_json::Value;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};

const ID: &str = "vvorkflow-mail@vvorkflow";
const ORG_ID: &str = "vvorkflow-mail@vulpes";
const FOLDER: &str = "plugins/vvorkflow-mail";

macro_rules! asset {
    ($path:literal) => {
        ($path, include_bytes!(concat!("../../../../", $path)))
    };
}

// Ship the reviewed marketplace with the executable. Never install from the
// current workspace, which can have its own manifest and hooks.
const FILES: &[(&str, &[u8])] = &[
    asset!(".agents/plugins/marketplace.json"),
    asset!(".claude-plugin/marketplace.json"),
    asset!("plugins/vvorkflow-mail/.antigravity-plugin/plugin.json"),
    asset!("plugins/vvorkflow-mail/.claude-plugin/plugin.json"),
    asset!("plugins/vvorkflow-mail/.codex-plugin/plugin.json"),
    asset!("plugins/vvorkflow-mail/assets/icon.png"),
    asset!("plugins/vvorkflow-mail/hooks.json"),
    asset!("plugins/vvorkflow-mail/monitors/monitors.json"),
    asset!("plugins/vvorkflow-mail/skills/vvorkflow-mail/SKILL.md"),
    asset!("plugins/vvorkflow-mail/skills/vvorkflow-mail/agents/openai.yaml"),
];

#[derive(serde::Serialize)]
pub struct Plugin {
    command: &'static str,
    installed: Option<String>,
    bundled: String,
    action: Option<String>,
    marketplace: Option<&'static str>,
}

fn json(path: &Path) -> Option<Value> {
    if fs::metadata(path).ok()?.len() > 4 * 1024 * 1024 {
        return None;
    }
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn version(manifest: &Value) -> Option<Version> {
    Version::parse(manifest["version"].as_str()?).ok()
}

// Claude reads local directory plugins in place. Its installation record can
// still carry the version from when the user first installed the plugin.
fn claude_marketplace(locations: &Locations, market: &str) -> Option<Value> {
    json(&locations.claude.join("plugins/known_marketplaces.json"))?
        .get(market)
        .cloned()
}

fn installed(
    locations: &Locations,
    command: &str,
    manifest: &str,
    market: &str,
) -> Option<Version> {
    match command {
        "codex" => {
            let cache = locations
                .codex
                .join("plugins/cache")
                .join(market)
                .join("vvorkflow-mail");
            fs::read_dir(cache)
                .ok()?
                .flatten()
                .filter_map(|entry| {
                    let data = json(&entry.path().join(manifest))?;
                    if data["name"] != "vvorkflow-mail" {
                        return None;
                    }
                    version(&data)
                })
                .max()
        }
        "claude" => {
            let registry = json(&locations.claude.join("plugins/installed_plugins.json"))?;
            let entry = registry["plugins"][format!("vvorkflow-mail@{market}")]
                .as_array()?
                .iter()
                .find(|entry| entry["scope"] == "user")?;
            if let Some(source) = claude_marketplace(locations, market)
                && source["source"]["source"] == "directory"
                && let Some(path) = source["installLocation"].as_str()
                && Path::new(path).is_absolute()
                && let Some(data) = json(&Path::new(path).join(FOLDER).join(manifest))
                && data["name"] == "vvorkflow-mail"
            {
                return version(&data);
            }
            version(entry)
        }
        "agy" => version(&json(
            &locations.gemini.join("config").join(FOLDER).join(manifest),
        )?),
        _ => None,
    }
}

// Check registration before using cache directories. A removed marketplace
// can leave old versions behind. Never enable a second copy to repair one.
fn registered(locations: &Locations, command: &str, id: &str) -> bool {
    match command {
        "codex" => {
            let config = locations.codex.join("config.toml");
            fs::read_to_string(config)
                .ok()
                .and_then(|text| toml::from_str::<toml::Table>(&text).ok())
                .is_some_and(|cfg| cfg.get("plugins").and_then(|p| p.get(id)).is_some())
        }
        "claude" => {
            json(&locations.claude.join("plugins/installed_plugins.json")).is_some_and(|data| {
                data["plugins"][id]
                    .as_array()
                    .is_some_and(|entries| entries.iter().any(|e| e["scope"] == "user"))
            })
        }
        _ => false,
    }
}

pub(super) fn inventory(locations: &Locations) -> Vec<Plugin> {
    ["claude", "codex", "agy"]
        .into_iter()
        .map(|command| {
            let agent = if command == "agy" {
                "antigravity"
            } else {
                command
            };
            let manifest = format!(".{agent}-plugin/plugin.json");
            let bytes = FILES
                .iter()
                .find(|(name, _)| *name == format!("{FOLDER}/{manifest}"))
                .unwrap()
                .1;
            let bundled = version(&serde_json::from_slice(bytes).expect("mail plugin manifest"))
                .expect("mail plugin version");
            let local = installed(locations, command, &manifest, "vvorkflow");
            let public = (command != "agy")
                .then(|| installed(locations, command, &manifest, "vulpes"))
                .flatten();
            let sources = (
                registered(locations, command, ID),
                registered(locations, command, ORG_ID),
            );
            let (installed, marketplace) = match sources {
                (true, true) => (None, Some("both")),
                (false, true) => (public, Some("vulpes")),
                (true, false) => (local, Some("vvorkflow")),
                _ if public.is_some() && local.is_some() => (None, Some("both")),
                _ if public.is_some() => (public, Some("vulpes")),
                _ => (local, None),
            };
            let action = (marketplace != Some("both")
                && installed
                    .as_ref()
                    .is_none_or(|v| v.cmp_precedence(&bundled).is_lt()))
            .then(|| format!("vvorkflow/plugin/{command}"));
            Plugin {
                command,
                installed: installed.map(|v| v.to_string()),
                bundled: bundled.to_string(),
                marketplace,
                action,
            }
        })
        .collect()
}

fn stage(root: &Path) -> std::io::Result<()> {
    for (relative, bytes) in FILES {
        let file = root.join(relative);
        let dir = file.parent().unwrap();
        fs::create_dir_all(dir)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        temp.write_all(bytes)?;
        temp.persist(file)?;
    }
    Ok(())
}

fn run(program: &Path, root: &Path, args: &[&str]) -> Result<(), String> {
    println!("> {} {}", program.display(), args.join(" "));
    let status = Command::new(program)
        .current_dir(root)
        .args(args)
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!(
            "Plugin command failed ({status}). Check your plugin marketplace before retrying."
        ));
    }
    Ok(())
}

pub fn install(command: &str) -> Result<(), String> {
    let locations = Locations::user()?;
    let plugin = inventory(&locations)
        .into_iter()
        .find(|p| p.command == command)
        .ok_or("Unknown agent.")?;
    if plugin.marketplace == Some("both") {
        return Err("Keep one vvorkflow-mail installation in your agent before updating.".into());
    }
    if plugin.action.is_none() {
        println!("The installed plugin is current or newer.");
        return Ok(());
    }
    let program = vvorkflow_engine::detected_agents()
        .into_iter()
        .find(|p| p.command == command)
        .and_then(|p| p.path)
        .map(PathBuf::from)
        .ok_or("Agent not found. Refresh agent paths.")?;
    let root = dirs::data_local_dir()
        .ok_or("Cannot find the local data folder.")?
        .join("vvorkflow/mail-marketplace")
        .join(command);
    if plugin.marketplace == Some("vulpes") {
        // Run the agent outside the workspace. Keep its existing marketplace.
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        if command == "codex" {
            run(
                &program,
                &root,
                &["plugin", "marketplace", "upgrade", "vulpes"],
            )?;
            run(&program, &root, &["plugin", "add", ORG_ID])?;
        } else {
            run(
                &program,
                &root,
                &["plugin", "marketplace", "update", "vulpes"],
            )?;
            run(
                &program,
                &root,
                &["plugin", "update", ORG_ID, "--scope", "user"],
            )?;
        }
        return verify(&locations, command);
    }
    if command == "claude"
        && let Some(source) = claude_marketplace(&locations, "vvorkflow")
        && !source["installLocation"].as_str().is_some_and(|path| {
            fs::canonicalize(path).is_ok_and(|p| fs::canonicalize(&root).is_ok_and(|r| p == r))
        })
    {
        return Err("Claude Code has a different vvorkflow marketplace. Update that source in Claude Code. No settings were changed.".into());
    }
    stage(&root).map_err(|e| e.to_string())?;
    let invoke = |args: &[&str]| run(&program, &root, args);
    match command {
        "agy" => invoke(&["plugin", "install", "./plugins/vvorkflow-mail"])?,
        "codex" | "claude" => {
            invoke(&["plugin", "marketplace", "add", "./"])?;
            if command == "codex" {
                invoke(&["plugin", "add", ID])?;
            } else {
                let operation = if plugin.installed.is_some() {
                    "update"
                } else {
                    "install"
                };
                invoke(&["plugin", operation, ID, "--scope", "user"])?;
            }
        }
        _ => unreachable!(),
    }
    verify(&locations, command)
}

fn verify(locations: &Locations, command: &str) -> Result<(), String> {
    if inventory(locations)
        .into_iter()
        .any(|p| p.command == command && (p.action.is_some() || p.installed.is_none()))
    {
        return Err("The agent finished but the bundled version could not be verified. Check the plugin in your agent.".into());
    }
    println!("Review the mail hooks and start a new agent session.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserve_public_installs_and_do_not_activate_a_second_copy() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().to_owned();
        let dirs = Locations {
            claude: home.join(".claude"),
            codex: home.join(".codex"),
            gemini: home.join(".gemini"),
            home,
        };
        stage(&dirs.home).unwrap();
        assert!(
            dirs.home
                .join(FOLDER)
                .join("skills/vvorkflow-mail/agents/openai.yaml")
                .is_file()
        );
        let config = dirs.codex.join("config.toml");
        for (path, data) in [
            (
                config.clone(),
                format!(
                    r#"[plugins."{ORG_ID}"]
enabled=true"#
                ),
            ),
            (
                dirs.codex
                    .join("plugins/cache/vulpes/vvorkflow-mail/1/.codex-plugin/plugin.json"),
                serde_json::json!({"name":"vvorkflow-mail","version":"1.0.0"}).to_string(),
            ),
            (
                dirs.codex
                    .join("plugins/cache/vvorkflow/vvorkflow-mail/2/.codex-plugin/plugin.json"),
                serde_json::json!({"name":"vvorkflow-mail","version":"99.0.0"}).to_string(),
            ),
            (
                dirs.claude.join("plugins/installed_plugins.json"),
                serde_json::json!({"plugins":{(ORG_ID):[{"scope":"user","version":"1.1.1"}]}})
                    .to_string(),
            ),
        ] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, data).unwrap();
        }
        let plugins = inventory(&dirs);
        for p in &plugins[..2] {
            assert_eq!(p.marketplace, Some("vulpes"));
            assert!(p.action.is_some());
        }
        assert_eq!(plugins[1].installed.as_deref(), Some("1.0.0"));
        fs::write(
            config,
            format!(
                r#"[plugins."{ID}"]
enabled=true
[plugins."{ORG_ID}"]
enabled=true"#
            ),
        )
        .unwrap();
        let plugins = inventory(&dirs);
        assert_eq!(plugins[1].marketplace, Some("both"));
        assert!(plugins[1].action.is_none());
    }

    #[test]
    fn compare_each_agents_own_manifest_and_never_downgrade() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().to_owned();
        let dirs = Locations {
            claude: home.join(".claude"),
            codex: home.join(".codex"),
            gemini: home.join(".gemini"),
            home,
        };
        let first = inventory(&dirs);
        assert!(
            first
                .iter()
                .all(|p| p.installed.is_none() && p.action.is_some())
        );
        stage(&dirs.gemini.join("config")).unwrap();
        for (file, contents) in [
            (
                dirs.codex
                    .join("plugins/cache/vvorkflow/vvorkflow-mail/1/.codex-plugin/plugin.json"),
                serde_json::json!({"name":"vvorkflow-mail","version":"1.0.0"}),
            ),
            (
                dirs.claude.join("plugins/installed_plugins.json"),
                serde_json::json!({"plugins":{(ID):[{"version":"99.1.0","scope":"user"}]}}),
            ),
        ] {
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, contents.to_string()).unwrap();
        }
        let [claude, codex, agy]: [Plugin; 3] = inventory(&dirs).try_into().ok().unwrap();
        assert!(claude.action.is_none());
        assert_eq!(codex.action.as_deref(), Some("vvorkflow/plugin/codex"));
        assert_eq!(agy.installed.as_deref(), Some(agy.bundled.as_str()));
        assert!(agy.action.is_none());
    }
}
