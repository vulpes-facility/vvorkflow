use super::{EngineState, Workbenches};
use tauri::State;
use vvorkflow_server::agent_tools::{self, Inventory};

fn local(engine: &EngineState) -> Result<(), String> {
    if !engine.as_ref().is_ok_and(|router| router.is_local()) {
        return Err("User instructions are available on the local engine only.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn agent_home(
    window: tauri::Window,
    views: State<'_, Workbenches>,
) -> Result<Inventory, String> {
    local(&views.router(window.label()))?;
    tauri::async_runtime::spawn_blocking(agent_tools::inventory)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_agent_instruction(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    label: String,
) -> Result<String, String> {
    local(&views.router(window.label()))?;
    tauri::async_runtime::spawn_blocking(move || agent_tools::read_instruction(&label))
        .await
        .map_err(|error| error.to_string())?
}

// Native installers follow main, which can be newer than the desktop app.
// Read only version data. The command and marketplace stay fixed in the app.
const MAIL_REQUIREMENTS: &str = "https://raw.githubusercontent.com/vulpes-facility/vvorkflow/main/plugins/vvorkflow-mail/compatibility.json";
const CHECK_FAILED: &str =
    "Could not verify mail plugin compatibility. Check your connection and retry.";

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MailRelease {
    version: semver::Version,
    minimum_engine: std::collections::HashMap<String, semver::Version>,
}

fn check_release(data: &[u8], command: &str, engine: &str) -> Result<(), String> {
    let release: MailRelease = serde_json::from_slice(data).map_err(|_| CHECK_FAILED)?;
    let minimum = release.minimum_engine.get(command).ok_or(CHECK_FAILED)?;
    let current = semver::Version::parse(engine).map_err(|_| CHECK_FAILED)?;
    if current.cmp_precedence(minimum).is_lt() {
        return Err(format!(
            "Mail plugin {} requires engine {minimum} or later. Update vvorkflow (current engine {current}).",
            release.version
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn check_mail_plugin(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    command: String,
) -> Result<(), String> {
    local(&views.router(window.label()))?;
    // The updater normally installs this provider, but development builds
    // and apps without an updater key can reach this command first.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::ClientConfig::builder();
    }
    let mut response = reqwest::Client::builder()
        .build()
        .map_err(|_| CHECK_FAILED)?
        .get(MAIL_REQUIREMENTS)
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| CHECK_FAILED)?;
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| CHECK_FAILED)? {
        if data.len() + chunk.len() > 8192 {
            return Err(CHECK_FAILED.into());
        }
        data.extend_from_slice(&chunk);
    }
    check_release(&data, &command, vvorkflow_server::ENGINE_VERSION)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RELEASE: &[u8] = include_bytes!("../../../../plugins/vvorkflow-mail/compatibility.json");

    #[test]
    fn every_manifest_matches_the_install_check() {
        let release: MailRelease = serde_json::from_slice(RELEASE).unwrap();
        for (command, folder) in [
            ("claude", "claude"),
            ("codex", "codex"),
            ("agy", "antigravity"),
        ] {
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(format!(
                "../../../plugins/vvorkflow-mail/.{folder}-plugin/plugin.json"
            ));
            let manifest: serde_json::Value =
                serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
            assert_eq!(manifest["version"], release.version.to_string());
            check_release(RELEASE, command, vvorkflow_server::ENGINE_VERSION).unwrap();
        }
    }

    #[test]
    fn check_the_selected_harness_and_semantic_version_before_install() {
        check_release(RELEASE, "claude", "0.14.0").unwrap();
        check_release(RELEASE, "codex", "0.14.0").unwrap();
        check_release(RELEASE, "agy", "0.15.0+build").unwrap();
        for old in ["0.9.0", "0.14.9", "0.15.0-rc.1"] {
            assert!(
                check_release(RELEASE, "agy", old)
                    .unwrap_err()
                    .contains("requires engine 0.15.0")
            );
        }
        assert!(check_release(RELEASE, "unknown", "1.0.0").is_err());
        assert!(check_release(b"{}", "agy", "1.0.0").is_err());
        assert!(check_release(RELEASE, "agy", "invalid").is_err());
    }
}
