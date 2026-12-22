use super::codex::{Error, Server};
use serde_json::{Value, json};
use std::{path::Path, time::Duration};
use tokio::time::timeout;

type Result<T> = std::result::Result<T, Error>;

// Return only a fixed status. The reply includes private command lines and paths.
#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PagerHooks {
    Approved,
    Unapproved,
    Disabled,
    Incomplete,
    Unavailable,
    Timeout,
    NoProgram,
}

const EVENTS: [&str; 7] = [
    "sessionStart",
    "userPromptSubmit",
    "permissionRequest",
    "postToolUse",
    "stop",
    "interrupt",
    "sessionEnd",
];

fn pager_status(reply: &Value) -> PagerHooks {
    use PagerHooks::*;
    let Some(data) = reply["data"].as_array() else {
        return Unavailable;
    };
    let [entry] = data.as_slice() else {
        return Unavailable;
    };
    let Some(hooks) = entry["hooks"].as_array() else {
        return Unavailable;
    };
    let id = format!("{}@{}", super::bundle::NAME, super::bundle::market());
    let mut seen = [false; EVENTS.len()];
    let mut status = Approved;
    for hook in hooks.iter().filter(|h| h["pluginId"] == id) {
        let Some(i) = EVENTS.iter().position(|name| hook["eventName"] == *name) else {
            return Incomplete;
        };
        if seen[i] {
            return Incomplete;
        }
        seen[i] = true;
        // Codex reports "modified" when a hook changed after its approval.
        // `/hooks` asks for a new approval in that case too.
        match (hook["enabled"].as_bool(), hook["trustStatus"].as_str()) {
            (Some(false), _) => return Disabled,
            (Some(true), Some("trusted")) => (),
            (Some(true), Some("untrusted" | "modified")) => status = Unapproved,
            _ => return Unavailable,
        }
    }
    if seen.contains(&false) {
        Incomplete
    } else {
        status
    }
}

// Restrict the inspection to the same verified bundle and its approval records.
// Codex may update every Git marketplace it sees even before the first RPC.
fn snapshot(dirs: &super::Locations) -> Option<tempfile::TempDir> {
    use super::{bundle, plugin};
    use std::fs;
    use toml_edit::{DocumentMut, value};
    let source = dirs.codex.join("config.toml");
    let text = fs::read_to_string(&source).ok()?;
    if !plugin::inventory(dirs)
        .iter()
        .any(|p| p.command == "codex" && p.bundled)
    {
        return None;
    }
    let config = text.parse::<DocumentMut>().ok()?;
    let mut copy = DocumentMut::new();
    let market = bundle::market();
    let id = format!("{}@{market}", bundle::NAME);
    copy["plugins"][&id]["enabled"] = value(true);
    for key in ["plugins", "hooks"] {
        if let Some(setting) = config
            .get("features")
            .and_then(|features| features.get(key))
        {
            copy["features"][key] = value(setting.as_bool()?);
        }
    }
    if let Some(state) = config.get("hooks").and_then(|hooks| hooks.get("state")) {
        let prefix = format!("{id}:");
        for (key, entry) in state
            .as_table_like()?
            .iter()
            .filter(|(k, _)| k.starts_with(&prefix))
        {
            // Preserve Codex state fields, including disabled hooks. Do not infer
            // approval by hashing a command or reuse another plugin's trust.
            copy["hooks"]["state"][key] = entry.clone();
        }
    }
    let home = tempfile::tempdir().ok()?;
    let target = home
        .path()
        .join("plugins/cache")
        .join(market)
        .join(bundle::NAME)
        .join(bundle::MAIL_VERSION);
    bundle::publish(&target, &bundle::payload()).ok()?;
    fs::write(home.path().join("config.toml"), copy.to_string()).ok()?;
    if fs::read_to_string(source).ok()? != text {
        return None;
    }
    Some(home)
}

async fn check_pager(path: &Path, home: &Path) -> Result<PagerHooks> {
    let mut command = super::background(path);
    command
        .arg("app-server")
        .env("CODEX_HOME", home)
        .current_dir(home);
    let mut server = Server::start(command, true).await?;
    let result = server.request("hooks/list", json!({"cwds":[home]})).await;
    server.close().await;
    result.map(|reply| pager_status(&reply))
}

pub async fn pager_hooks() -> PagerHooks {
    let Ok((path, home)) = tokio::task::spawn_blocking(|| {
        (
            super::program("codex"),
            super::Locations::user()
                .ok()
                .and_then(|dirs| snapshot(&dirs)),
        )
    })
    .await
    else {
        return PagerHooks::Unavailable;
    };
    let Some(path) = path else {
        return PagerHooks::NoProgram;
    };
    let Some(home) = home else {
        return PagerHooks::Unavailable;
    };
    let status = match timeout(Duration::from_secs(8), check_pager(&path, home.path())).await {
        Ok(Ok(status)) => status,
        Ok(Err(_)) => PagerHooks::Unavailable,
        Err(_) => PagerHooks::Timeout,
    };
    discard(home);
    status
}

