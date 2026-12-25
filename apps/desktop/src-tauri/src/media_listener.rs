//! The listener of the media on `127.0.0.1`, for a webview that plays no
//! video from the scheme `vvfile` (`docs/architecture.md`, "Files",
//! "Ranges", rule 7): WebKitGTK, whose media player reads no custom scheme.
//! It gives the same answers as the scheme, from [`super::media::answer`],
//! over HTTP/1.1, and only to a URL with the secret of this start of the app
//! as its path.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use tauri::http::{Method, Request, Response, StatusCode, header};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use vvorkflow_protocol::{EngineError, FileRange};

use super::media::Read;

/// The most bytes of the line and the headers of a request.
const MAX_HEAD: usize = 16 * 1024;

/// The time of a request to send its line and its headers.
const HEAD_TIME: Duration = Duration::from_secs(10);

/// The base of the URLs of the listener: `http://127.0.0.1:<port>/<secret>`,
/// to which the web UI adds the query of the scheme.
pub struct MediaListener {
    pub base: String,
    task: tauri::async_runtime::JoinHandle<()>,
}
impl Drop for MediaListener {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Starts the listener on a random port of `127.0.0.1`, with a new secret,
/// and answers each request with `read`, a read of the engine ([`Read`]).
///
/// Fails when the system gives no port or no random bytes.
pub fn start<F, Fut>(read: F) -> std::io::Result<MediaListener>
where
    F: Fn(Read) -> Fut + Clone + Send + Sync + 'static,
    Fut: Future<Output = Result<FileRange, EngineError>> + Send,
{
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| std::io::Error::other(error.to_string()))?;
    let secret: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    listener.set_nonblocking(true)?;
    let base = format!(
        "http://127.0.0.1:{}/{secret}",
        listener.local_addr()?.port()
    );
    let secret: Arc<str> = secret.into();
    let task = tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::from_std(listener) else {
            return;
        };
        while let Ok((stream, _)) = listener.accept().await {
            let (read, secret) = (read.clone(), secret.clone());
            tauri::async_runtime::spawn(async move { serve(stream, &secret, read).await });
        }
    });
    Ok(MediaListener { base, task })
}

/// Answers one request of a connection, and closes it.
async fn serve<F, Fut>(mut stream: TcpStream, secret: &str, read: F)
where
    F: Fn(Read) -> Fut,
    Fut: Future<Output = Result<FileRange, EngineError>>,
{
    let Ok(Some(head)) = tokio::time::timeout(HEAD_TIME, read_head(&mut stream)).await else {
        return;
    };
    let answer = match request_of(&head, secret) {
        Ok(request) => super::media::answer(&request, read).await,
        Err(status) => super::media::status(status),
    };
    let _ = stream.write_all(&encode(answer)).await;
    let _ = stream.shutdown().await;
}

/// The line and the headers of a request, up to the empty line, or none for
/// a request that ends before it or is larger than [`MAX_HEAD`].
async fn read_head(stream: &mut TcpStream) -> Option<Vec<u8>> {
    let mut head = Vec::new();
    let mut buffer = [0_u8; 2048];
    while !head.windows(4).any(|window| window == b"\r\n\r\n") {
        let count = stream.read(&mut buffer).await.ok()?;
        if count == 0 || head.len() + count > MAX_HEAD {
            return None;
        }
        head.extend_from_slice(&buffer[..count]);
    }
    Some(head)
}

/// The request of the line and the headers of an HTTP/1.1 request to the
/// listener, as the scheme gets it.
///
/// Refuses a head that is not HTTP/1.x (400), and a path that is not the
/// secret (404), which it compares in constant time.
fn request_of(head: &[u8], secret: &str) -> Result<Request<Vec<u8>>, StatusCode> {
    let text = std::str::from_utf8(head).map_err(|_| StatusCode::BAD_REQUEST)?;
    let mut lines = text.split("\r\n");
    let mut line = lines.next().unwrap_or_default().split(' ');
    let (Some(method), Some(target), Some(version), None) =
        (line.next(), line.next(), line.next(), line.next())
    else {
        return Err(StatusCode::BAD_REQUEST);
    };
    if !version.starts_with("HTTP/1.") {
        return Err(StatusCode::BAD_REQUEST);
    }
    let path = target.split_once('?').map_or(target, |(path, _)| path);
    if !same(path.as_bytes(), format!("/{secret}").as_bytes()) {
        return Err(StatusCode::NOT_FOUND);
    }
    let method = Method::from_bytes(method.as_bytes()).map_err(|_| StatusCode::BAD_REQUEST)?;
    let mut request = Request::builder()
        .method(method)
        .uri(format!("http://127.0.0.1{target}"));
    for header in lines.take_while(|line| !line.is_empty()) {
        let (name, value) = header.split_once(':').ok_or(StatusCode::BAD_REQUEST)?;
        if name.eq_ignore_ascii_case(header::RANGE.as_str()) {
            request = request.header(header::RANGE, value.trim());
        }
    }
    request
        .body(Vec::new())
        .map_err(|_| StatusCode::BAD_REQUEST)
}

