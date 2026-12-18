use super::{Locations, bundle};
use semver::Version;
use serde_json::Value;
use std::{fs, path::Path};

const ID: &str = "vvorkflow-mail@vvorkflow";
const ORG_ID: &str = "vvorkflow-mail@vulpes";
const FOLDER: &str = "plugins/vvorkflow-mail";

#[derive(serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Plugin {
    pub(super) command: &'static str,
    // The agent can keep an unregistered cache or lose a version manifest.
    // Registration alone determines which action is available.
    pub(super) installed: bool,
    pub(super) version: Option<String>,
    pub(super) bundled: bool,
    reference: &'static str,
    #[serde(skip)]
    pub(super) market: Option<String>,
    legacy: bool,
    pub(super) conflict: bool,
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
pub(super) fn claude_marketplace(locations: &Locations, market: &str) -> Option<Value> {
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

fn markets(dirs: &Locations, command: &str) -> Vec<String> {
    let mut ids = Vec::new();
    let mut add = |id: &str| {
        if let Some(name) = id.strip_prefix("vvorkflow-mail@")
            && (id == ID
                || id == ORG_ID
                || name.strip_prefix("vvorkflow-ide-").is_some_and(|v| {
                    !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit() || b == b'-')
                }))
        {
            ids.push(name.to_owned());
        }
    };
    if command == "codex" {
        if let Ok(text) = fs::read_to_string(dirs.codex.join("config.toml"))
            && let Ok(config) = text.parse::<toml_edit::DocumentMut>()
            && let Some(table) = config.get("plugins").and_then(|t| t.as_table_like())
        {
            for (id, _) in table.iter() {
                add(id);
            }
        }
    } else if command == "claude"
        && let Some(registry) = json(&dirs.claude.join("plugins/installed_plugins.json"))
        && let Some(table) = registry["plugins"].as_object()
    {
        let settings = json(&dirs.claude.join("settings.json")).unwrap_or_default();
        for (id, rows) in table {
            if rows
                .as_array()
                .is_some_and(|items| items.iter().any(|r| r["scope"] == "user"))
                && settings["enabledPlugins"][id] != false
            {
                add(id);
            }
        }
    }
    ids.sort_by_key(|name| name != "vvorkflow");
    ids
}

fn bundled(dirs: &Locations, command: &str, market: Option<&str>) -> bool {
    if command == "agy" {
        return bundle::matches_payload(&dirs.gemini.join("config").join(FOLDER));
    }
    let name = bundle::market();
    if market != Some(&name) {
        return false;
    }
    let root = bundle::location(dirs);
    if !bundle::matches_files(&root, &bundle::catalog()) {
        return false;
    }
    if command == "claude" {
        return claude_marketplace(dirs, &name).is_some_and(|v| {
            v["source"]["source"] == "directory"
                && v["installLocation"].as_str().map(Path::new) == Some(root.as_path())
        });
    }
    let Ok(text) = fs::read_to_string(dirs.codex.join("config.toml")) else {
        return false;
    };
    let Ok(config) = text.parse::<toml_edit::DocumentMut>() else {
        return false;
    };
    let Some(source) = config.get("marketplaces").and_then(|item| item.get(&name)) else {
        return false;
    };
    source.get("source_type").and_then(|v| v.as_str()) == Some("local")
        && source.get("source").and_then(|v| v.as_str()).map(Path::new) == Some(root.as_path())
        && bundle::matches_payload(
            &dirs
                .codex
                .join("plugins/cache")
                .join(name)
                .join("vvorkflow-mail")
                .join(bundle::MAIL_VERSION),
        )
}

pub(super) fn inventory(locations: &Locations) -> Vec<Plugin> {
    [
        ("claude", ".claude-plugin/plugin.json"),
        ("codex", ".codex-plugin/plugin.json"),
        ("agy", ".antigravity-plugin/plugin.json"),
    ]
    .into_iter()
    .map(|(command, manifest)| {
        let ids = markets(locations, command);
        let market = ids.first().cloned();
        let installed = market.is_some()
            || (command == "agy" && locations.gemini.join("config").join(FOLDER).is_dir());
        let version = installed
            .then(|| {
                installed_version(
                    locations,
                    command,
                    manifest,
                    market.as_deref().unwrap_or_default(),
                )
            })
            .flatten()
            .map(|v| v.to_string());
        let conflict = ids.len() > 1;
        Plugin {
            command,
            installed,
            legacy: market.as_deref() == Some("vvorkflow"),
            conflict,
            bundled: !conflict
                && version.as_deref() == Some(bundle::MAIL_VERSION)
                && bundled(locations, command, market.as_deref()),
            version,
            reference: bundle::MAIL_VERSION,
            market,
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
