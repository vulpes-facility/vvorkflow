use super::{EngineState, Workbenches};
use tauri::State;
use vvorkflow_protocol::EngineError;
use vvorkflow_server::agent_tools::{self, Inventory};

fn local(engine: &EngineState) -> Result<(), EngineError> {
    if !engine.as_ref().is_ok_and(|router| router.is_local()) {
        return Err(EngineError::failed(
            "User instructions are available on the local engine only.",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn agent_home(
    window: tauri::Window,
    views: State<'_, Workbenches>,
) -> Result<Inventory, EngineError> {
    local(&views.router(window.label()))?;
    crate::blocking::run(agent_tools::inventory).await?
}

#[tauri::command]
pub async fn read_agent_instruction(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    label: String,
) -> Result<String, EngineError> {
    local(&views.router(window.label()))?;
    crate::blocking::run(move || agent_tools::read_instruction(&label)).await?
}

#[tauri::command]
pub async fn pager_hooks(
    window: tauri::Window,
    views: State<'_, Workbenches>,
) -> Result<agent_tools::PagerHooks, EngineError> {
    local(&views.router(window.label()))?;
    Ok(agent_tools::pager_hooks().await)
}

#[tauri::command]
pub async fn claude_status_line(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    enabled: Option<bool>,
) -> Result<agent_tools::StatusLine, EngineError> {
    local(&views.router(window.label()))?;
    let program =
        super::engine_file::program().map_err(|error| EngineError::failed(error.to_string()))?;
    crate::blocking::run(move || {
        if !program.is_file() {
            return Err(EngineError::failed(
                "The local vvorkflow server is unavailable.",
            ));
        }
        agent_tools::status_line(&program, enabled)
    })
    .await?
}

const MAIL_REQUIREMENTS: &[u8] =
    include_bytes!("../../../../crates/vvorkflow-server/mail/compatibility.json");
const CHECK_FAILED: &str = "Could not verify the bundled version of Pager.";

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MailRelease {
    version: semver::Version,
    minimum_engine: std::collections::HashMap<String, semver::Version>,
}

/// Refuses a Pager release that needs a later engine than `engine`, and a
/// release or a command that the check cannot read (`failedPrecondition`).
fn check_release(data: &[u8], command: &str, engine: &str) -> Result<(), EngineError> {
    let unchecked = || EngineError::failed(CHECK_FAILED);
    let release: MailRelease = serde_json::from_slice(data).map_err(|_| unchecked())?;
    let minimum = release.minimum_engine.get(command).ok_or_else(unchecked)?;
    let current = semver::Version::parse(engine).map_err(|_| unchecked())?;
    if current.cmp_precedence(minimum).is_lt() {
        return Err(EngineError::failed(format!(
            "Pager {} requires engine {minimum} or later. Update vvorkflow (current engine {current}).",
            release.version
        )));
    }
    Ok(())
}

#[tauri::command]
pub async fn check_mail_plugin(
    window: tauri::Window,
    views: State<'_, Workbenches>,
    command: String,
) -> Result<(), EngineError> {
    local(&views.router(window.label()))?;
    check_release(
        MAIL_REQUIREMENTS,
        &command,
        vvorkflow_server::ENGINE_VERSION,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const RELEASE: &[u8] = MAIL_REQUIREMENTS;

    #[test]
    fn every_manifest_matches_the_install_check() {
        let release: MailRelease = serde_json::from_slice(RELEASE).unwrap();
        for (command, folder) in [
            ("claude", "claude"),
            ("codex", "codex"),
            ("agy", "antigravity"),
        ] {
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(format!(
                "../../../crates/vvorkflow-server/mail/{folder}.json"
            ));
            let manifest: serde_json::Value =
                serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
            assert_eq!(manifest["version"], release.version.to_string());
            check_release(RELEASE, command, vvorkflow_server::ENGINE_VERSION).unwrap();
        }
    }

    #[test]
    fn check_the_selected_harness_and_semantic_version_before_install() {
        // The minimum engine comes from the release, so that a new minimum
        // changes no test.
        let release: MailRelease = serde_json::from_slice(RELEASE).unwrap();
        for command in ["claude", "codex", "agy"] {
            let minimum = &release.minimum_engine[command];
            check_release(RELEASE, command, &format!("{minimum}+build")).unwrap();
            let earlier = minimum
                .minor
                .checked_sub(1)
                .map(|minor| semver::Version::new(minimum.major, minor, 9).to_string());
            let old = ["0.0.1".to_owned(), format!("{minimum}-rc.1")];
            for old in old.into_iter().chain(earlier) {
                assert!(
                    check_release(RELEASE, command, &old)
                        .unwrap_err()
                        .message
                        .contains(&format!("requires engine {minimum}")),
                    "{old}"
                );
            }
        }
        assert!(check_release(RELEASE, "unknown", "1.0.0").is_err());
        assert!(check_release(b"{}", "agy", "1.0.0").is_err());
        assert!(check_release(RELEASE, "agy", "invalid").is_err());
    }
}
