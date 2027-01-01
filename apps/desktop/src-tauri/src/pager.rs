//! Pager can read the base engine and the admin connections of open windows.
//! It never takes the stream sink of another view.
use super::{EngineState, Workbenches};
use tauri::{AppHandle, Emitter, Manager, State, Window};
use vvorkflow_protocol::{EngineError, Request};

/// A receiver keeps no router alive. Only the engine ID leaves this task.
/// A deliberate stop of the base must not make a window start it again.
pub fn observe(app: &AppHandle, id: Option<String>, router: &EngineState) {
    let Ok(router) = router else { return };
    let mut changes = router.pager();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while changes.changed().await.is_ok() {
            if id.is_none() && !*changes.borrow_and_update() {
                continue;
            }
            for label in app.windows().keys() {
                let _ = app.emit_to(label.as_str(), "pager-changed", &id);
            }
        }
    });
}

#[tauri::command]
pub fn pager_engines(views: State<'_, Workbenches>) -> Vec<String> {
    views.pager_remotes().into_keys().collect()
}

#[tauri::command]
pub async fn pager_request(
    window: Window,
    views: State<'_, Workbenches>,
    engine: Option<String>,
    request: Request,
) -> Result<serde_json::Value, EngineError> {
    if !views.contains(window.label()) {
        return Err(EngineError::unavailable("The window closed."));
    }
    let router = match engine {
        None => views.base.router()?,
        Some(id) => views.pager_remotes().remove(&id).ok_or_else(|| {
            EngineError::unavailable("The engine is no longer available in Pager.")
        })?,
    };
    router.request_mail(request).await
}
