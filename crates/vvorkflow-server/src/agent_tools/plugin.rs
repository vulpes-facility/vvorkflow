mod catalog;
mod codex;
mod installer;

use super::Locations;
use semver::Version;
use serde_json::Value;
use std::{fs, io, path::Path};

const ID: &str = "vvorkflow-mail@vvorkflow";
const ORG_ID: &str = "vvorkflow-mail@vulpes";
const FOLDER: &str = "plugins/vvorkflow-mail";
const NAME: &str = "vvorkflow-mail";

// These are minimum versions for the shipped engine. The public catalog
// decides where a plugin can come from, including after an app upgrade.
fn manifest(command: &str) -> (&'static str, &'static str) {
    macro_rules! metadata {
        ($folder:literal) => {{
            (
                concat!($folder, "/plugin.json"),
                include_str!(concat!(
                    "../../../../plugins/vvorkflow-mail/",
                    $folder,
                    "/plugin.json"
                )),
            )
        }};
    }
    match command {
        "codex" => metadata!(".codex-plugin"),
        "claude" => metadata!(".claude-plugin"),
        "agy" => metadata!(".antigravity-plugin"),
        _ => unreachable!(),
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    command: &'static str,
    installed: Option<String>,
    bundled: String,
    can_install: bool,
    conflict: bool,
    // Keep the previous registration only for verification and rollback.
    #[serde(skip)]
    previous: Option<String>,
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
                .and_then(|text| text.parse::<toml_edit::DocumentMut>().ok())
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
            let (manifest, bytes) = manifest(command);
            let bundled = version(&serde_json::from_str(bytes).expect("mail manifest"))
                .expect("mail plugin version");
            let legacy = registered(locations, command, ID);
            let public = registered(locations, command, ORG_ID);
            let current = (command == "agy" || public)
                .then(|| installed(locations, command, manifest, "vulpes"))
                .flatten();
            let previous = legacy
                .then(|| installed(locations, command, manifest, "vvorkflow"))
                .flatten();
            let conflict = public && legacy;
            let can_install = !conflict
                && (!public || current.is_some())
                && (!legacy || previous.is_some())
                && current
                    .as_ref()
                    .is_none_or(|v| v.cmp_precedence(&bundled).is_lt())
                && previous
                    .as_ref()
                    .is_none_or(|v| !v.cmp_precedence(&bundled).is_gt());
            Plugin {
                command,
                installed: current.map(|v| v.to_string()),
                bundled: bundled.to_string(),
                can_install,
                conflict,
                previous: previous.map(|v| v.to_string()),
            }
        })
        .collect()
}

fn install_one(locations: &Locations, command: &str) -> Result<(), String> {
    let plugin = inventory(locations)
        .into_iter()
        .find(|p| p.command == command)
        .ok_or("Unknown agent.")?;
    if plugin.conflict {
        return Err("Keep one vvorkflow-mail installation in your agent before updating.".into());
    }
    if !plugin.can_install {
        if plugin.installed.is_none() {
            return Err("Check the existing mail plugin in your agent before installing.".into());
        }
        println!("The installed plugin is current or newer.");
        return Ok(());
    }
    let program = super::program(command).ok_or("Agent not found. Refresh agent paths.")?;
    installer::update(locations, &program, &plugin)?;
    println!("Review the mail hooks and start a new agent session.");
    Ok(())
}

fn selection(input: &str, count: usize) -> Option<Vec<usize>> {
    if input.trim().eq_ignore_ascii_case("all") {
        return Some((0..count).collect());
    }
    let mut selected = Vec::new();
    for entry in input.split_whitespace() {
        let index = entry.parse::<usize>().ok()?.checked_sub(1)?;
        if index >= count || selected.contains(&index) {
            return None;
        }
        selected.push(index);
    }
    Some(selected)
}

/// Start one local terminal for the eligible agents. An existing single-agent
/// invocation still works for older clients and the release checks.
pub fn install(command: &str) -> Result<(), String> {
    let locations = Locations::user()?;
    let Some(targets) = vvorkflow_engine::plugin_setup_targets(command) else {
        return install_one(&locations, command);
    };
    let detected = vvorkflow_engine::detected_agents();
    let choices: Vec<_> = inventory(&locations)
        .into_iter()
        .filter(|p| {
            p.can_install
                && targets.contains(&p.command)
                && detected
                    .iter()
                    .any(|a| a.command == p.command && a.path.is_some())
        })
        .collect();
    if choices.is_empty() {
        println!("No detected agents need the mail plugin. Refresh Agents to check again.");
        return Ok(());
    }
    println!("vvorkflow-mail from the vulpes marketplace");
    for (i, plugin) in choices.iter().enumerate() {
        let name = match plugin.command {
            "claude" => "Claude Code",
            "agy" => "Antigravity",
            _ => "Codex",
        };
        let action = if plugin.previous.is_some() {
            "Install (replaces the previous registration after verification)"
        } else if plugin.installed.is_some() {
            "Update"
        } else {
            "Install"
        };
        println!("  {}. {name}    {action}", i + 1);
    }
    let selected = loop {
        println!("Enter numbers separated by spaces, or all. Press Enter alone to cancel.");
        let mut input = String::new();
        io::stdin()
            .read_line(&mut input)
            .map_err(|e| e.to_string())?;
        if let Some(list) = selection(&input, choices.len()) {
            break list;
        }
        println!("Choose each listed number at most once.");
    };
    if selected.is_empty() {
        println!("Installation cancelled.");
        return Ok(());
    }
    let mut failed = Vec::new();
    for i in selected {
        let name = choices[i].command;
        println!("Checking {name}.");
        if let Err(error) = install_one(&locations, name) {
            eprintln!("{name}: {error}");
            failed.push(name);
        } else {
            println!("{name} is ready.");
        }
    }
    if failed.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "Could not install the mail plugin for {}.",
            failed.join(", ")
        ))
    }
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
            assert!(p.installed.is_some());
            assert!(p.can_install);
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
        assert!(plugins[1].conflict);
        assert!(!plugins[1].can_install);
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
        assert!(first.iter().all(|p| p.installed.is_none() && p.can_install));
        let (agy, data) = manifest("agy");
        let path = dirs.gemini.join("config").join(FOLDER).join(agy);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, data).unwrap();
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
        assert!(!claude.can_install);
        assert!(claude.installed.is_none());
        assert!(codex.can_install);
        assert!(codex.installed.is_none());
        assert_eq!(agy.installed.as_deref(), Some(agy.bundled.as_str()));
        assert!(!agy.can_install);

        // A cached copy alone must not count as an installation. Neither
        // does a registered plugin from the previous marketplace.
        fs::write(
            dirs.codex.join("config.toml"),
            format!(
                r#"[plugins."{ID}"]
enabled = true"#
            ),
        )
        .unwrap();
        let inventory = serde_json::to_value(inventory(&dirs)).unwrap();
        assert_eq!(
            inventory[1],
            serde_json::json!({
                "command": "codex",
                "installed": null,
                "bundled": codex.bundled,
                "canInstall": true,
                "conflict": false
            })
        );
    }
}
