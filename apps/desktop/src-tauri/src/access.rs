//! Pairing stays in the native app. The UI sees the comparison code, never
//! a device key. One pending operation is tied to one view and attempt ID.
use super::engines::Engines;
use serde::Deserialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, Window, ipc::Channel};
use tokio::sync::oneshot;
use vvorkflow_protocol::{
    DisplayScope, DisplayShare, DisplayShareStatus, DisplaySlice, Hello, PROTOCOL_VERSION, Request,
};
use vvorkflow_server::{
    Endpoint, Permissions,
    access::{self, Action, Prompt, Review},
    direct_address,
};

pub fn changed(app: &AppHandle) {
    for label in app.windows().keys() {
        let _ = app.emit_to(label.as_str(), "peers-changed", ());
    }
}

// On Unix the socket path depends on the canonical runtime directory.
pub(super) async fn endpoint() -> Result<Endpoint, String> {
    crate::blocking::run(Endpoint::of_user)
        .await
        .map_err(|e| e.message)?
}

pub async fn control(app: &AppHandle, action: Action) -> Result<access::State, String> {
    let views = app.state::<super::Workbenches>();
    let router = views.base.router().map_err(|error| error.message)?;
    let at = views.base.version().await;
    let hello = router
        .request(Request::Hello(Hello {
            protocol: PROTOCOL_VERSION,
        }))
        .await
        .map_err(|e| e.message)?;
    let endpoint = endpoint().await?;
    if !matches!(action, Action::Read) && !access::settings(&endpoint, Action::Read).await?.peers {
        return Err(
            "Restart the local engine with the updated version to manage peer connections.".into(),
        );
    }
    let mut state = access::settings(&endpoint, action).await?;
    if state.enabled.is_none() && state.managed {
        let configured = super::remote_enabled(app).await.map_err(|e| e.message)?;
        state.enabled = Some(state.address.is_some() || configured);
    }
    if let Some(at) = at {
        if let Some(facts) = super::base::Observation::Greeting.project(&hello) {
            views.base.publish(&at, None, facts).await;
        }
        let summary = vvorkflow_protocol::DisplayAccess {
            managed: state.managed,
            enabled: state.enabled.unwrap_or(state.address.is_some()),
            peers: state.peers,
        };
        views
            .base
            .publish(&at, None, DisplaySlice::Access(summary))
            .await;
    }
    Ok(state)
}

