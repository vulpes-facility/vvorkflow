//! The scheme `vvfile`: the images, videos, and sounds of a worktree for the
//! web UI, read with `file.readRange` (`docs/architecture.md`, "Files",
//! "Ranges", rules 3 to 5), and of a file outside the worktrees that a tab of
//! the local app opened, read with `file.readCopyRange` by its token
//! (`docs/architecture/files.md`, "Files outside the worktrees").
//!
//! A URL names the worktree, the path, and the revision of one state of one
//! file, as its query: `?worktree=…&path=…&revision=…`, or the token, the
//! name, and the revision: `?token=…&name=…&revision=…`. A file that changed
//! ends the load with an error, and never joins the parts of two files.

/// The scheme of the media of the worktrees, which answers only the web UI.
pub const SCHEME: &str = "vvfile";

use std::future::Future;

use base64::Engine as _;
use tauri::http::{Method, Request, Response, StatusCode, header};
use vvorkflow_protocol::{
    CopySource, EngineError, ErrorCode, FileRange, MAX_RANGE, ReadCopyRange, ReadRange,
};

/// The largest file that a request with no range gets whole: 64 MiB.
const WHOLE_LIMIT: u64 = 64 * 1024 * 1024;

/// The whole files that the app core reads at a time, each into one buffer
/// of its size, so that the images of a preview cannot fill the memory with
/// buffers of up to 64 MiB.
static WHOLE_READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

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

/// A read of a part of the file of a URL: `file.readRange` for a file of a
/// worktree, and `file.readCopyRange` for the loose file of a token.
#[derive(Clone, Debug)]
pub enum Read {
    Range(ReadRange),
    Copy(ReadCopyRange),
}

/// The answer of the app core to one request of the scheme. It reads the
/// file only with `read`, a read of the engine ([`Read`]).
///
/// - A request with a range gets 206 with at most 1 MiB from the start of
///   that range, and a range that is not in the file gets 416.
/// - A request with no range gets the whole file, up to 64 MiB, and at most
///   two such requests read at a time.
/// - Each other method than GET gets 405.
pub async fn answer<F, Fut>(request: &Request<Vec<u8>>, read: F) -> Response<Vec<u8>>
where
    F: Fn(Read) -> Fut,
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

/// The file that a URL names: a file of a worktree by its path, or the loose
/// file of a token by its name, which gives only the media type.
enum Source {
    Entry { worktree: String, path: String },
    Loose { token: String, name: String },
}

