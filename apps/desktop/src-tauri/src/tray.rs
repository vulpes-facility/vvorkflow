//! The tray of the local engines on the desktop: a pure model of what it
//! shows and does, a controller that runs it with Tauri, and the parts that
//! differ by system.

mod controller;
mod model;
mod platform;

pub use controller::{ending, focused, on_menu, quit, quit_canceled, start, stays, window_opened};

#[cfg(target_os = "macos")]
pub use controller::reopen;
