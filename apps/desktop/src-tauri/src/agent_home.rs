use crate::{EngineState, Workbenches};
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