/// The file and the revision that a URL names.
struct Target {
    source: Source,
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
        let source = match value("token") {
            Some(token) => Source::Loose {
                token,
                name: value("name")?,
            },
            None => Source::Entry {
                worktree: value("worktree")?,
                path: value("path")?,
            },
        };
        Some(Target {
            source,
            revision: value("revision")?,
        })
    }

    /// The name of the file, for its media type.
    fn name(&self) -> &str {
        match &self.source {
            Source::Entry { path, .. } => path,
            Source::Loose { name, .. } => name,
        }
    }

    fn range(&self, offset: u64, length: u32) -> Read {
        let revision = Some(self.revision.clone());
        match &self.source {
            Source::Entry { worktree, path } => Read::Range(ReadRange {
                worktree: worktree.clone(),
                path: path.clone(),
                offset,
                length,
                revision,
            }),
            Source::Loose { token, .. } => Read::Copy(ReadCopyRange {
                source: CopySource::Loose {
                    token: token.clone(),
                },
                offset,
                length,
                revision,
            }),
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
    F: Fn(Read) -> Fut,
    Fut: Future<Output = Result<FileRange, EngineError>>,
{
    let size = read(target.range(0, 0)).await?.size;
    let Some((first, last)) = bounds(range, size) else {
        let mut answer = plain(StatusCode::RANGE_NOT_SATISFIABLE, Some(target.name()));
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
        return Ok(plain(StatusCode::CONFLICT, Some(target.name())));
    };
    let mut answer = media(StatusCode::PARTIAL_CONTENT, target.name(), bytes);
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
    F: Fn(Read) -> Fut,
    Fut: Future<Output = Result<FileRange, EngineError>>,
{
    let _permit = WHOLE_READS
        .acquire()
        .await
        .map_err(|error| EngineError::failed(error.to_string()))?;
    let first = read(target.range(0, MAX_RANGE)).await?;
    if first.size > WHOLE_LIMIT {
        return Ok(plain(StatusCode::PAYLOAD_TOO_LARGE, Some(target.name())));
    }
    let mut bytes = Vec::with_capacity(usize::try_from(first.size).unwrap_or(0));
    bytes.extend(decode(&first)?);
    while (bytes.len() as u64) < first.size {
        let part = read(target.range(bytes.len() as u64, MAX_RANGE)).await?;
        let more = decode(&part)?;
        if more.is_empty() {
            break;
        }
        bytes.extend(more);
    }
    Ok(media(StatusCode::OK, target.name(), bytes))
}

fn decode(part: &FileRange) -> Result<Vec<u8>, EngineError> {
    base64::engine::general_purpose::STANDARD
        .decode(&part.data)
        .map_err(|error| {
            EngineError::failed(format!(
                "The engine answered bytes that are not Base64: {error}."
            ))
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
    /// revision `r1`, read as the engine reads it: a file of the worktree
    /// `/code/app` with `file.readRange`, and the loose file of the token
    /// `t1` with `file.readCopyRange`.
    fn engine(size: u64) -> impl Fn(Read) -> std::future::Ready<Result<FileRange, EngineError>> {
        move |read: Read| {
            let (offset, length, revision, known) = match &read {
                Read::Range(read) => (
                    read.offset,
                    read.length,
                    &read.revision,
                    read.worktree == "/code/app",
                ),
                Read::Copy(read) => (
                    read.offset,
                    read.length,
                    &read.revision,
                    matches!(&read.source, CopySource::Loose { token } if token == "t1"),
                ),
            };
            assert!(known, "{read:?}");
            std::future::ready(if revision.as_deref() != Some("r1") {
                Err(EngineError::conflict("changed"))
            } else {
                let end = (offset + u64::from(length)).min(size);
                let bytes: Vec<u8> = (offset..end).map(|at| at as u8).collect();
                Ok(FileRange {
                    data: base64::engine::general_purpose::STANDARD.encode(bytes),
                    size,
                    revision: "r1".to_owned(),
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
    fn at_most_two_whole_files_are_read_at_a_time() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering};
        let size = 3 * u64::from(MAX_RANGE);
        let (reading, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        // Each read waits once, so that the other requests can start theirs.
        let read = |read: Read| {
            let (reading, most) = (Arc::clone(&reading), Arc::clone(&most));
            let part = engine(size)(read);
            async move {
                let now = reading.fetch_add(1, Ordering::SeqCst) + 1;
                most.fetch_max(now, Ordering::SeqCst);
                tokio::task::yield_now().await;
                reading.fetch_sub(1, Ordering::SeqCst);
                part.await
            }
        };
        let request = get("photo.png", "r1", None);
        let answers = tauri::async_runtime::block_on(async {
            tokio::join!(
                answer(&request, &read),
                answer(&request, &read),
                answer(&request, &read),
                answer(&request, &read),
            )
        });
        for answer in [answers.0, answers.1, answers.2, answers.3] {
            assert_eq!(answer.body().len() as u64, size);
        }
        let most = most.load(Ordering::SeqCst);
        assert!((1..=2).contains(&most), "{most} whole reads at a time");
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

    /// The loose file of a token reads with `file.readCopyRange`, and takes
    /// the media type of its name, as a file of a worktree does.
    #[test]
    fn the_loose_file_of_a_token_reads_by_its_token() {
        let loose = |name: &str, range: Option<&str>| {
            let mut builder = Request::builder().uri(format!(
                "vvfile://localhost/?token=t1&name={name}&revision=r1"
            ));
            if let Some(range) = range {
                builder = builder.header(header::RANGE, range);
            }
            builder.body(Vec::new()).unwrap()
        };
        let part = run(&loose("clip.webm", Some("bytes=2-3")), 10);
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(part.body(), &[2, 3]);
        assert_eq!(header_of(&part, header::CONTENT_TYPE), "video/webm");
        let page = run(&loose("notes.html", None), 10);
        assert_eq!(header_of(&page, header::CONTENT_DISPOSITION), "attachment");
        let nameless = Request::builder()
            .uri("vvfile://localhost/?token=t1&revision=r1")
            .body(Vec::new())
            .unwrap();
        assert_eq!(run(&nameless, 10).status(), StatusCode::BAD_REQUEST);
    }
}