// Codex exits without waiting for the `git ls-remote` that refreshes its
// plugin catalog. On Windows, that process keeps a folder of the copy in use
// for a moment, so retry the removal instead of leaving the copy behind.
fn discard(home: tempfile::TempDir) {
    let path = home.path().to_owned();
    if home.close().is_ok() {
        return;
    }
    std::thread::spawn(move || {
        for _ in 0..30 {
            std::thread::sleep(Duration::from_secs(1));
            if std::fs::remove_dir_all(&path).is_ok() || !path.exists() {
                return;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::bundle;
    use super::*;

    #[test]
    fn require_all_seven_enabled_trusted_hooks_for_the_active_pager() {
        use PagerHooks::*;
        let hooks: Vec<_> = EVENTS
            .iter()
            .map(|event| {
                json!({
                    "pluginId":format!("vpager@{}",bundle::market()),
                    "eventName":event,"enabled":true,"trustStatus":"trusted"
                })
            })
            .collect();
        let mut reply = json!({"data":[{"hooks":hooks}]});
        let original = reply["data"][0]["hooks"][0].clone();
        reply["data"][0]["hooks"]
            .as_array_mut()
            .unwrap()
            .push(json!({"pluginId":"another@other","trustStatus":"untrusted"}));
        assert_eq!(pager_status(&reply), Approved);
        for (field, value, expected) in [
            ("trustStatus", json!("untrusted"), Unapproved),
            ("trustStatus", json!("modified"), Unapproved),
            ("trustStatus", Value::Null, Unavailable),
            ("enabled", json!(false), Disabled),
            ("eventName", json!("sessionEnd"), Incomplete),
            ("pluginId", json!("vvorkflow-mail@vulpes"), Incomplete),
            ("pluginId", json!("vpager@vvorkflow-ide-0"), Incomplete),
        ] {
            reply["data"][0]["hooks"][0] = original.clone();
            reply["data"][0]["hooks"][0][field] = value;
            assert_eq!(pager_status(&reply), expected);
        }
        assert_eq!(pager_status(&json!({})), Unavailable);
    }

    fn fixture(home: &Path) -> super::super::Locations {
        let dirs = super::super::Locations {
            home: home.to_owned(),
            claude: home.join(".claude"),
            gemini: home.join(".gemini"),
            codex: home.join(".codex"),
        };
        let root = bundle::location(&dirs);
        bundle::publish(&root, &bundle::catalog()).unwrap();
        std::fs::create_dir_all(&dirs.codex).unwrap();
        bundle::codex(&dirs, &root, None, true).unwrap();
        dirs
    }

    #[test]
    fn snapshot_excludes_other_plugins_and_settings() {
        let home = tempfile::tempdir().unwrap();
        let dirs = fixture(home.path());
        let path = dirs.codex.join("config.toml");
        let before = format!(
            "{}\n[plugins.\"other@elsewhere\"]\nenabled=true\n[hooks.state.\"other@elsewhere:key\"]\nenabled=false\n[hooks.state.\"vpager@{}:key\"]\nenabled=false\n[features]\nhooks=false\n",
            std::fs::read_to_string(&path).unwrap(),
            bundle::market()
        );
        std::fs::write(&path, &before).unwrap();
        let copy = snapshot(&dirs).unwrap();
        let text = std::fs::read_to_string(copy.path().join("config.toml")).unwrap();
        assert!(!text.contains("other@") && !text.contains("marketplaces"));
        let config = text.parse::<toml_edit::DocumentMut>().unwrap();
        assert_eq!(config["features"]["hooks"].as_bool(), Some(false));
        assert_eq!(
            config["hooks"]["state"][&format!("vpager@{}:key", bundle::market())]["enabled"]
                .as_bool(),
            Some(false)
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
    }

    #[tokio::test]
    #[ignore = "requires an installed Codex CLI"]
    async fn installed_codex_reports_the_same_pager_state_in_an_isolated_copy() {
        let home = tempfile::tempdir().unwrap();
        let dirs = fixture(home.path());
        // Resolve Codex like the engine, so that a Windows .cmd shim is covered.
        let path = crate::agent_tools::program("codex")
            .expect("Codex CLI not found on PATH or in the standard install folders");
        let original = std::fs::read(dirs.codex.join("config.toml")).unwrap();
        let copy = snapshot(&dirs).unwrap();
        for profile in [&dirs.codex, copy.path()] {
            let status = timeout(Duration::from_secs(10), check_pager(&path, profile))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(status, PagerHooks::Unapproved);
        }
        assert_eq!(
            std::fs::read(dirs.codex.join("config.toml")).unwrap(),
            original
        );
        assert!(snapshot(&dirs).is_some());
    }
}
