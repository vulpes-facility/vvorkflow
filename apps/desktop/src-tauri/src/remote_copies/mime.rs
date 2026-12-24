//! The media type of a copy, by the extension of its name, for an app that
//! takes a type with the file, as an intent of Android does.

use super::classify::extension;

/// The media type of a file name, or `application/octet-stream`.
pub(crate) fn of(name: &str) -> &'static str {
    let Some(extension) = extension(name).map(str::to_ascii_lowercase) else {
        return OCTETS;
    };
    TYPES
        .iter()
        .find(|(known, _)| *known == extension)
        .map_or(OCTETS, |(_, media)| media)
}

const OCTETS: &str = "application/octet-stream";

const TYPES: &[(&str, &str)] = &[
    ("txt", "text/plain"),
    ("md", "text/markdown"),
    ("csv", "text/csv"),
    ("log", "text/plain"),
    ("json", "application/json"),
    ("xml", "application/xml"),
    ("pdf", "application/pdf"),
    ("rtf", "application/rtf"),
    ("epub", "application/epub+zip"),
    ("zip", "application/zip"),
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("avif", "image/avif"),
    ("bmp", "image/bmp"),
    ("heic", "image/heic"),
    ("svg", "image/svg+xml"),
    ("mp3", "audio/mpeg"),
    ("m4a", "audio/mp4"),
    ("wav", "audio/wav"),
    ("ogg", "audio/ogg"),
    ("flac", "audio/flac"),
    ("mp4", "video/mp4"),
    ("m4v", "video/mp4"),
    ("webm", "video/webm"),
    ("mov", "video/quicktime"),
    ("doc", "application/msword"),
    (
        "docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ),
    ("docm", "application/vnd.ms-word.document.macroEnabled.12"),
    ("xls", "application/vnd.ms-excel"),
    (
        "xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ),
    ("xlsm", "application/vnd.ms-excel.sheet.macroEnabled.12"),
    ("ppt", "application/vnd.ms-powerpoint"),
    (
        "pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ),
    (
        "pptm",
        "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
    ),
    ("odt", "application/vnd.oasis.opendocument.text"),
    ("ods", "application/vnd.oasis.opendocument.spreadsheet"),
    ("odp", "application/vnd.oasis.opendocument.presentation"),
];

#[cfg(test)]
mod tests {
    #[test]
    fn a_name_gives_its_media_type_in_any_case() {
        assert_eq!(super::of("Report.PDF"), "application/pdf");
        assert_eq!(super::of("photo.jpeg"), "image/jpeg");
        assert_eq!(super::of("README"), "application/octet-stream");
        assert_eq!(super::of("data.unknown"), "application/octet-stream");
    }
}
