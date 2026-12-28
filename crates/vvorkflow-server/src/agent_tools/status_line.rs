//! Only the desktop can opt in. Never accept a command or a path from the webview.
use super::Locations;
use serde_json::{Value, json};
use std::{
    fs,
    io::{ErrorKind, Read},
    path::Path,
    sync::Mutex,
};
use vvorkflow_protocol::EngineError;

const INVALID: &str = "Cannot safely edit Claude Code settings. Check settings.json.";
const CHANGED: &str = "Claude Code settings changed. Refresh Plugins and try again.";
const LIMIT: u64 = 1024 * 1024;

#[derive(serde::Serialize)]
pub struct StatusLine {
    path: String,
    command: String,
    passthrough: String,
    state: &'static str,
}

fn command(program: &Path, suffix: &str) -> Result<String, String> {
    let path = program
        .to_str()
        .filter(|p| program.is_absolute() && !p.chars().any(char::is_control))
        .ok_or("Cannot quote the vvorkflow installation path.")?;
    #[cfg(windows)]
    {
        // Claude Code can run the same setting in Git Bash or PowerShell.
        // Start the server with the call operator and no pipeline, so that it
        // inherits the input and output handles. A PowerShell pipeline
        // re-encodes the JSON and can add a byte order mark.
        let path = path
            .strip_prefix(r"\\?\")
            .unwrap_or(path)
            .replace('\\', "/");
        if path.contains(['"', '$', '`', '!', '%']) {
            return Err("Unsupported characters in the vvorkflow installation path.".into());
        }
        Ok(format!(
            "powershell.exe -NoProfile -NonInteractive -Command \"& '{}' usage claude{suffix}\"",
            path.replace('\'', "''")
        ))
    }
    #[cfg(not(windows))]
    Ok(format!(
        "'{}' usage claude{suffix}",
        path.replace('\'', "'\\''")
    ))
}

fn read(path: &Path) -> Result<Option<String>, String> {
    let meta = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        other => other.map_err(|_| INVALID)?,
    };
    if !meta.is_file() || meta.len() > LIMIT {
        return Err(INVALID.into());
    }
    let mut text = String::new();
    fs::File::open(path)
        .map_err(|_| INVALID)?
        .take(LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| INVALID)?;
    if text.len() as u64 > LIMIT {
        return Err(INVALID.into());
    }
    Ok(Some(text))
}

fn object(text: &str) -> Result<Value, String> {
    serde_json::from_str::<Value>(text)
        .ok()
        .filter(Value::is_object)
        .ok_or_else(|| INVALID.to_owned())
}

// Claude Code can rewrite the JSON when it installs a plugin. Locate the
// top-level key again without serializing unrelated values or nested keys.
fn remove_field(text: &str, start: usize) -> Result<String, String> {
    let mut pos = start;
    let mut previous = None;
    loop {
        let mut keys = serde_json::Deserializer::from_str(&text[pos..]).into_iter::<String>();
        let key = keys.next().ok_or(INVALID)?.map_err(|_| INVALID)?;
        let sep = pos + keys.byte_offset();
        let value = text[sep..].trim_start().strip_prefix(':').ok_or(INVALID)?;
        let mut values =
            serde_json::Deserializer::from_str(value).into_iter::<serde::de::IgnoredAny>();
        values.next().ok_or(INVALID)?.map_err(|_| INVALID)?;
        let end = text.len() - value.len() + values.byte_offset();
        let next = text.len() - text[end..].trim_start().len();
        let comma = text[next..].starts_with(',');
        if key == "statusLine" {
            let (left, right) = if comma {
                (pos, next + 1)
            } else {
                (previous.unwrap_or(pos), end)
            };
            return Ok(format!("{}{}", &text[..left], &text[right..]));
        }
        if !comma {
            return Err(CHANGED.into());
        }
        previous = Some(next);
        pos = next + 1;
    }
}

/// Reads, or turns on or off, the status line of Claude Code. Each failure
/// is `failedPrecondition`.
pub fn status_line(program: &Path, change: Option<bool>) -> Result<StatusLine, EngineError> {
    static EDIT: Mutex<()> = Mutex::new(());
    let _guard = EDIT.lock().map_err(|_| EngineError::failed(INVALID))?;
    Locations::user()
        .and_then(|locations| configure(&locations.claude, program, change))
        .map_err(EngineError::failed)
}

