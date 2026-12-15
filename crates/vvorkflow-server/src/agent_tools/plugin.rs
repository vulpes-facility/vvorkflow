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
];

#[derive(serde::Serialize)]
pub struct Plugin {
    command: &'static str,
    installed: Option<String>,
    bundled: String,
    action: Option<String>,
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
fn claude_marketplace(locations: &Locations) -> Option<Value> {
    json(&locations.claude.join("plugins/known_marketplaces.json"))?
        .get("vvorkflow")
        .cloned()
}

fn installed(locations: &Locations, command: &str, manifest: &str) -> Option<Version> {
    match command {
        "codex" => {
            let cache = locations
                .codex
                .join("plugins/cache/vvorkflow/vvorkflow-mail");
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
            let entry = registry["plugins"][ID]
                .as_array()?
                .iter()
                .find(|entry| entry["scope"] == "user")?;
            if let Some(source) = claude_marketplace(locations)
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
            let installed = installed(locations, command, &manifest);
            let action = installed
                .as_ref()
                .is_none_or(|v| v.cmp_precedence(&bundled).is_lt())
                .then(|| format!("vvorkflow/plugin/{command}"));
            Plugin {
                command,
                installed: installed.map(|v| v.to_string()),
                bundled: bundled.to_string(),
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
            "Plugin command failed ({status}). Check the marketplace named vvorkflow before retrying."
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
    if command == "claude"
        && let Some(source) = claude_marketplace(&locations)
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
    if inventory(&locations)
        .into_iter()
        .any(|p| p.command == command && p.action.is_some())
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
