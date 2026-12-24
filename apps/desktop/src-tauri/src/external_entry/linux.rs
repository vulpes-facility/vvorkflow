//! OpenURI version 3 introduced the ask option. An older portal can silently
//! use the default application, so it must not offer a chooser.
use std::{collections::HashMap, fs::File, path::Path, time::Duration};

use futures_util::StreamExt;
use zbus::{
    Connection, Proxy,
    zvariant::{Fd, OwnedObjectPath, OwnedValue, Value},
};

const SERVICE: &str = "org.freedesktop.portal.Desktop";
const DESKTOP: &str = "/org/freedesktop/portal/desktop";
type Error = Box<dyn std::error::Error + Send + Sync>;

async fn portal(connection: &Connection) -> Result<Proxy<'_>, Error> {
    let proxy = Proxy::new(
        connection,
        SERVICE,
        DESKTOP,
        "org.freedesktop.portal.OpenURI",
    )
    .await?;
    if proxy.get_property::<u32>("version").await? < 3 {
        return Err("The desktop portal has no app chooser.".into());
    }
    Ok(proxy)
}

async fn request(path: &Path) -> Result<(), Error> {
    let connection = Connection::session().await?;
    let proxy = portal(&connection).await?;
    let sender = connection
        .unique_name()
        .ok_or("Missing session name")?
        .as_str()
        .trim_start_matches(':')
        .replace('.', "_");
    let token = format!(
        "vvorkflow_{}",
        getrandom::u64().map_err(|err| err.to_string())?
    );
    let handle = format!("{DESKTOP}/request/{sender}/{token}");
    // Subscribe before the call so an immediate response cannot be lost.
    let request = Proxy::new(
        &connection,
        SERVICE,
        handle.as_str(),
        "org.freedesktop.portal.Request",
    )
    .await?;
    let mut responses = request.receive_signal("Response").await?;
    let file = File::open(path)?;
    let options = HashMap::from([
        ("ask", Value::from(true)),
        ("handle_token", Value::from(token.as_str())),
    ]);
    let returned: OwnedObjectPath = proxy
        .call("OpenFile", &("", Fd::from(&file), options))
        .await?;
    if returned.as_str() != handle {
        return Err("Unexpected app chooser handle.".into());
    }
    let response = responses
        .next()
        .await
        .ok_or("The app chooser closed without a response.")?;
    let (status, _): (u32, HashMap<String, OwnedValue>) = response.body().deserialize()?;
    match status {
        0 | 1 => Ok(()), // Opened or cancelled.
        _ => Err("The app chooser failed.".into()),
    }
}

fn wait(seconds: u64, action: impl Future<Output = Result<(), Error>>) -> Result<(), String> {
    tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(seconds), action)
            .await
            .map_err(|err| err.to_string())?
            .map_err(|err| err.to_string())
    })
}

pub(super) fn available() -> Result<(), String> {
    wait(5, async {
        portal(&Connection::session().await?).await?;
        Ok(())
    })
}

pub(super) fn open(path: &Path) -> Result<(), String> {
    wait(600, request(path))
}
