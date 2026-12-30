//! The policy header of the scripts of a worker. Tauri gives a policy only to
//! a page, and a worker takes its policy from the response of its script.

use std::borrow::Cow;

use tauri::http::{HeaderValue, Request, Response, header::CONTENT_SECURITY_POLICY};

pub fn add(request: Request<Vec<u8>>, response: &mut Response<Cow<'static, [u8]>>) {
    let path = request.uri().path();
    if path.contains("/policy-worker") || path.contains("/both-worker") {
        response.headers_mut().insert(
            CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; script-src 'self'"),
        );
    }
}
