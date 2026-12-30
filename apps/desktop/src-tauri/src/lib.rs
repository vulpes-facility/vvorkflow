// The one way to run work that can wait off the main thread and the
// workers of the async runtime.
mod blocking;
mod drafts;
mod links;
// The third-party notices for desktop About and Android Settings.
mod notices;
// The copies of remote files, which the desktop and Android share.
mod remote_copies;
mod stream;
mod worker_policy;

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
mod pc_transfers;

#[cfg(any(target_os = "android", test))]
mod release_check;
#[cfg(any(target_os = "android", test))]
mod release_page;