pub async fn require_enabled(app: &AppHandle) -> Result<(), vvorkflow_protocol::EngineError> {
    let state = control(app, Action::Read)
        .await
        .map_err(super::browser_error)?;
    if !state.peers || state.address.is_none() {
        if state.enabled == Some(true) {
            return Err(super::browser_error(
                state
                    .problem
                    .unwrap_or_else(|| "The local address is unavailable.".into()),
            ));
        }
        return Err(super::browser_error(
            "Turn on remote connections on this device first.".into(),
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn local_access(app: AppHandle, action: Action) -> Result<access::State, String> {
    if matches!(action, Action::Read) {
        return control(&app, action).await;
    }
    let engines = app.state::<Engines>();
    let _change = engines.change.lock().await;
    let views = app.state::<super::Workbenches>();
    if let Action::Forget { id } = &action
        && views.in_use(&format!("{}{id}", super::engines::PEER))
    {
        return Err(
            "Close the windows that use this device, or open a workspace on another engine in them first."
                .into(),
        );
    }
    let invalidate = match &action {
        Action::Forget { id } | Action::Route { id, .. } => Some(DisplayScope::Engine {
            engine: Some(format!("{}{id}", super::engines::PEER)),
        }),
        Action::Bind { address: None } => Some(DisplayScope::Peers),
        _ => None,
    };
    let binding = matches!(action, Action::Bind { .. });
    // A forgotten device is a removed engine: the same rule removes its
    // local backups and approved worktrees first.
    let state = if let Action::Forget { id } = &action {
        let engine = format!("{}{id}", super::engines::PEER);
        super::drafts_of(&views, engine.clone())
            .forget(|| async {
                super::forget_settings(&app, &engine)
                    .await
                    .map_err(|e| e.message)?;
                control(&app, action).await
            })
            .await?
    } else {
        control(&app, action).await?
    };
    if let Some(scope) = invalidate {
        views.lists.invalidate(&views.base, scope).await;
    }
    if binding {
        views.set_remote_enabled(state.address.is_some()).await;
        if state.address.is_none() {
            let handle = app.clone();
            crate::blocking::run(move || handle.state::<Engines>().select(None))
                .await
                .and_then(|selected| selected)
                .map_err(|e| e.message)?;
        }
    }
    super::sync_mail(app.clone()).await;
    changed(&app);
    Ok(state)
}

/// Only the native app reads the sharing state and publishes a safe summary.
#[tauri::command]
pub async fn local_sharing(
    app: AppHandle,
    action: access::SharingAction,
) -> Result<access::SharingState, String> {
    let reading = matches!(action, access::SharingAction::ReadSharing);
    let views = app.state::<super::Workbenches>();
    views
        .base
        .router()
        .map_err(|e| e.message)?
        .request(Request::Hello(Hello {
            protocol: PROTOCOL_VERSION,
        }))
        .await
        .map_err(|e| e.message)?;
    let at = views.base.version().await;
    let state = access::sharing(&endpoint().await?, action).await;
    if let Ok(shared) = &state {
        if shared.problem.is_some() {
            views.base.invalidate(DisplayScope::Sharing).await;
        } else if let Some(at) = at {
            let rows = shared
                .workspaces
                .iter()
                .map(|row| DisplayShare {
                    key: row.key.clone(),
                    name: row.name.clone(),
                    file: row.file.clone(),
                    status: match row.status {
                        access::ShareStatus::Hidden => DisplayShareStatus::Hidden,
                        access::ShareStatus::Shared => DisplayShareStatus::Shared,
                        access::ShareStatus::NotShared => DisplayShareStatus::NotShared,
                    },
                })
                .collect();
            views
                .base
                .publish(&at, None, DisplaySlice::Sharing(rows))
                .await;
        }
    }
    // A change can be saved and still fail its answer, as when a connection
    // of another device has not ended yet: each window reads the list again.
    if !reading {
        for label in app.windows().keys() {
            let _ = app.emit_to(label.as_str(), "sharing-changed", ());
        }
    }
    state
}

#[derive(Deserialize)]
pub struct Target {
    name: String,
    address: String,
}

struct Pending {
    owner: String,
    id: String,
    answer: Option<oneshot::Sender<Permissions>>,
    cancel: oneshot::Sender<()>,
}
#[derive(Default)]
pub struct Pairing(Mutex<Option<Pending>>);
impl Pairing {
    pub fn close(&self, owner: &str) {
        let mut slot = self.0.lock().unwrap();
        if slot.as_ref().is_some_and(|p| p.owner == owner)
            && let Some(pending) = slot.take()
        {
            let _ = pending.cancel.send(());
        }
    }
}

#[tauri::command]
pub fn pairing_decision(
    window: Window,
    state: State<'_, Pairing>,
    id: String,
    permissions: Option<Permissions>,
) -> Result<(), String> {
    let mut slot = state.0.lock().unwrap();
    let Some(pending) = slot
        .as_mut()
        .filter(|p| p.id == id && p.owner == window.label())
    else {
        return Err("This pairing is no longer active.".into());
    };
    if let Some(rights) = permissions {
        pending
            .answer
            .take()
            .ok_or("Already confirmed.")?
            .send(rights)
            .map_err(|_| "Pairing expired.")?;
    } else if let Some(pending) = slot.take() {
        let _ = pending.cancel.send(());
    }
    Ok(())
}

async fn connect(app: &AppHandle, target: Option<Target>, review: Review) -> Result<(), String> {
    require_enabled(app).await.map_err(|e| e.message)?;
    let Some(target) = target else {
        return access::receive(&endpoint().await?, review).await;
    };
    let name = target.name.trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err("Use a name of 1 to 64 characters.".into());
    }
    let raw = target.address.trim();
    let address = format!(
        "wss://{}",
        direct_address(raw.strip_prefix("wss://").unwrap_or(raw))?
    );
    let engines = app.state::<Engines>();
    if engines.list().engines.iter().any(|e| e.address == address) {
        return Err(
            "This address is already saved. Remove the old connection to pair again.".into(),
        );
    }
    access::pair(&endpoint().await?, name.to_owned(), &address, review).await
}

#[tauri::command]
pub async fn pair_device(
    window: Window,
    app: AppHandle,
    state: State<'_, Pairing>,
    target: Option<Target>,
    id: String,
    channel: Channel<Prompt>,
) -> Result<(), String> {
    let (prompt, mut code) = oneshot::channel();
    let (send, answer) = oneshot::channel();
    let (cancel, mut cancelled) = oneshot::channel();
    {
        let mut slot = state.0.lock().unwrap();
        if slot.is_some() {
            return Err("Finish the current pairing first.".into());
        }
        *slot = Some(Pending {
            owner: window.label().to_owned(),
            id: id.clone(),
            answer: Some(send),
            cancel,
        });
    }
    let result = {
        let operation = connect(&app, target, Review { prompt, answer });
        tokio::pin!(operation);
        tokio::select! {
            biased;
            _=&mut cancelled=>Err("Pairing cancelled.".into()),
            result=&mut operation=>result,
            prompt=&mut code=>match prompt{
                Ok(ref info) if channel.send(info.clone()).is_err()=>Err("The pairing view closed.".into()),
                _=>tokio::select!{
                    biased;
                    _=&mut cancelled=>Err("Pairing cancelled.".into()),
                    result=&mut operation=>result
                }
            }
        }
    };
    {
        let mut slot = state.0.lock().unwrap();
        if slot
            .as_ref()
            .is_some_and(|p| p.id == id && p.owner == window.label())
        {
            slot.take();
        }
    }
    if result.is_ok() {
        let views = app.state::<super::Workbenches>();
        views
            .lists
            .invalidate(&views.base, DisplayScope::Peers)
            .await;
        changed(&app);
    }
    result
}
