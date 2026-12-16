use super::Locations;
use semver::Version;
use serde_json::Value;
use std::{fs, path::Path};

const ID: &str = "vvorkflow-mail@vvorkflow";
const ORG_ID: &str = "vvorkflow-mail@vulpes";
const FOLDER: &str = "plugins/vvorkflow-mail";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Plugin {
    command: &'static str,
    // The agent can keep an unregistered cache or lose a version manifest.
    // Registration alone determines which action is available.
    installed: bool,
    version: Option<String>,
    legacy: bool,
    conflict: bool,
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

fn installed_version(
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
    [
        ("claude", ".claude-plugin/plugin.json"),
        ("codex", ".codex-plugin/plugin.json"),
        ("agy", ".antigravity-plugin/plugin.json"),
    ]
    .into_iter()
    .map(|(command, manifest)| {
        let legacy = registered(locations, command, ID);
        let current = if command == "agy" {
            locations.gemini.join("config").join(FOLDER).is_dir()
        } else {
            registered(locations, command, ORG_ID)
        };
        let market = if legacy { "vvorkflow" } else { "vulpes" };
        let version = (current || legacy)
            .then(|| installed_version(locations, command, manifest, market))
            .flatten()
            .map(|v| v.to_string());
        Plugin {
            command,
            installed: current || legacy,
            version,
            legacy,
            conflict: current && legacy,
        }
    })
    .collect()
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
            assert!(p.installed);
            assert!(!p.legacy);
        }
        assert_eq!(plugins[1].version.as_deref(), Some("1.0.0"));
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
        // A registered copy can still be removed when its cache is missing.
        fs::remove_dir_all(dirs.codex.join("plugins/cache")).unwrap();
        let codex = &inventory(&dirs)[1];
        assert!(codex.installed);
        assert!(codex.version.is_none());
    }

    #[test]
    fn distinguish_a_previous_marketplace_a_stale_cache_and_a_direct_install() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().to_owned();
        let dirs = Locations {
            claude: home.join(".claude"),
            codex: home.join(".codex"),
            gemini: home.join(".gemini"),
            home,
        };
        assert!(inventory(&dirs).iter().all(|p| !p.installed));
        for (file, contents) in [
            (
                dirs.codex
                    .join("plugins/cache/vulpes/vvorkflow-mail/1/.codex-plugin/plugin.json"),
                serde_json::json!({"name":"vvorkflow-mail","version":"1.0.0"}),
            ),
            (
                dirs.claude.join("plugins/installed_plugins.json"),
                serde_json::json!({"plugins":{(ID):[{"version":"1.1.0","scope":"user"}]}}),
            ),
            (
                dirs.gemini
                    .join("config/plugins/vvorkflow-mail/.antigravity-plugin/plugin.json"),
                serde_json::json!({"name":"vvorkflow-mail","version":"1.1.3"}),
            ),
        ] {
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, contents.to_string()).unwrap();
        }
        let [claude, codex, agy]: [Plugin; 3] = inventory(&dirs).try_into().ok().unwrap();
        assert!(claude.installed && claude.legacy && !claude.conflict);
        assert_eq!(claude.version.as_deref(), Some("1.1.0"));
        assert!(!codex.installed);
        assert!(codex.version.is_none());
        assert!(agy.installed);
        assert_eq!(agy.version.as_deref(), Some("1.1.3"));
    }
}
