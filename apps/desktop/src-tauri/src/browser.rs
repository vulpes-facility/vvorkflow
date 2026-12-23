//! The browser panel (`docs/architecture/workbench.md`, "Browser panel"):
//! a child webview of the main window for each browser tab, which loads
//! only web pages outside the app, and which gets no permission of the app.

use serde::{Deserialize, Serialize};
use tauri::{
    Emitter, LogicalPosition, LogicalSize, Manager, Rect, Runtime, Url, Webview, WebviewBuilder,
    WebviewUrl, Window, webview::NewWindowResponse,
};

/// The schemes that the app serves to its web UI: Windows serves each one at
/// `http://<scheme>.localhost`, and the other systems at `<scheme>://localhost`.
const APP_SCHEMES: [&str; 5] = ["tauri", "ipc", "asset", "isolation", super::media::SCHEME];

/// The event that tells the web UI a new address of a page.
pub const NAVIGATED: &str = "browser-navigated";

/// The area of a page in the window, in CSS pixels of the web UI, or in
/// logical pixels of the window after [`Bounds::zoomed`].
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Bounds {
    /// The area in logical pixels of the window, for a web UI at `zoom`: a
    /// CSS pixel of a zoomed page is `zoom` logical pixels.
    pub fn zoomed(self, zoom: f64) -> Bounds {
        Bounds {
            x: self.x * zoom,
            y: self.y * zoom,
            width: self.width * zoom,
            height: self.height * zoom,
        }
    }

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

/// The scheme, the host without a final dot, and the port of a URL.
fn origin_of(url: &Url) -> Option<(&str, &str, Option<u16>)> {
    let host = url.host_str()?;
    Some((
        url.scheme(),
        host.strip_suffix('.').unwrap_or(host),
        url.port_or_known_default(),
    ))
}

/// The navigation boundary of a page, for its first address, the address
/// bar, a link, a redirect, and a new window: a web page with `http` or
/// `https` and a host, outside the app. Refuses the origin of the web UI
/// `app`, and each scheme of the app in each form of its host.
pub fn outside_app(url: &Url, app: &Url) -> Result<(), String> {
    let Some((scheme, host, port)) = origin_of(url) else {
        return Err("The address has no host.".to_owned());
    };
    if !matches!(scheme, "http" | "https") {
        return Err(format!("The browser does not open the scheme {scheme}."));
    }
    let served = host
        .strip_suffix(".localhost")
        .is_some_and(|name| APP_SCHEMES.contains(&name));
    if served || origin_of(app) == Some((scheme, host, port)) {
        return Err("The browser does not open the pages of the app.".to_owned());
    }
    Ok(())
}

/// The URL of an address: a web page outside the app (`outside_app`). A
/// text with no scheme gets `http` for `localhost`, `127.0.0.1`, and
/// `[::1]`, and `https` for each other host.
pub fn page_url(text: &str, app: &Url) -> Result<Url, String> {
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
    outside_app(&url, app)?;
    Ok(url)
}

/// The label of the page of a tab. Refuses an id that is not 1 to 32
/// lowercase letters, digits, and `-`.
fn label(owner: &str, id: &str) -> Result<String, String> {
    let valid = (1..=32).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    if valid {
        Ok(format!("browser-{owner}-{id}"))
    } else {
        Err(format!("{id} is not the id of a browser tab."))
    }
}

/// The page of a tab, which must be open.
pub fn page<R: Runtime>(window: &Window<R>, id: &str) -> Result<Webview<R>, String> {
    window
        .get_webview(&label(window.label(), id)?)
        .ok_or_else(|| format!("The browser tab {id} has no page."))
}

/// Opens the page of a tab at an address, in its area of the main window.
/// Does nothing when the tab has a page. `app` is the address of the web UI.
///
/// Each navigation of the page, and each new window that it asks for, stays
/// in the boundary of [`outside_app`]. A new window does not open: its
/// address opens in the page. The web UI hears each new address with
/// [`NAVIGATED`]. It MUST NOT run on the main thread, which builds the
/// webview.
pub fn open<R: Runtime>(
    window: &Window<R>,
    id: &str,
    address: &str,
    app: &Url,
    bounds: Bounds,
) -> Result<(), String> {
    let label = label(window.label(), id)?;
    if window.get_webview(&label).is_some() {
        return Ok(());
    }
    let url = page_url(address, app)?;
    let teller = window.clone();
    let tab = id.to_owned();
    let (web, opener, page) = (app.clone(), window.clone(), label.clone());
    let app = app.clone();
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        .on_navigation(move |next| {
            let allowed = outside_app(next, &app).is_ok();
            if allowed {
                let navigated = Navigated {
                    id: tab.clone(),
                    url: next.to_string(),
                };
                let _ = teller.emit_to(teller.label(), NAVIGATED, navigated);
            }
            allowed
        })
        .on_new_window(move |next, _| {
            if outside_app(&next, &web).is_ok()
                && let Some(page) = opener.get_webview(&page)
            {
                // The page navigates after the request ends.
                tauri::async_runtime::spawn(async move { page.navigate(next) });
            }
            NewWindowResponse::Deny
        });
    let Rect { position, size } = bounds.rect();
    window
        .add_child(builder, position, size)
        .map(|_| ())
        .map_err(|error| format!("The app cannot open the page: {error}."))
}

/// Places the page of a tab over its area, and shows or hides it.
pub fn place<R: Runtime>(
    window: &Window<R>,
    id: &str,
    bounds: Bounds,
    visible: bool,
) -> Result<(), String> {
    let page = page(window, id)?;
    let shown = if visible {
        page.set_bounds(bounds.rect()).and_then(|()| page.show())
    } else {
        page.hide()
    };
    shown.map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{Bounds, label, outside_app, page_url};
    use tauri::Url;

    #[test]
    fn the_area_of_a_page_follows_the_zoom_of_the_web_ui() {
        let area = Bounds {
            x: 100.0,
            y: 40.0,
            width: 500.0,
            height: 300.0,
        };
        assert_eq!(area.zoomed(1.0), area);
        assert_eq!(
            area.zoomed(1.5),
            Bounds {
                x: 150.0,
                y: 60.0,
                width: 750.0,
                height: 450.0,
            }
        );
    }

    fn windows_app() -> Url {
        Url::parse("http://tauri.localhost/").unwrap()
    }

    #[test]
    fn an_address_gets_its_scheme_and_only_the_web_opens() {
        let url = |text: &str| page_url(text, &windows_app()).map(|url| url.to_string());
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
            assert!(page_url(text, &windows_app()).is_err(), "{text}");
        }
    }

    #[test]
    fn a_tab_never_opens_the_app() {
        for text in [
            "http://tauri.localhost/",
            "HTTP://TAURI.LOCALHOST:8080/x",
            "https://tauri.localhost./",
            "http://ipc.localhost/plugin",
            "http://asset.localhost/a",
            "http://vvfile.localhost/a",
            "tauri.localhost",
            "http://tauri%2Elocalhost/",
            "http://tauri\u{3002}localhost/",
            "tauri://localhost/",
        ] {
            for app in ["http://tauri.localhost/", "tauri://localhost/"] {
                let app = Url::parse(app).unwrap();
                assert!(page_url(text, &app).is_err(), "{text} from {app}");
            }
        }
        // A debug build loads its web UI from the dev server, which a tab
        // does not open either; another port of the same host opens.
        let dev = Url::parse("http://localhost:5173/").unwrap();
        for text in ["localhost:5173", "http://LOCALHOST.:5173/x"] {
            assert!(page_url(text, &dev).is_err(), "{text}");
        }
        for text in [
            "localhost:5174",
            "http://app.localhost/",
            "https://example.com",
        ] {
            assert!(page_url(text, &dev).is_ok(), "{text}");
        }
        // A redirect or a new window gets the same check as an address.
        let redirect = Url::parse("http://Tauri.LocalHost:80/index.html").unwrap();
        assert!(outside_app(&redirect, &windows_app()).is_err());
        let web = Url::parse("https://example.com/next").unwrap();
        assert!(outside_app(&web, &windows_app()).is_ok());
    }

    #[test]
    fn a_tab_id_is_a_short_plain_name() {
        assert_eq!(label("main", "b1").unwrap(), "browser-main-b1");
        for id in ["", "main", "../x", "B1", &"a".repeat(33)] {
            if id == "main" {
                assert_eq!(label("main", id).unwrap(), "browser-main-main");
            } else {
                assert!(label("main", id).is_err(), "{id}");
            }
        }
    }
}
