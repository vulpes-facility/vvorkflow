//! The facts of **About vvorkflow** (`docs/architecture/workbench.md`,
//! "Menus"): the app, its build, the system and the web view. The app reads
//! them on this computer, with no network.

use serde::Serialize;
use tauri::AppHandle;
use vvorkflow_protocol::EngineError;

/// The license of the repository, as GitHub names the license of `LICENSE`.
const LICENSE: &str = "GNU Affero General Public License v3.0";
/// The copyright line of the repository, from the "License" section of
/// `README.md`.
const COPYRIGHT: &str = "Copyright (C) 2026 Chan-yeong Kang";
/// The repository, where the tag or the commit of a build is its source.
const REPOSITORY: &str = "https://github.com/vulpes-facility/vvorkflow";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AboutApp {
    /// The release of the app.
    version: String,
    build_label: &'static str,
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
    /// The name of the license.
    license: &'static str,
    /// The copyright line of the repository.
    copyright: &'static str,
    /// The source of this build on GitHub: the tag of a release, the
    /// commit of a development build, or the repository.
    source: String,
}

/// The facts of About. The system and the web view can read files, such as
/// `os-release` on Linux, so they run off the main thread.
#[tauri::command]
pub async fn about_app(app: AppHandle) -> Result<AboutApp, EngineError> {
    let version = app.package_info().version.to_string();
    let (system, webview_version) =
        crate::blocking::run(|| (system(), tauri::webview_version().ok())).await?;
    Ok(AboutApp {
        version,
        build_label: vvorkflow_server::BUILD_LABEL,
        debug: cfg!(debug_assertions),
        system,
        arch: std::env::consts::ARCH,
        webview: if cfg!(windows) {
            "WebView2"
        } else if cfg!(target_os = "macos") {
            "WKWebView"
        } else {
            "WebKitGTK"
        },
        webview_version,
        license: LICENSE,
        copyright: COPYRIGHT,
        source: source(vvorkflow_server::BUILD_LABEL),
    })
}

/// The source of a build by its label: the tag of a release, such as
/// `v0.19.0`, the commit of a development build, such as `0.20.0-dev.12+a1b2c3d`,
/// or the repository for a build with neither.
fn source(label: &str) -> String {
    if let Some((_, commit)) = label.rsplit_once('+')
        && (7..=64).contains(&commit.len())
        && commit.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return format!("{REPOSITORY}/tree/{commit}");
    }
    match semver::Version::parse(label) {
        Ok(release) if release.pre.is_empty() && release.build.is_empty() => {
            format!("{REPOSITORY}/tree/v{release}")
        }
        _ => REPOSITORY.to_owned(),
    }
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

/// The version of macOS, as the system gives it to the app
/// (`NSProcessInfo`), with no file to parse.
#[cfg(target_os = "macos")]
fn system() -> String {
    let version = objc2_foundation::NSProcessInfo::processInfo().operatingSystemVersion();
    mac_system(
        version.majorVersion,
        version.minorVersion,
        version.patchVersion,
    )
}

/// A version of macOS as the system names it, such as `macOS 15.2` or
/// `macOS 14.6.1`: the patch only when it is not 0.
#[cfg(any(target_os = "macos", test))]
fn mac_system(major: isize, minor: isize, patch: isize) -> String {
    match patch {
        0 => format!("macOS {major}.{minor}"),
        _ => format!("macOS {major}.{minor}.{patch}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_license_and_the_copyright_are_those_of_the_repository() {
        let license = include_str!("../../../../LICENSE");
        let mut lines = license
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty());
        assert_eq!(lines.next(), Some("GNU AFFERO GENERAL PUBLIC LICENSE"));
        assert_eq!(lines.next(), Some("Version 3, 19 November 2007"));
        assert_eq!(LICENSE, "GNU Affero General Public License v3.0");
        let readme = include_str!("../../../../README.md");
        let section = readme
            .split_once("\n## License\n")
            .map(|(_, section)| section)
            .expect("README.md has a License section");
        assert!(section.lines().any(|line| line == COPYRIGHT), "{section}");
    }

    #[test]
    fn the_source_is_the_tag_or_the_commit_of_the_build() {
        assert_eq!(source("0.19.0"), format!("{REPOSITORY}/tree/v0.19.0"));
        assert_eq!(
            source("0.20.0-dev.12+a1b2c3d"),
            format!("{REPOSITORY}/tree/a1b2c3d")
        );
        for label in ["0.19.0-dev", "0.20.0-dev.12+xyz1234", "0.19", ""] {
            assert_eq!(source(label), REPOSITORY, "{label}");
        }
    }

    #[test]
    fn macos_names_its_version_as_the_system_does() {
        assert_eq!(mac_system(15, 2, 0), "macOS 15.2");
        assert_eq!(mac_system(14, 6, 1), "macOS 14.6.1");
        assert_eq!(mac_system(26, 0, 0), "macOS 26.0");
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