/// Whether two byte strings are the same, in a time that tells nothing of
/// where they differ.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .fold(0, |difference, (x, y)| difference | (x ^ y))
            == 0
}

/// The bytes of an HTTP/1.1 answer, which closes its connection.
fn encode(answer: Response<Vec<u8>>) -> Vec<u8> {
    let status = answer.status();
    let mut bytes = format!(
        "HTTP/1.1 {} {}\r\n",
        status.as_u16(),
        status.canonical_reason().unwrap_or_default()
    )
    .into_bytes();
    for (name, value) in answer.headers() {
        if name == header::CONTENT_LENGTH || name == header::CONNECTION {
            continue;
        }
        bytes.extend_from_slice(name.as_str().as_bytes());
        bytes.extend_from_slice(b": ");
        bytes.extend_from_slice(value.as_bytes());
        bytes.extend_from_slice(b"\r\n");
    }
    let body = answer.into_body();
    bytes.extend_from_slice(
        format!(
            "Content-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .as_bytes(),
    );
    bytes.extend_from_slice(&body);
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "0123456789abcdef";

    #[test]
    fn a_request_to_the_secret_is_the_request_of_the_scheme() {
        let head = format!(
            "GET /{SECRET}?worktree=%2Fcode&path=a.webm&revision=r HTTP/1.1\r\nHost: 127.0.0.1:4000\r\nrange: bytes=10-\r\n\r\n"
        );
        let request = request_of(head.as_bytes(), SECRET).unwrap();
        assert_eq!(request.method(), Method::GET);
        assert_eq!(
            request.uri().to_string(),
            format!("http://127.0.0.1/{SECRET}?worktree=%2Fcode&path=a.webm&revision=r")
        );
        assert_eq!(request.headers()[header::RANGE], "bytes=10-");
        assert_eq!(request.headers().len(), 1);
    }

    #[test]
    fn a_request_to_another_path_or_not_in_http_is_refused() {
        let other = "GET /0123456789abcdee?path=a HTTP/1.1\r\n\r\n";
        assert_eq!(
            request_of(other.as_bytes(), SECRET).unwrap_err(),
            StatusCode::NOT_FOUND
        );
        let short = "GET /0123 HTTP/1.1\r\n\r\n";
        assert_eq!(
            request_of(short.as_bytes(), SECRET).unwrap_err(),
            StatusCode::NOT_FOUND
        );
        let old = format!("GET /{SECRET} HTTP/0.9\r\n\r\n");
        assert_eq!(
            request_of(old.as_bytes(), SECRET).unwrap_err(),
            StatusCode::BAD_REQUEST
        );
        let broken = format!("GET /{SECRET}\r\n\r\n");
        assert_eq!(
            request_of(broken.as_bytes(), SECRET).unwrap_err(),
            StatusCode::BAD_REQUEST
        );
    }

    #[test]
    fn an_answer_has_its_length_and_closes_its_connection() {
        let mut answer = Response::new(b"abc".to_vec());
        *answer.status_mut() = StatusCode::PARTIAL_CONTENT;
        answer
            .headers_mut()
            .insert(header::CONTENT_TYPE, "video/webm".parse().unwrap());
        answer
            .headers_mut()
            .insert(header::CONTENT_LENGTH, "99".parse().unwrap());
        let text = String::from_utf8(encode(answer)).unwrap();
        assert_eq!(
            text,
            "HTTP/1.1 206 Partial Content\r\ncontent-type: video/webm\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc"
        );
    }
}
