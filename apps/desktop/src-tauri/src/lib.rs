mod drafts;
mod links;
// The third-party notices, which About shows on the desktop and Android.
mod notices;
// The copies of remote files, which the desktop and Android share.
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
mod pc_transfers;

#[cfg(any(target_os = "android", test))]
mod release_check;
#[cfg(any(target_os = "android", test))]
mod release_page;
