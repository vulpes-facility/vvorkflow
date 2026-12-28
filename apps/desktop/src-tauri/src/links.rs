//! The links of the Markdown preview and the terminal that open outside the app
//! (`docs/conventions/design.md`, "Previews", rules 2 and 4).
//!
//! The preview shows documents that anyone can write, so the app core checks
//! each link again, and does not trust the check of the web UI: the system
//! gives another scheme to another app, which can act on the link.

use tauri::Url;
use vvorkflow_protocol::EngineError;

/// The link as one canonical URL, when it can open outside the app: `http`
/// and `https` with a host and no user name or password, and `mailto`.
///
/// Refuses each other link, and a text that is not an absolute URL
/// (`invalidArgument`).
pub fn checked(link: &str) -> Result<Url, EngineError> {
    let url = Url::parse(link)
        .map_err(|error| EngineError::invalid(format!("The link is not a URL: {error}.")))?;
    match url.scheme() {
        // The URL parser can supply missing slashes. Check the original
        // address before either platform opens the canonical URL.
        "http" | "https"
            if !link
                .split_once(':')
                .is_some_and(|(_, rest)| rest.starts_with("//")) =>
        {
            Err(EngineError::invalid(
                "Only absolute HTTP and HTTPS links can open.",
            ))
        }
        "http" | "https" if url.host().is_none() => {
            Err(EngineError::invalid("The link has no host."))
        }
        "http" | "https" if !url.username().is_empty() || url.password().is_some() => Err(
            EngineError::invalid("The link has a user name or a password."),
        ),
        "http" | "https" | "mailto" => Ok(url),
        scheme => Err(EngineError::invalid(format!(
            "A link with the scheme {scheme} does not open."
        ))),
    }
}

/// Android passes only this canonical web URL to the external browser.
/// Refuses each other link (`invalidArgument`).
#[cfg(any(target_os = "android", test))]
pub fn checked_web(link: &str) -> Result<Url, EngineError> {
    let url = checked(link)?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(EngineError::invalid(
            "Only absolute HTTP and HTTPS links can open.",
        ));
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::{checked, checked_web};

    #[test]
    fn android_opens_only_web_links_without_credentials() {
        for (input, expected) in [
            ("HTTP://Example.com/a b", "http://example.com/a%20b"),
            (
                "https://bücher.example:443/",
                "https://xn--bcher-kva.example/",
            ),
            ("https://[::1]:8080/?a#b", "https://[::1]:8080/?a#b"),
        ] {
            assert_eq!(checked_web(input).unwrap().as_str(), expected);
        }
        for input in [
            "intent://example.com",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "content://example.com",
            "data:text/plain,hello",
            "mailto:a@example.com",
            "https://user:secret@example.com",
            "https://user@example.com",
            "//example.com",
            "https:",
            "http:example.com",
            "http:foo",
            "https:/example.com",
            "https://",
        ] {
            assert!(checked_web(input).is_err(), "{input}");
        }
    }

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
            "http:foo",
            "https:/example.com",
            "https://user:secret@example.com/",
            "https://user@example.com/",
            "https://",
        ] {
            assert_eq!(
                checked(link).unwrap_err().code,
                vvorkflow_protocol::ErrorCode::InvalidArgument,
                "{link}"
            );
        }
    }
}
