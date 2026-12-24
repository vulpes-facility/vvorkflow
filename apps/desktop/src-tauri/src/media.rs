//! The scheme `vvfile`: the images, videos, and sounds of a worktree for the
//! web UI, read with `file.readRange` (`docs/architecture.md`, "Files",
//! "Ranges", rules 3 to 5).
//!
//! A URL names the worktree, the path, and the revision of one state of one
//! file, as its query: `?worktree=…&path=…&revision=…`. A file that changed
//! ends the load with an error, and never joins the parts of two files.

/// The scheme of the media of the worktrees, which answers only the web UI.
pub const SCHEME: &str = "vvfile";

use std::future::Future;

use base64::Engine as _;
use tauri::http::{Method, Request, Response, StatusCode, header};
use vvorkflow_protocol::{EngineError, ErrorCode, FileRange, MAX_RANGE, ReadRange};

/// The largest file that a request with no range gets whole: 64 MiB.
const WHOLE_LIMIT: u64 = 64 * 1024 * 1024;

/// A file of the scheme is never a document and never active content.
const POLICY: &str = "sandbox; default-src 'none'";

/// The media type of a file name, from a list of images, videos, and sounds.
fn media_type(path: &str) -> Option<&'static str> {
    let extension = path.rsplit_once('.')?.1.to_ascii_lowercase();
    Some(match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        _ => return None,
    })
}

/// The answer of the app core to one request of the scheme. It reads the
/// file only with `read`, a `file.readRange` of the engine.
///
/// - A request with a range gets 206 with at most 1 MiB from the start of
///   that range, and a range that is not in the file gets 416.
/// - A request with no range gets the whole file, up to 64 MiB.
/// - Each other method than GET gets 405.
pub async fn answer<F, Fut>(request: &Request<Vec<u8>>, read: F) -> Response<Vec<u8>>
where
    F: Fn(ReadRange) -> Fut,
    Fut: Future<Output = Result<FileRange, EngineError>>,
{
    if request.method() != Method::GET {
        return plain(StatusCode::METHOD_NOT_ALLOWED, None);
    }
    let Some(target) = Target::of(request) else {
        return plain(StatusCode::BAD_REQUEST, None);
    };
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    let answered = match range {
        Some(range) => partial(&target, range, &read).await,
        None => whole(&target, &read).await,
    };
    answered.unwrap_or_else(|error| plain(status_of(&error), None))
}

/// The worktree, the path, and the revision that a URL names.
struct Target {
    worktree: String,
    path: String,
    revision: String,
}

impl Target {
    fn of(request: &Request<Vec<u8>>) -> Option<Target> {
        let url = tauri::Url::parse(&request.uri().to_string()).ok()?;
        let value = |name: &str| {
            url.query_pairs()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
        };
        Some(Target {
            worktree: value("worktree")?,
            path: value("path")?,
            revision: value("revision")?,
        })
    }

    fn range(&self, offset: u64, length: u32) -> ReadRange {
        ReadRange {
            worktree: self.worktree.clone(),
            path: self.path.clone(),
            offset,
            length,
            revision: Some(self.revision.clone()),
        }
    }
}

/// The first and the last byte that a `Range` header asks for, the last
/// one cut at the end of the file; none for a range that is not in it.
fn bounds(range: &str, size: u64) -> Option<(u64, u64)> {
    let spec = range.trim().strip_prefix("bytes=")?;
    // Only the first range of a list: the answer has one part.
    let (start, end) = spec.split(',').next()?.trim().split_once('-')?;
    let (first, last) = match (start.trim(), end.trim()) {
        ("", suffix) => {
            let suffix: u64 = suffix.parse().ok()?;
            (size.saturating_sub(suffix), size.checked_sub(1)?)
        }
        (start, "") => (start.parse().ok()?, size.checked_sub(1)?),
        (start, end) => (
            start.parse().ok()?,
            end.parse::<u64>().ok()?.min(size.checked_sub(1)?),
        ),
    };
    (first <= last && last < size).then_some((first, last))
}

