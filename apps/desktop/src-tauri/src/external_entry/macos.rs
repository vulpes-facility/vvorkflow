use std::path::{Path, PathBuf};
use std::sync::mpsc;

use block2::RcBlock;
use objc2::{
    MainThreadMarker,
    rc::{Retained, autoreleasepool},
};
use objc2_app_kit::{
    NSModalResponseOK, NSOpenPanel, NSRunningApplication, NSWorkspace, NSWorkspaceOpenConfiguration,
};
use objc2_foundation::{NSArray, NSBundle, NSError, NSString, NSURL};

use super::App;

fn file_url(path: &Path) -> Result<Retained<NSURL>, String> {
    if !objc2::available!(macos = 10.15) {
        return Err("Open with requires macOS 10.15 or later.".into());
    }
    NSURL::from_file_path(path).ok_or_else(|| "Invalid file URL.".into())
}

fn bundle(url: &NSURL) -> Option<PathBuf> {
    let path = url.to_file_path()?;
    if !path.extension()?.eq_ignore_ascii_case("app") || !path.is_dir() {
        return None;
    }
    NSBundle::bundleWithURL(url)?.bundleIdentifier()?;
    Some(path)
}

fn handlers(file: &NSURL) -> Vec<(App, Retained<NSURL>)> {
    let urls = NSWorkspace::sharedWorkspace().URLsForApplicationsToOpenURL(file);
    let mut apps: Vec<_> = urls
        .iter()
        .filter_map(|url| {
            let name = bundle(&url)?.file_stem()?.to_str()?.to_owned();
            let app = url.absoluteString()?.to_string();
            Some((App { name, app }, url))
        })
        .collect();
    apps.sort_by_cached_key(|(app, _)| (app.name.to_lowercase(), app.app.clone()));
    apps.dedup_by(|a, b| a.0.app == b.0.app);
    apps
}

pub(super) fn apps(path: &Path) -> Result<Vec<App>, String> {
    autoreleasepool(|_| {
        Ok(handlers(&*file_url(path)?)
            .into_iter()
            .map(|(app, _)| app)
            .collect())
    })
}

// Compare with a fresh list. Never construct a URL from the caller's string.
fn listed(file: &NSURL, selected: &str) -> Result<Retained<NSURL>, String> {
    handlers(file)
        .into_iter()
        .find(|(app, _)| app.app == selected)
        .map(|(_, url)| url)
        .ok_or_else(|| "The app is not available for this file.".into())
}

fn choose(mtm: MainThreadMarker) -> Result<Option<PathBuf>, String> {
    let panel = NSOpenPanel::openPanel(mtm);
    panel.setCanChooseFiles(true);
    panel.setCanChooseDirectories(false);
    panel.setAllowsMultipleSelection(false);
    // The replacement content type API requires macOS 11.
    #[allow(deprecated)]
    panel.setAllowedFileTypes(Some(&NSArray::from_slice(&[&*NSString::from_str("app")])));
    if panel.runModal() != NSModalResponseOK {
        return Ok(None);
    }
    panel
        .URL()
        .and_then(|url| bundle(&url))
        .map(Some)
        .ok_or_else(|| "Select an application bundle.".into())
}

pub(super) async fn pick(window: &tauri::Window) -> Result<Option<PathBuf>, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let result = MainThreadMarker::new()
                .ok_or_else(|| "The chooser needs the main thread.".to_owned())
                .and_then(choose);
            let _ = send.send(result);
        })
        .map_err(|err| err.to_string())?;
    receive.await.map_err(|err| err.to_string())?
}

pub(super) fn open_with(
    path: &Path,
    selected: Option<&str>,
    chosen: Option<&Path>,
) -> Result<(), String> {
    autoreleasepool(|_| {
        let file = file_url(path)?;
        let app = if let Some(selected) = selected {
            listed(&file, selected)?
        } else {
            let url = file_url(chosen.ok_or("No app selected.")?)?;
            bundle(&url).ok_or("The selected application is unavailable.")?;
            url
        };
        let (send, receive) = mpsc::channel();
        let done = RcBlock::new(move |_: *mut NSRunningApplication, error: *mut NSError| {
            let _ = send.send(error.is_null());
        });
        NSWorkspace::sharedWorkspace()
            .openURLs_withApplicationAtURL_configuration_completionHandler(
                &NSArray::from_slice(&[&*file]),
                &app,
                &NSWorkspaceOpenConfiguration::configuration(),
                Some(&done),
            );
        match receive.recv_timeout(std::time::Duration::from_secs(60)) {
            Ok(true) => Ok(()),
            Ok(false) => Err("The selected app could not open this file.".into()),
            Err(err) => Err(err.to_string()),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_listed_bundle_can_be_selected_by_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.txt");
        std::fs::write(&path, "test").unwrap();
        let file = file_url(&path).unwrap();
        assert!(listed(&file, "file:///tmp/unspecified.app").is_err());
        for app in apps(&path).unwrap() {
            assert!(bundle(&listed(&file, &app.app).unwrap()).is_some());
        }
    }
}
