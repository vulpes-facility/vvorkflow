//! The parts of the tray that differ by system. The controller and the model
//! are the same on each system: a system adds its tray here.

use tauri::AppHandle;
use tauri::tray::TrayIconBuilder;

/// Whether this system has the tray of the engines. On macOS and Linux the
/// app has no tray yet, and ends when its last window closes, as before.
pub const AVAILABLE: bool = cfg!(windows);

/// The tray icon of this system. On Windows: the color icon of the app, a
/// left click that opens a window, and a right click that opens the menu.
pub fn builder(app: &AppHandle, id: &str) -> TrayIconBuilder<tauri::Wry> {
    let builder = TrayIconBuilder::with_id(id).show_menu_on_left_click(false);
    match app.default_window_icon() {
        Some(icon) => builder.icon(icon.clone()),
        None => builder,
    }
}

/// Tells the system that the app stays with no window for its tray, or that
/// a window shows again. Windows needs nothing: the tray icon is enough.
pub fn stayed(_app: &AppHandle, _stays: bool) {}
