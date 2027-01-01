//! Only the bundled Android WebView receives this command set.
mod copies;
use crate::pc::{Computer, Computers};
use crate::remote_copies::{self, RemoteCopies};
use serde_json::Value;
use std::net::SocketAddr;
use tauri::{
    Manager, State, Wry,
    ipc::{Channel, InvokeResponseBody},
    plugin::{Builder, PluginHandle},
};
use vvorkflow_protocol::{EngineError, Request};
use vvorkflow_server::{Prompt, direct_address};

struct Network(PluginHandle<Wry>);

impl Network {
    // A public address or VPN route can work without granting LAN access.
    // The check gets the addresses of the one lookup that the connection
    // then dials, so the two never disagree.
    async fn permit(&self, addresses: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, EngineError> {
        let local = addresses.iter().any(|a| match a.ip().to_canonical() {
            std::net::IpAddr::V4(ip) => ip.is_private() || ip.is_link_local(),
            std::net::IpAddr::V6(ip) => ip.is_unique_local() || ip.is_unicast_link_local(),
        });
        if local {
            self.0
                .run_mobile_plugin_async::<()>("connect", serde_json::json!({}))
                .await
                .map_err(|e| EngineError::failed(e.to_string()))?;
        }
        Ok(addresses)
    }
}

#[tauri::command]
async fn open_link(network: State<'_, Network>, url: String) -> Result<(), EngineError> {
    let url = crate::links::checked_web(&url)?;
    let args = serde_json::json!({
        "url": url.as_str(),
        "scheme": url.scheme(),
        "host": url.host_str(),
    });
    network
        .0
        .run_mobile_plugin_async::<()>("openLink", args)
        .await
        .map_err(|e| EngineError::failed(e.to_string()))
}

#[tauri::command]
async fn open_release_page(
    network: State<'_, Network>,
    tag: Option<String>,
) -> Result<(), EngineError> {
    let tag = crate::release_page::checked_tag(tag.as_deref()).map_err(EngineError::invalid)?;
    network
        .0
        .run_mobile_plugin_async::<()>("openReleasePage", serde_json::json!({ "tag": tag }))
        .await
        .map_err(|e| EngineError::failed(e.to_string()))
}

/// The tag of a release that is newer than this app, or none.
#[tauri::command]
async fn check_release(app: tauri::AppHandle) -> Result<Option<String>, EngineError> {
    crate::release_check::check(&app.package_info().version)
        .await
        .map_err(EngineError::failed)
}

#[tauri::command]
fn pc_list(pcs: State<'_, Computers>) -> Vec<Computer> {
    pcs.list()
}

#[tauri::command]
async fn pc_pair(
    pcs: State<'_, Computers>,
    network: State<'_, Network>,
    attempt: String,
    name: String,
    address: String,
    channel: Channel<Prompt>,
) -> Result<Computer, EngineError> {
    let address = address.trim();
    let address = direct_address(address.strip_prefix("wss://").unwrap_or(address))?;
    let network = network.inner();
    pcs.pair(
        attempt,
        name,
        address,
        |addresses| network.permit(addresses),
        |prompt| {
            channel
                .send(prompt)
                .map_err(|e| EngineError::failed(e.to_string()))
        },
    )
    .await
}

#[tauri::command]
fn pc_decide(pcs: State<'_, Computers>, attempt: String, approve: bool) -> Result<(), EngineError> {
    pcs.decide(&attempt, approve)
}

#[tauri::command]
async fn pc_connect(
    pcs: State<'_, Computers>,
    network: State<'_, Network>,
    id: String,
) -> Result<Value, EngineError> {
    let network = network.inner();
    pcs.connect(&id, |addresses| network.permit(addresses))
        .await
}

#[tauri::command]
async fn pc_resume(
    pcs: State<'_, Computers>,
    network: State<'_, Network>,
) -> Result<Value, EngineError> {
    let network = network.inner();
    pcs.resume(|addresses| network.permit(addresses)).await
}

#[tauri::command]
async fn pc_disconnect(pcs: State<'_, Computers>) -> Result<(), EngineError> {
    pcs.disconnect().await;
    Ok(())
}

#[tauri::command]
async fn pc_forget(
    pcs: State<'_, Computers>,
    copies: State<'_, RemoteCopies>,
    id: String,
) -> Result<(), EngineError> {
    copies.forget(&id);
    pcs.forget(&id).await
}

#[tauri::command]
async fn pc_drafts(pcs: State<'_, Computers>, id: String) -> Result<usize, EngineError> {
    pcs.draft_count(&id).await
}

#[tauri::command]
async fn request(pcs: State<'_, Computers>, request: Request) -> Result<Value, EngineError> {
    pcs.request(request).await
}

#[tauri::command]
fn stream(
    pcs: State<'_, Computers>,
    channel: Channel<InvokeResponseBody>,
) -> Result<(), EngineError> {
    pcs.client()?.stream(crate::stream::sink(channel));
    Ok(())
}

#[tauri::command]
fn ack(pcs: State<'_, Computers>, bytes: u64) {
    if let Ok(client) = pcs.client() {
        client.ack(usize::try_from(bytes).unwrap_or(usize::MAX));
    }
}

#[tauri::mobile_entry_point]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            Builder::<Wry>::new("pc-network")
                .setup(|app, api| {
                    let plugin = api.register_android_plugin(
                        "io.github.vulpesfacility.vvorkflow",
                        "NetworkPlugin",
                    )?;
                    app.manage(Network(plugin));
                    Ok(())
                })
                .build(),
        )
        .setup(|app| {
            let root = app.path().app_local_data_dir()?.join("connections");
            app.manage(crate::pc_transfers::Transfers::default());
            app.manage(RemoteCopies::new(
                app.path().app_cache_dir()?.join("remote-copies"),
                remote_copies::Limits::DEFAULT,
                std::sync::Arc::new(remote_copies::SystemClock),
                remote_copies::provenance::system(),
            ));
            app.manage(Computers::load(root).map_err(std::io::Error::other)?);
            // The configuration does not create the window, because only a
            // builder can add the policy of the block worker.
            let window = &app.config().app.windows[0];
            tauri::WebviewWindowBuilder::from_config(app.handle(), window)?
                .on_web_resource_request(crate::worker_policy::add)
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            check_release,
            open_release_page,
            open_link,
            pc_list,
            pc_pair,
            pc_decide,
            pc_connect,
            pc_resume,
            pc_disconnect,
            pc_forget,
            pc_drafts,
            copies::pc_check_copy,
            copies::pc_open_copy,
            copies::pc_cancel_copy,
            request,
            stream,
            ack,
            crate::notices::third_party_notices
        ])
        .run(tauri::generate_context!())
        .expect("cannot start the Android app");
}
