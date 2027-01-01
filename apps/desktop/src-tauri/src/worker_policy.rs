//! The content security policy of the block worker, which runs the libraries of
//! the Markdown preview (`src/shared/markdown/blocks/block-worker.ts`). Tauri
//! gives the policy of the app only to a page, and a worker takes its policy
//! from the response of its script. The worker renders nothing without it.

use std::borrow::Cow;

use tauri::http::{HeaderValue, Request, Response, header::CONTENT_SECURITY_POLICY};

/// The policy, which the development server of the web UI also reads
/// (`scripts/worker-policy.ts`).
const POLICY: &str = include_str!("../block-worker.csp");

/// Adds the policy to the response of the script of the block worker, and
/// leaves each other response of the app as it is.
pub fn add(request: Request<Vec<u8>>, response: &mut Response<Cow<'static, [u8]>>) {
    let path = request.uri().path();
    let name = path.rsplit('/').next().unwrap_or(path);
    if name.starts_with("block-worker") {
        response.headers_mut().insert(
            CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(POLICY.trim_ascii()),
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
    fn only_the_block_worker_gets_the_policy() {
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
            "tauri://localhost/assets/markdown-worker-BxIGYw9a.js",
        ] {
            assert_eq!(policy(url), None, "{url}");
        }
    }
}
