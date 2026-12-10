//! The links of the Markdown preview, which open outside the app
//! (`docs/conventions/design.md`, "Previews", rules 2 and 4).
//!
//! The preview shows documents that anyone can write, so the app core checks
//! each link again, and does not trust the check of the web UI: the system
//! gives another scheme to another app, which can act on the link.

use tauri::Url;

/// The link as one canonical URL, when it can open outside the app: `http`
/// and `https` with a host and no user name or password, and `mailto`.
///
/// Refuses each other link, and a text that is not an absolute URL.
pub fn checked(link: &str) -> Result<Url, String> {
    let url = Url::parse(link).map_err(|error| format!("The link is not a URL: {error}."))?;
    match url.scheme() {
        "http" | "https" if url.host().is_none() => Err("The link has no host.".to_owned()),
        "http" | "https" if !url.username().is_empty() || url.password().is_some() => {
            Err("The link has a user name or a password.".to_owned())
        }
        "http" | "https" | "mailto" => Ok(url),
        scheme => Err(format!("A link with the scheme {scheme} does not open.")),
    }
}

#[cfg(test)]
mod tests {
    use super::checked;

    #[test]
    fn a_web_or_mail_link_opens_as_one_canonical_url() {
        assert_eq!(
            checked("HTTPS://Example.com/a b?q=1#top").unwrap().as_str(),
            "https://example.com/a%20b?q=1#top"
        );
        assert_eq!(
            checked("mailto:team@example.com").unwrap().as_str(),
            "mailto:team@example.com"
        );
    }

    #[test]
    fn each_other_link_is_refused() {
        for link in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "vscode://file/x",
            "smb://host/share",
            "//example.com/x",
            "notes.md",
            "https://user:secret@example.com/",
            "https://user@example.com/",
            "https://",
        ] {
            assert!(checked(link).is_err(), "{link}");
        }
    }
}
