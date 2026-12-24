mod drafts;
mod links;
// The copies of remote files, which the desktop and Android share.
#[cfg_attr(
    target_os = "android",
    allow(dead_code, reason = "The Android sheet of the copies comes next.")
)]
mod remote_copies;
mod stream;

#[cfg(not(target_os = "android"))]
#[path = "desktop.rs"]
mod desktop;
#[cfg(not(target_os = "android"))]
pub use desktop::run;

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
pub use android::run;

#[cfg(target_os = "android")]
mod pc;
#[cfg(any(target_os = "android", test))]
mod pc_pins;
#[cfg(any(target_os = "android", test))]
mod pc_requests;

#[cfg(any(target_os = "android", test))]
mod release_check;
#[cfg(any(target_os = "android", test))]
mod release_page;