fn configure(folder: &Path, program: &Path, change: Option<bool>) -> Result<StatusLine, String> {
    let path = folder.join("settings.json");
    let receipt = folder.join(".vvorkflow-status-line");
    let passthrough = command(program, " --passthrough")?;
    let command = command(program, "")?;
    let field = json!({"type":"command","command":command});
    let before = read(&path)?;
    let text = before.as_deref().unwrap_or("{}\n");
    let mut settings = object(text)?;
    let existing = settings.get("statusLine");
    let marker = read(&receipt)?;
    let created = marker.as_deref() == Some(&format!("created\n{command}"));
    let managed = existing == Some(&field)
        && (created || marker.as_deref() == Some(&format!("existing\n{command}")));
    let state = if managed {
        "managed"
    } else if existing.is_some() {
        "custom"
    } else {
        "off"
    };
    let mut result = StatusLine {
        path: path.display().to_string(),
        command,
        passthrough,
        state,
    };
    let Some(enable) = change else {
        return Ok(result);
    };
    if (enable && existing.is_some()) || (!enable && !managed) {
        return Err(CHANGED.into());
    }
    // Keep the original representation of unrelated fields, including large
    // integers, whitespace and escapes. Remove only the exact entry we added.
    let start = text.find('{').ok_or(INVALID)? + 1;
    let entry = format!("\n  \"statusLine\": {field}");
    let next = if enable {
        let comma = if settings.as_object().unwrap().is_empty() {
            ""
        } else {
            ","
        };
        settings["statusLine"] = field;
        format!("{}{entry}{comma}{}", &text[..start], &text[start..])
    } else {
        settings.as_object_mut().unwrap().remove("statusLine");
        remove_field(text, start)?
    };
    if next.len() as u64 > LIMIT || object(&next)? != settings {
        return Err(INVALID.into());
    }
    fs::create_dir_all(folder).map_err(|_| INVALID)?;
    if !enable && created && settings == json!({}) {
        if read(&path)? != before {
            return Err(CHANGED.into());
        }
        fs::remove_file(&path).map_err(|_| INVALID)?;
        fs::remove_file(&receipt).map_err(|_| INVALID)?;
        result.state = "off";
        return Ok(result);
    }
    let file = crate::atomic_file::Staged::new(&path, next.as_bytes()).map_err(|_| INVALID)?;
    if read(&path)? != before {
        return Err(CHANGED.into());
    }
    if enable {
        let kind = if before.is_none() {
            "created"
        } else {
            "existing"
        };
        let marker = format!("{kind}\n{}", result.command);
        crate::atomic_file::Staged::new(&receipt, marker.as_bytes())
            .map_err(|_| INVALID)?
            .create(&receipt)
            .map_err(|_| "Existing status line record. Check .vvorkflow-status-line.")?;
    }
    let saved = if before.is_none() {
        file.create(&path)
    } else {
        file.replace(&path)
    };
    if saved.is_err() {
        if enable {
            let _ = fs::remove_file(&receipt);
        }
        return Err(CHANGED.into());
    }
    if !enable {
        let _ = fs::remove_file(receipt);
    }
    result.state = if enable { "managed" } else { "off" };
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    use std::io::Write;

    // Claude Code sends UTF-8 JSON. The command must pass it to the server
    // byte for byte, with no byte order mark and no replaced characters.
    #[cfg(windows)]
    #[test]
    fn the_windows_command_passes_the_input_unchanged() {
        use std::process::{Command, Stdio};
        let tmp = tempfile::tempdir().unwrap();
        let echo = tmp.path().join("it's echo.cmd");
        fs::write(&echo, "@findstr \"^\"\r\n").unwrap();
        let input = "{\"model\":{\"display_name\":\"Opus 한글\"},\"cwd\":\"C:\\\\문서\"}\n";
        let mut child = Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", &command(&echo, "").unwrap()])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(input.as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        let text = String::from_utf8(output.stdout).unwrap();
        assert_eq!(text.replace("\r\n", "\n"), input);
    }

    #[test]
    fn consent_and_removal_preserve_settings_and_reject_edits() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("claude");
        let program = tmp.path().join("owner's tools/vvorkflow-server");
        let path = dir.join("settings.json");
        let apply = |value| configure(&dir, &program, value);
        assert_eq!(apply(None).unwrap().state, "off");
        assert!(!dir.exists());
        assert_eq!(apply(Some(true)).unwrap().state, "managed");
        let generated = fs::read_to_string(&path).unwrap();
        assert!(apply(Some(true)).is_err());
        assert_eq!(apply(Some(false)).unwrap().state, "off");
        assert!(!path.exists());
        let original =
            " {\n \"permissions\": { \"allow\": [] }, \"n\": 1234567890123456789012345\n}\n";
        fs::write(&path, original).unwrap();
        apply(Some(true)).unwrap();
        apply(Some(false)).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        for other in [
            &generated[..],
            r#"{"statusLine":null}"#,
            r#"{"statusLine":{"command":"custom"}}"#,
            "[]",
            "{",
        ] {
            fs::write(&path, other).unwrap();
            assert!(apply(Some(true)).is_err());
            assert!(apply(Some(false)).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), other);
        }
        fs::write(&path, original).unwrap();
        apply(Some(true)).unwrap();
        let mut other = object(&fs::read_to_string(&path).unwrap()).unwrap();
        other["other"] = json!({"statusLine":"nested","number":3});
        fs::write(&path, serde_json::to_string_pretty(&other).unwrap()).unwrap();
        apply(Some(false)).unwrap();
        other.as_object_mut().unwrap().remove("statusLine");
        assert_eq!(object(&fs::read_to_string(&path).unwrap()).unwrap(), other);
        apply(Some(true)).unwrap();
        let edited = fs::read_to_string(&path)
            .unwrap()
            .replace("usage claude", "edited");
        fs::write(&path, &edited).unwrap();
        assert_eq!(apply(None).unwrap().state, "custom");
        assert!(apply(Some(false)).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), edited);
    }
}
