//! The one way of the app core to show a file dialog of the system.

use tauri::Window;
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

/// Shows the dialog that `show` makes, over `window`, until the user answers.
///
/// On Windows, a dialog that picks folders or more than one file moves the app
/// to the folder that the user picks: rfd clears `FOS_NOCHANGEDIR`, which the
/// system sets by default. The app then holds that folder, also after the user
/// closes it, so this leaves it again
/// ([`vvorkflow_engine::process::leave_folder`]).
pub(crate) fn pick<T>(window: &Window, show: impl FnOnce(FileDialogBuilder<tauri::Wry>) -> T) -> T {
    let answer = show(window.dialog().file().set_parent(window));
    vvorkflow_engine::process::leave_folder();
    answer
}
