//! System rules for the tray of the local engines.

#[cfg(target_os = "linux")]
use gtk::gio;
#[cfg(target_os = "linux")]
use std::sync::OnceLock;
use tauri::AppHandle;
use tauri::tray::TrayIconBuilder;

/// Windows uses the left button for a window. The menu owns the click on
/// macOS, and the desktop host owns it on Linux.
pub const LEFT_OPENS_WINDOW: bool = cfg!(windows);

#[cfg(not(target_os = "linux"))]
pub fn available() -> bool {
    cfg!(any(windows, target_os = "macos"))
}

#[cfg(not(target_os = "linux"))]
pub use available as poll;

#[cfg(target_os = "linux")]
static BUS: OnceLock<gio::DBusConnection> = OnceLock::new();

/// Only a background poll can start the session bus connection. Its setup
/// has no timeout. A failed attempt leaves the next poll free to try again.
#[cfg(target_os = "linux")]
pub fn poll() -> bool {
    if BUS.get().is_none()
        && let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)
    {
        let _ = BUS.set(bus);
    }
    available()
}

/// Check the live host, including on the last close. Never wait for a poll
/// to connect. Cache only the connection, so a lost host ends a stay.
/// A bus name alone does not mean the tray icon can be seen.
#[cfg(target_os = "linux")]
pub fn available() -> bool {
    use gtk::gio::{Cancellable, DBusCallFlags};
    use gtk::glib::variant::ToVariant;

    const WATCHER: &str = "org.kde.StatusNotifierWatcher";
    let Some(bus) = BUS.get() else {
        return false;
    };
    let reply = bus.call_sync(
        Some(WATCHER),
        "/StatusNotifierWatcher",
        "org.freedesktop.DBus.Properties",
        "Get",
        Some(&(WATCHER, "IsStatusNotifierHostRegistered").to_variant()),
        None,
        DBusCallFlags::NO_AUTO_START,
        300,
        Cancellable::NONE,
    );
    reply.is_ok_and(|reply| registered(&reply))
}

#[cfg(target_os = "linux")]
fn registered(reply: &gtk::glib::Variant) -> bool {
    reply
        .get::<(gtk::glib::Variant,)>()
        .and_then(|(value,)| value.get::<bool>())
        == Some(true)
}

/// libappindicator-sys panics on its first use if the loader finds neither
/// library. Check the same sonames on the GTK thread before building a tray
/// and keep the selected library loaded for the life of the app.
#[cfg(target_os = "linux")]
fn indicator() -> bool {
    use libloading::Library;
    static LIBRARY: OnceLock<Option<Library>> = OnceLock::new();
    LIBRARY
        .get_or_init(|| {
            [
                "libayatana-appindicator3.so.1",
                "libappindicator3.so.1",
                "libayatana-appindicator3.so",
                "libappindicator3.so",
            ]
            .into_iter()
            .find_map(|name| {
                // SAFETY: these are the system AppIndicator libraries that the
                // GTK backend loads on this same thread. Never unload the handle.
                unsafe { Library::new(name) }.ok()
            })
        })
        .is_some()
}

#[cfg(target_os = "macos")]
fn template(scale: f64) -> tauri::image::Image<'static> {
    if scale > 1.0 {
        tauri::include_image!("./icons/trayTemplate@2x.png")
    } else {
        tauri::include_image!("./icons/trayTemplate.png")
    }
}

pub fn builder(app: &AppHandle, id: &str) -> Option<TrayIconBuilder<tauri::Wry>> {
    #[cfg(target_os = "linux")]
    if !indicator() {
        return None;
    }
    let builder = TrayIconBuilder::with_id(id).show_menu_on_left_click(!LEFT_OPENS_WINDOW);
    #[cfg(target_os = "macos")]
    {
        let scale = app
            .primary_monitor()
            .ok()
            .flatten()
            .map_or(2.0, |m| m.scale_factor());
        Some(builder.icon_templated(template(scale)))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Some(builder.icon(app.default_window_icon()?.clone()))
    }
}

#[cfg(target_os = "macos")]
fn policy(stays: bool) -> tauri::ActivationPolicy {
    if stays {
        tauri::ActivationPolicy::Accessory
    } else {
        tauri::ActivationPolicy::Regular
    }
}

/// A window can open on the instance or first-window thread.
#[cfg(target_os = "macos")]
pub fn stayed(app: &AppHandle, stays: bool) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Err(error) = handle.set_activation_policy(policy(stays)) {
            eprintln!("The app cannot change its Dock visibility: {error}");
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn stayed(_app: &AppHandle, _stays: bool) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_windows_opens_a_window_on_left_click() {
        assert_eq!(LEFT_OPENS_WINDOW, cfg!(windows));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_the_stay_hides_the_dock_icon() {
        assert!(matches!(policy(true), tauri::ActivationPolicy::Accessory));
        assert!(matches!(policy(false), tauri::ActivationPolicy::Regular));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_template_is_a_monochrome_mask_at_both_scales() {
        for scale in [1, 2] {
            let image = template(f64::from(scale));
            assert_eq!((image.width(), image.height()), (22 * scale, 22 * scale));
            let pixels = image.rgba().as_chunks::<4>().0.iter();
            assert!(pixels.clone().any(|p| p[3] == 0));
            assert!(pixels.clone().any(|p| p[3] == 255));
            assert!(pixels.filter(|p| p[3] != 0).all(|p| p[..3] == [0, 0, 0]));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_last_close_before_the_first_poll_has_no_host() {
        assert!(!available());
        assert!(BUS.get().is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn only_a_registered_host_can_show_the_tray() {
        use gtk::glib::variant::ToVariant;
        assert!(registered(&(true.to_variant(),).to_variant()));
        assert!(!registered(&(false.to_variant(),).to_variant()));
        assert!(!registered(&("true".to_variant(),).to_variant()));
        assert!(!registered(&true.to_variant()));
    }
}
