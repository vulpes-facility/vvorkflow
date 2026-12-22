//! The facts of **About vvorkflow** (`docs/architecture/workbench.md`,
//! "Menus"): the app, its build, the system and the web view. The app reads
//! them on this computer, with no network.

use serde::Serialize;
use tauri::AppHandle;

/// The license of the repository, which the app shows as it is.
const LICENSE: &str = include_str!("../../../../LICENSE");

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AboutApp {
    /// The release of the app.
    version: String,
    /// A build without optimizations, such as `tauri dev`.
    debug: bool,
    /// The name and the version of the system.
    system: String,
    /// The architecture of the processor, such as `x86_64`.
    arch: &'static str,
    /// The web view of the system: WebView2, WebKitGTK or WKWebView.
    webview: &'static str,
    /// Its version, or none when the system did not answer.
    webview_version: Option<String>,
    /// The name of the license, such as `MIT License`.
    license: String,
    /// The copyright line of the license.
    copyright: String,
}

#[tauri::command]
pub fn about_app(app: AppHandle) -> AboutApp {
    let (license, copyright) = license_lines(LICENSE);
    AboutApp {
        version: app.package_info().version.to_string(),
        debug: cfg!(debug_assertions),
        system: system(),
        arch: std::env::consts::ARCH,
        webview: if cfg!(windows) {
            "WebView2"
        } else if cfg!(target_os = "macos") {
            "WKWebView"
        } else {
            "WebKitGTK"
        },
        webview_version: tauri::webview_version().ok(),
        license,
        copyright,
    }
}

/// The first line of a license, its name, and its line that begins with
/// `Copyright`.
fn license_lines(text: &str) -> (String, String) {
    let mut lines = text.lines().map(str::trim);
    let name = lines.next().unwrap_or_default().to_owned();
    let copyright = lines
        .find(|line| line.starts_with("Copyright"))
        .unwrap_or_default()
        .to_owned();
    (name, copyright)
}

#[cfg(windows)]
fn system() -> String {
    let version = windows_version::OsVersion::current();
    format!(
        "Windows {}.{}.{}",
        version.major, version.minor, version.build
    )
}

/// The name of the distribution from `os-release`, and the release of the
/// kernel.
#[cfg(target_os = "linux")]
fn system() -> String {
    let read = |path: &str| std::fs::read_to_string(path).unwrap_or_default();
    let release = read("/etc/os-release");
    let release = if release.is_empty() {
        read("/usr/lib/os-release")
    } else {
        release
    };
    let kernel = read("/proc/sys/kernel/osrelease");
    linux_system(&release, kernel.trim())
}

#[cfg(any(target_os = "linux", test))]
fn linux_system(release: &str, kernel: &str) -> String {
    let name = release
        .lines()
        .find_map(|line| line.strip_prefix("PRETTY_NAME="))
        .map(|value| value.trim().trim_matches(['"', '\'']))
        .filter(|value| !value.is_empty());
    match (name, kernel) {
        (Some(name), "") => name.to_owned(),
        (Some(name), kernel) => format!("{name} (Linux {kernel})"),
        (None, "") => "Linux".to_owned(),
        (None, kernel) => format!("Linux {kernel}"),
    }
}

/// The version of macOS from the property list of the system.
#[cfg(target_os = "macos")]
fn system() -> String {
    let list = std::fs::read_to_string("/System/Library/CoreServices/SystemVersion.plist")
        .unwrap_or_default();
    let version = list
        .split("<key>ProductVersion</key>")
        .nth(1)
        .and_then(|rest| rest.split("<string>").nth(1))
        .and_then(|rest| rest.split("</string>").next())
        .unwrap_or_default();
    format!("macOS {version}").trim_end().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_license_gives_its_name_and_its_copyright_line() {
        let (name, copyright) = license_lines(LICENSE);
        assert_eq!(name, "MIT License");
        assert!(copyright.starts_with("Copyright (c) "), "{copyright}");
    }

    #[test]
    fn linux_names_the_distribution_and_the_kernel() {
        let release = "NAME=\"Ubuntu\"\nPRETTY_NAME=\"Ubuntu 24.04.2 LTS\"\nID=ubuntu\n";
        assert_eq!(
            linux_system(release, "6.8.0-1017-azure"),
            "Ubuntu 24.04.2 LTS (Linux 6.8.0-1017-azure)"
        );
        assert_eq!(linux_system("", "6.8.0"), "Linux 6.8.0");
        assert_eq!(linux_system("PRETTY_NAME=Arch Linux", ""), "Arch Linux");
    }
}
