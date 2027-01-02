//! Separate content policies for the Markdown and Office workers. Tauri
//! gives the policy of the app only to a page, and a worker takes its policy
//! from the response of its script. The worker renders nothing without it.

use std::borrow::Cow;

use tauri::http::{HeaderValue, Request, Response, header::CONTENT_SECURITY_POLICY};

/// The policy, which the development server of the web UI also reads
/// (`scripts/worker-policy.ts`).
const POLICY: &str = include_str!("../block-worker.csp");

const OFFICE: &str = include_str!("../office-worker.csp");

/// Adds the policy to each protected worker script response, and
/// leaves each other response of the app as it is.
pub fn add(request: Request<Vec<u8>>, response: &mut Response<Cow<'static, [u8]>>) {
    let path = request.uri().path();
    let name = path.rsplit('/').next().unwrap_or(path);
    let policy = if name.starts_with("block-worker") {
        Some(POLICY)
    } else if name.starts_with("office-worker-") && name.ends_with(".js") {
        Some(OFFICE)
    } else {
        None
    };
    if let Some(policy) = policy {
        response.headers_mut().insert(
            CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(policy.trim_ascii()),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The policy that the script at `url` gets.
    fn policy(url: &str) -> Option<String> {
        let request = Request::builder().uri(url).body(Vec::new()).unwrap();
        let mut response = Response::new(Cow::Borrowed(&[][..]));
        add(request, &mut response);
        let policy = response.headers().get(CONTENT_SECURITY_POLICY)?;
        Some(policy.to_str().unwrap().to_owned())
    }

    #[test]
    fn each_worker_gets_its_own_policy() {
        let office = policy("tauri://localhost/assets/office-worker-2d017a.js").unwrap();
        assert_eq!(office, OFFICE.trim_ascii());
        assert!(office.contains("connect-src 'self'"));
        assert!(office.contains("worker-src 'none'"));
        assert!(!office.contains("https:"));
        let expected = Some("default-src 'none'; script-src 'self'".to_owned());
        for url in [
            "tauri://localhost/assets/block-worker-BNu8KQRu.js",
            "http://tauri.localhost/assets/block-worker-BNu8KQRu.js",
        ] {
            assert_eq!(policy(url), expected);
        }
        for url in [
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "tauri://localhost/assets/index-block-worker.js",
            "tauri://localhost/assets/office-worker-2d017a.wasm",
            "tauri://localhost/assets/markdown-worker-BxIGYw9a.js",
        ] {
            assert_eq!(policy(url), None, "{url}");
        }
    }
}
