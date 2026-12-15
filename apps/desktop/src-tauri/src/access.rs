//! Pairing stays in the native app. The UI sees the comparison code, never
//! a device key. One pending operation is tied to one view and attempt ID.
use crate::engines::Engines;
use serde::Deserialize;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, ipc::Channel};
use tokio::sync::oneshot;
use vvorkflow_protocol::{Hello, PROTOCOL_VERSION, Request};
use vvorkflow_server::{
    Device, Endpoint, Permissions,
    access::{self, Action, Prompt, Review},
    direct_address,
};

#[tauri::command]
pub async fn local_access(
    engine: State<'_, crate::EngineState>,
    action: Action,
) -> Result<access::State, String> {
    // Settings can open before the workbench starts the local engine. Join
    // its normal startup and never send a control request to a remote engine.
    if matches!(action, Action::Read)
        && let Ok(router) = engine.inner()
        && router.is_local()
    {
        router
            .request(Request::Hello(Hello {
                protocol: PROTOCOL_VERSION,
            }))
            .await
            .map_err(|error| error.message)?;
    }
    access::settings(&Endpoint::of_user()?, action).await
}

#[derive(Deserialize)]
pub struct Target {
    name: String,
    address: String,
}

struct Pending {
    id: String,
    answer: Option<oneshot::Sender<Permissions>>,
    cancel: oneshot::Sender<()>,
}
#[derive(Default)]
pub struct Pairing(Mutex<Option<Pending>>);

#[tauri::command]
pub fn pairing_decision(
    state: State<'_, Pairing>,
    id: String,
    permissions: Option<Permissions>,
) -> Result<(), String> {
    let mut slot = state.0.lock().unwrap();
    let Some(pending) = slot.as_mut().filter(|p| p.id == id) else {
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
    let Some(target) = target else {
        return access::receive(&Endpoint::of_user()?, review).await;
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
    let device = tauri::async_runtime::spawn_blocking(Device::load)
        .await
        .map_err(|e| e.to_string())??;
    let peer = access::pair(&device, &address, review).await?;
    engines
        .add(name, &address, &peer)
        .map_err(|e| format!("The other device accepted. Cannot save here: {}", e.message))?;
    Ok(())
}

#[tauri::command]
pub async fn pair_device(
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
            id: id.clone(),
            answer: Some(send),
            cancel,
        });
    }
    let outgoing = target.is_some();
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
        if slot.as_ref().is_some_and(|p| p.id == id) {
            slot.take();
        }
    }
    if result.is_ok() && outgoing {
        crate::sync_mail(app).await;
    }
    result
}