async fn partial<F, Fut>(
    target: &Target,
    range: &str,
    read: &F,
) -> Result<Response<Vec<u8>>, EngineError>
where
    F: Fn(ReadRange) -> Fut,
    Fut: Future<Output = Result<FileRange, EngineError>>,
{
    let size = read(target.range(0, 0)).await?.size;
    let Some((first, last)) = bounds(range, size) else {
        let mut answer = plain(StatusCode::RANGE_NOT_SATISFIABLE, Some(&target.path));
        answer.headers_mut().insert(
            header::CONTENT_RANGE,
            format!("bytes */{size}").parse().expect("a valid header"),
        );
        return Ok(answer);
    };
    let length = u32::try_from((last - first + 1).min(u64::from(MAX_RANGE))).unwrap_or(MAX_RANGE);
    let part = read(target.range(first, length)).await?;
    let bytes = decode(&part)?;
    // The revision held: the part is in the file.
    let Some(end) = (first + bytes.len() as u64).checked_sub(1) else {
        return Ok(plain(StatusCode::CONFLICT, Some(&target.path)));
    };
    let mut answer = media(StatusCode::PARTIAL_CONTENT, &target.path, bytes);
    answer.headers_mut().insert(
        header::CONTENT_RANGE,
        format!("bytes {first}-{end}/{}", part.size)
            .parse()
            .expect("a valid header"),
    );
    Ok(answer)
}

async fn whole<F, Fut>(target: &Target, read: &F) -> Result<Response<Vec<u8>>, EngineError>
where
    F: Fn(ReadRange) -> Fut,
    Fut: Future<Output = Result<FileRange, EngineError>>,
{
    let first = read(target.range(0, MAX_RANGE)).await?;
    if first.size > WHOLE_LIMIT {
        return Ok(plain(StatusCode::PAYLOAD_TOO_LARGE, Some(&target.path)));
    }
    let mut bytes = decode(&first)?;
    while (bytes.len() as u64) < first.size {
        let part = read(target.range(bytes.len() as u64, MAX_RANGE)).await?;
        let more = decode(&part)?;
        if more.is_empty() {
            break;
        }
        bytes.extend(more);
    }
    Ok(media(StatusCode::OK, &target.path, bytes))
}

fn decode(part: &FileRange) -> Result<Vec<u8>, EngineError> {
    base64::engine::general_purpose::STANDARD
        .decode(&part.data)
        .map_err(|error| EngineError {
            code: ErrorCode::FailedPrecondition,
            message: format!("The engine answered bytes that are not Base64: {error}."),
        })
}

