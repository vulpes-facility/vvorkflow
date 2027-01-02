//! Read an immutable snapshot through the engine, including for remote worktrees.
use base64::Engine as _;
use tauri::{Manager, Window, ipc::Response};
use vvorkflow_protocol::{EngineError, MAX_RANGE, ReadRange};

const LIMIT: u64 = 64 * 1024 * 1024;

/// An immutable PDF or Office snapshot. Only an explicit conversion may
/// start LibreOffice. A refusal of the engine keeps its code, such as
/// `notFound`; a type that has no preview gives `invalidArgument`, and a
/// document of more than 64 MiB `tooLarge`.
#[tauri::command]
pub(crate) async fn read_document(
    window: Window,
    worktree: String,
    path: String,
    convert_office: Option<bool>,
) -> Result<Response, EngineError> {
    let extension = path
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default();
    if extension != "pdf" && !OFFICE.contains(&extension.as_str()) {
        return Err(EngineError::invalid("Unsupported document type."));
    }
    // Bound concurrent snapshots before reading the first chunk.
    let _permit = READERS
        .acquire()
        .await
        .map_err(|e| EngineError::failed(e.to_string()))?;
    let mut read = ReadRange {
        worktree,
        path,
        offset: 0,
        length: MAX_RANGE,
        revision: None,
    };
    let engine = window.state::<super::Workbenches>().router(window.label());
    let mut data = Vec::new();
    loop {
        let part =
            super::read_range(engine.clone(), super::media::Read::Range(read.clone())).await?;
        if part.size > LIMIT {
            return Err(EngineError::too_large(
                "Document previews are limited to 64 MiB.",
            ));
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(part.data)
            .map_err(|e| EngineError::failed(e.to_string()))?;
        if bytes.is_empty()
            || bytes.len() > MAX_RANGE as usize
            || read.offset + bytes.len() as u64 > part.size
            || read.revision.as_ref().is_some_and(|r| r != &part.revision)
        {
            return Err(EngineError::failed(
                "The document is empty or changed during the read.",
            ));
        }
        data.extend(bytes);
        read.offset = data.len() as u64;
        if read.offset == part.size {
            break;
        }
        read.revision = Some(part.revision);
    }
    if extension != "pdf" {
        if !office_input(&extension, &data) {
            return Err(EngineError::failed(
                "Unsupported, damaged or encrypted Office document.",
            ));
        }
        if convert_office == Some(true) {
            data = convert(&extension, &data).await?;
        }
    }
    Ok(Response::new(data))
}

const OFFICE: &[&str] = &["ppt", "pptx", "doc", "docx", "xls", "xlsx"];
static READERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

fn libreoffice() -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    #[cfg(target_os = "macos")]
    let paths = [PathBuf::from(
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    )];
    #[cfg(target_os = "windows")]
    let paths = ["ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|root| PathBuf::from(root).join("LibreOffice/program/soffice.com"));
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let paths = [
        PathBuf::from("/usr/bin/soffice"),
        PathBuf::from("/usr/bin/libreoffice"),
    ];
    paths.into_iter().find(|p| p.is_absolute() && p.is_file())
}

// Never reuse a running instance, its trusted locations or the user's settings.
const PROFILE: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting">
<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
<prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop>
</item>
</oor:items>"#;

fn office_input(ext: &str, bytes: &[u8]) -> bool {
    OFFICE.contains(&ext)
        && if ext.ends_with('x') {
            bytes.starts_with(b"PK\x03\x04")
        } else {
            bytes.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")
        }
}

async fn convert(ext: &str, bytes: &[u8]) -> Result<Vec<u8>, EngineError> {
    debug_assert!(office_input(ext, bytes));
    let office = crate::blocking::run(libreoffice).await?.ok_or_else(|| {
        EngineError::failed(
            "LibreOffice is not installed in its default location. Use the built-in preview.",
        )
    })?;
    let temp = crate::blocking::run(preview_folder).await?.map_err(io)?;
    let converted = convert_in(temp.path(), office, ext, bytes).await;
    // The folder has the profile of LibreOffice, with many files.
    let _ = crate::blocking::run(move || drop(temp)).await;
    converted
}

fn io(error: std::io::Error) -> EngineError {
    EngineError::failed(format!("Cannot prepare the document preview. {error}"))
}

/// A new private folder for one conversion.
fn preview_folder() -> std::io::Result<tempfile::TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("vvorkflow-preview-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    builder.tempdir()
}

/// Converts the document `bytes` to PDF with LibreOffice in `dir`.
async fn convert_in(
    dir: &std::path::Path,
    office: std::path::PathBuf,
    ext: &str,
    bytes: &[u8],
) -> Result<Vec<u8>, EngineError> {
    use std::{process::Stdio, time::Duration};
    use tokio::{fs, process::Command, time::timeout};
    let profile = dir.join("profile");
    let user = profile.join("user");
    fs::create_dir_all(&user).await.map_err(io)?;
    fs::write(user.join("registrymodifications.xcu"), PROFILE)
        .await
        .map_err(io)?;
    let url = tauri::Url::from_directory_path(profile)
        .map_err(|_| EngineError::failed("Invalid temporary directory."))?;
    let input = dir.join(format!("input.{ext}"));
    fs::write(&input, bytes).await.map_err(io)?;
    let mut command = Command::from(vvorkflow_engine::process::helper(office));
    command
        .current_dir(dir)
        .arg(format!("-env:UserInstallation={url}"))
        .args([
            "--headless",
            "--norestore",
            "--nodefault",
            "--nofirststartwizard",
            "--convert-to",
            "pdf",
            "--outdir",
        ])
        .arg(dir)
        .arg(input)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let status = timeout(Duration::from_secs(60), command.status())
        .await
        .map_err(|_| EngineError::failed("LibreOffice did not finish within one minute."))?
        .map_err(io)?;
    let output = dir.join("input.pdf");
    let failure = || {
        EngineError::failed(
            "LibreOffice could not preview this document. Check its format and password protection.",
        )
    };
    let produced = fs::metadata(&output)
        .await
        .ok()
        .filter(|data| status.success() && data.is_file());
    let Some(produced) = produced else {
        return Err(failure());
    };
    if produced.len() > LIMIT {
        return Err(EngineError::too_large(
            "The converted PDF exceeds the 64 MiB limit.",
        ));
    }
    let data = fs::read(output).await.map_err(io)?;
    if !data.starts_with(b"%PDF-") {
        return Err(failure());
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_supported_office_containers_go_to_the_converter() {
        let ole = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1";
        for ext in ["doc", "ppt", "xls"] {
            assert!(office_input(ext, ole));
            assert!(office_input(&format!("{ext}x"), b"PK\x03\x04"));
            assert!(!office_input(ext, b"<html>"));
        }
        assert!(!office_input("../xls", ole));
        assert!(!office_input("docm", b"PK\x03\x04"));
    }

    #[test]
    #[ignore = "requires LibreOffice and sample files in VVORKFLOW_TEST_OFFICE_DIR"]
    fn preview_office_files() {
        let root = std::path::PathBuf::from(std::env::var_os("VVORKFLOW_TEST_OFFICE_DIR").unwrap());
        tauri::async_runtime::block_on(async {
            for ext in OFFICE {
                let bytes = std::fs::read(root.join(format!("sample.{ext}"))).unwrap();
                let pdf = convert(ext, &bytes).await.unwrap();
                assert!(pdf.starts_with(b"%PDF-"));
            }
        })
    }
}
