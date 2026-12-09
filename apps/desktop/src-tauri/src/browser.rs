//! The browser panel (`docs/architecture.md`, "Tools", "Browser panel"):
//! a child webview of the main window for each browser tab, which loads
//! only `http` and `https`, and which gets no permission of the app.

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, Runtime, Url, Webview,
    WebviewBuilder, WebviewUrl,
};

/// The label of the main window and of the webview of the web UI.
pub const MAIN: &str = "main";

/// The event that tells the web UI a new address of a page.
pub const NAVIGATED: &str = "browser-navigated";

/// The area of a page in the window, in CSS pixels.
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Bounds {
    fn rect(self) -> Rect {
        Rect {
            position: LogicalPosition::new(self.x, self.y).into(),
            size: LogicalSize::new(self.width.max(0.0), self.height.max(0.0)).into(),
        }
    }
}

/// A new address of the page of a tab.
#[derive(Clone, Debug, Serialize)]
pub struct Navigated {
    pub id: String,
    pub url: String,
}

/// The URL of an address: a URL with `http` or `https` and a host. A text
/// with no scheme gets `http` for `localhost`, `127.0.0.1`, and `[::1]`, and
/// `https` for each other host. Refuses each other scheme.
pub fn page_url(text: &str) -> Result<Url, String> {
    let text = text.trim();
    let address = if text.contains("://") {
        text.to_owned()
    } else {
        let host = text.split(['/', '?', '#']).next().unwrap_or_default();
        let name = match host.rsplit_once(':') {
            Some((name, port)) if port.bytes().all(|byte| byte.is_ascii_digit()) => name,
            _ => host,
        };
        let local = matches!(name, "localhost" | "127.0.0.1" | "[::1]");
        format!("{}://{text}", if local { "http" } else { "https" })
    };
    let url =
        Url::parse(&address).map_err(|error| format!("The address is not a URL: {error}."))?;
    match url.scheme() {
        "http" | "https" if url.host().is_some() => Ok(url),
        "http" | "https" => Err("The address has no host.".to_owned()),
        scheme => Err(format!("The browser does not open the scheme {scheme}.")),
    }
}

/// The label of the page of a tab. Refuses an id that is not 1 to 32
/// lowercase letters, digits, and `-`.
fn label(id: &str) -> Result<String, String> {
    let valid = (1..=32).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    if valid {
        Ok(format!("browser-{id}"))
    } else {
        Err(format!("{id} is not the id of a browser tab."))
    }
}

/// The page of a tab, which must be open.
pub fn page<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<Webview<R>, String> {
    app.get_webview(&label(id)?)
        .ok_or_else(|| format!("The browser tab {id} has no page."))
}

/// Opens the page of a tab at an address, in its area of the main window.
/// Does nothing when the tab has a page.
///
/// The page loads only `http` and `https`: a navigation to another scheme
/// does not happen. The web UI hears each new address with [`NAVIGATED`].
/// It MUST NOT run on the main thread, which builds the webview.
pub fn open<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    address: &str,
    bounds: Bounds,
) -> Result<(), String> {
    let label = label(id)?;
    if app.get_webview(&label).is_some() {
        return Ok(());
    }
    let url = page_url(address)?;
    let window = app
        .get_window(MAIN)
        .ok_or_else(|| "The main window is gone.".to_owned())?;
    let teller = app.clone();
    let tab = id.to_owned();
    let builder =
        WebviewBuilder::new(&label, WebviewUrl::External(url)).on_navigation(move |next| {
            let allowed = matches!(next.scheme(), "http" | "https");
            if allowed {
                let navigated = Navigated {
                    id: tab.clone(),
                    url: next.to_string(),
                };
                let _ = teller.emit_to(MAIN, NAVIGATED, navigated);
            }
            allowed
        });
    let Rect { position, size } = bounds.rect();
    window
        .add_child(builder, position, size)
        .map(|_| ())
        .map_err(|error| format!("The app cannot open the page: {error}."))
}

/// Places the page of a tab over its area, and shows or hides it.
pub fn place<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    bounds: Bounds,
    visible: bool,
) -> Result<(), String> {
    let page = page(app, id)?;
    let shown = if visible {
        page.set_bounds(bounds.rect()).and_then(|()| page.show())
    } else {
        page.hide()
    };
    shown.map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{label, page_url};

    #[test]
    fn an_address_gets_its_scheme_and_only_the_web_opens() {
        let url = |text: &str| page_url(text).map(|url| url.to_string());
        assert_eq!(
            url("localhost:5173/app").unwrap(),
            "http://localhost:5173/app"
        );
        assert_eq!(url("127.0.0.1:8080").unwrap(), "http://127.0.0.1:8080/");
        assert_eq!(url("[::1]:3000").unwrap(), "http://[::1]:3000/");
        assert_eq!(url("example.com/docs").unwrap(), "https://example.com/docs");
        assert_eq!(
            url(" https://Example.com ").unwrap(),
            "https://example.com/"
        );
        assert_eq!(url("http://example.com").unwrap(), "http://example.com/");
        for text in [
            "file:///etc/passwd",
            "vvfile://localhost/x",
            "javascript:alert(1)",
            "ftp://host/",
            "https://",
        ] {
            assert!(page_url(text).is_err(), "{text}");
        }
    }

    #[test]
    fn a_tab_id_is_a_short_plain_name() {
        assert_eq!(label("b1").unwrap(), "browser-b1");
        for id in ["", "main", "../x", "B1", &"a".repeat(33)] {
            if id == "main" {
                assert_eq!(label(id).unwrap(), "browser-main");
            } else {
                assert!(label(id).is_err(), "{id}");
            }
        }
    }
}