/// The status of a refusal of the engine.
fn status_of(error: &EngineError) -> StatusCode {
    match error.code {
        ErrorCode::NotFound => StatusCode::NOT_FOUND,
        ErrorCode::PermissionDenied => StatusCode::FORBIDDEN,
        ErrorCode::InvalidArgument => StatusCode::BAD_REQUEST,
        ErrorCode::Conflict => StatusCode::CONFLICT,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

/// An answer with the bytes of a file, as the type of its name, or as an
/// attachment when the name is not in the list.
fn media(status: StatusCode, path: &str, bytes: Vec<u8>) -> Response<Vec<u8>> {
    let mut answer = plain(status, Some(path));
    let headers = answer.headers_mut();
    headers.insert(
        header::CONTENT_LENGTH,
        bytes.len().to_string().parse().expect("a valid header"),
    );
    *answer.body_mut() = bytes;
    answer
}

/// The answer to a request of another webview than the main one, such as a
/// page of the browser panel: it reads no file.
pub fn refused() -> Response<Vec<u8>> {
    status(StatusCode::FORBIDDEN)
}

/// An answer with `status`, the headers of each answer of the scheme, and no
/// body.
pub fn status(status: StatusCode) -> Response<Vec<u8>> {
    plain(status, None)
}

/// An answer with the headers of each answer of the scheme, and no body.
fn plain(status: StatusCode, path: Option<&str>) -> Response<Vec<u8>> {
    let mut answer = Response::new(Vec::new());
    *answer.status_mut() = status;
    let headers = answer.headers_mut();
    let kind = path.and_then(media_type);
    headers.insert(
        header::CONTENT_TYPE,
        kind.unwrap_or("application/octet-stream")
            .parse()
            .expect("a valid header"),
    );
    if kind.is_none() {
        headers.insert(
            header::CONTENT_DISPOSITION,
            "attachment".parse().expect("a valid header"),
        );
    }
    headers.insert(
        header::ACCEPT_RANGES,
        "bytes".parse().expect("a valid header"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        "nosniff".parse().expect("a valid header"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        POLICY.parse().expect("a valid header"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        "no-store".parse().expect("a valid header"),
    );
    answer
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file of `size` bytes, each the low byte of its offset, at the
    /// revision `r1`, read as the engine reads it.
    fn engine(
        size: u64,
    ) -> impl Fn(ReadRange) -> std::future::Ready<Result<FileRange, EngineError>> {
        move |read: ReadRange| {
            std::future::ready(if read.revision.as_deref() != Some("r1") {
                Err(EngineError {
                    code: ErrorCode::Conflict,
                    message: "changed".to_owned(),
                })
            } else {
                let end = (read.offset + u64::from(read.length)).min(size);
                let bytes: Vec<u8> = (read.offset..end).map(|at| at as u8).collect();
                Ok(FileRange {
                    data: base64::engine::general_purpose::STANDARD.encode(bytes),
                    size,
                    revision: "r1".to_owned(),
                    executable: None,
                    name: None,
                })
            })
        }
    }

    fn get(path: &str, revision: &str, range: Option<&str>) -> Request<Vec<u8>> {
        let mut builder = Request::builder().uri(format!(
            "vvfile://localhost/?worktree=%2Fcode%2Fapp&path={path}&revision={revision}"
        ));
        if let Some(range) = range {
            builder = builder.header(header::RANGE, range);
        }
        builder.body(Vec::new()).unwrap()
    }

    fn run(request: &Request<Vec<u8>>, size: u64) -> Response<Vec<u8>> {
        tauri::async_runtime::block_on(answer(request, engine(size)))
    }

    fn header_of(answer: &Response<Vec<u8>>, name: header::HeaderName) -> &str {
        answer.headers().get(name).unwrap().to_str().unwrap()
    }

    #[test]
    fn a_range_gets_at_most_one_mib_from_its_start() {
        let size = 3 * u64::from(MAX_RANGE);
        let answer = run(&get("media%2Fclip.mp4", "r1", Some("bytes=10-")), size);
        assert_eq!(answer.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(answer.body().len(), MAX_RANGE as usize);
        assert_eq!(answer.body()[0], 10);
        assert_eq!(
            header_of(&answer, header::CONTENT_RANGE),
            format!("bytes 10-{}/{size}", 10 + u64::from(MAX_RANGE) - 1)
        );
        assert_eq!(header_of(&answer, header::CONTENT_TYPE), "video/mp4");
        assert_eq!(header_of(&answer, header::ACCEPT_RANGES), "bytes");

        let end = run(&get("clip.mp4", "r1", Some("bytes=-4")), 100);
        assert_eq!(header_of(&end, header::CONTENT_RANGE), "bytes 96-99/100");
        let cut = run(&get("clip.mp4", "r1", Some("bytes=98-500")), 100);
        assert_eq!(cut.body(), &[98, 99]);
    }

    #[test]
    fn a_range_that_is_not_in_the_file_gets_416() {
        for range in ["bytes=100-", "bytes=-0", "bytes=5-2", "items=0-1"] {
            let answer = run(&get("clip.mp4", "r1", Some(range)), 100);
            assert_eq!(
                answer.status(),
                StatusCode::RANGE_NOT_SATISFIABLE,
                "{range}"
            );
            assert_eq!(header_of(&answer, header::CONTENT_RANGE), "bytes */100");
        }
    }

    #[test]
    fn a_request_with_no_range_gets_the_whole_file_up_to_64_mib() {
        let size = u64::from(MAX_RANGE) + 5;
        let answer = run(&get("photo.png", "r1", None), size);
        assert_eq!(answer.status(), StatusCode::OK);
        assert_eq!(answer.body().len() as u64, size);
        assert_eq!(header_of(&answer, header::CONTENT_LENGTH), size.to_string());

        let large = run(&get("photo.png", "r1", None), WHOLE_LIMIT + 1);
        assert_eq!(large.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[test]
    fn a_file_of_another_revision_ends_the_load() {
        let answer = run(&get("clip.mp4", "r0", Some("bytes=0-")), 100);
        assert_eq!(answer.status(), StatusCode::CONFLICT);
        assert!(answer.body().is_empty());
    }

    #[test]
    fn each_answer_is_no_document_and_no_active_content() {
        let svg = run(&get("logo.svg", "r1", None), 10);
        assert_eq!(header_of(&svg, header::CONTENT_TYPE), "image/svg+xml");
        assert_eq!(header_of(&svg, header::X_CONTENT_TYPE_OPTIONS), "nosniff");
        assert_eq!(header_of(&svg, header::CONTENT_SECURITY_POLICY), POLICY);

        let page = run(&get("index.html", "r1", None), 10);
        assert_eq!(
            header_of(&page, header::CONTENT_TYPE),
            "application/octet-stream"
        );
        assert_eq!(header_of(&page, header::CONTENT_DISPOSITION), "attachment");

        let mut post = get("clip.mp4", "r1", None);
        *post.method_mut() = Method::POST;
        assert_eq!(run(&post, 10).status(), StatusCode::METHOD_NOT_ALLOWED);
        let unnamed = Request::builder()
            .uri("vvfile://localhost/?path=a.png")
            .body(Vec::new())
            .unwrap();
        assert_eq!(run(&unnamed, 10).status(), StatusCode::BAD_REQUEST);
    }
}
