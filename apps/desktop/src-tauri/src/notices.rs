//! The reader of the third-party notices (`docs/conventions/release.md`,
//! "Third-party notices"): the file that the build puts in the web bundle,
//! which the app core reads from the assets of its executable, with no
//! network. About on the desktop and Settings on Android show them.

use tauri::AppHandle;

/// The notices file of the web bundle (`third-party/notices.mjs`).
const FILE: &str = "third-party-notices.txt";
/// The first words of real notices. A development build has a short note in
/// their place, and the asset resolver gives `index.html` for a missing file.
const HEADER: &str = "Third-party software in vvorkflow ";

/// The third-party notices of this build, or none for a build without them.
#[tauri::command]
pub async fn third_party_notices(app: AppHandle) -> Option<String> {
    notices(app.asset_resolver().get(FILE.to_owned())?.bytes)
}

fn notices(bytes: Vec<u8>) -> Option<String> {
    String::from_utf8(bytes)
        .ok()
        .filter(|text| text.starts_with(HEADER))
}

#[cfg(test)]
mod tests {
    use super::notices;

    #[test]
    fn only_the_notices_of_a_build_count() {
        let text = "Third-party software in vvorkflow 0.18.0, desktop app, with its engine\n";
        assert_eq!(notices(text.into()).as_deref(), Some(text));
        for other in [
            "This development build of vvorkflow has no third-party notices.\n",
            "<!doctype html>\n<html lang=\"en\">",
            "",
        ] {
            assert_eq!(notices(other.into()), None, "{other}");
        }
        assert_eq!(notices(vec![0xff, 0xfe]), None);
    }
}
