// portable-pty looks next to the engine for Microsoft's ConPTY. Tauri copies
// the matching host, DLL and notice to both the build and the installation.
#[cfg(windows)]
fn stage_conpty() -> std::io::Result<()> {
    use conpty_bin_vendored::{CONPTY_DLL, MICROSOFT_LICENSE, OPENCONSOLE_EXE};
    use std::fs;

    let folder = std::path::Path::new("binaries/conpty");
    fs::create_dir_all(folder)?;
    let mut written = false;
    for (name, bytes) in [
        ("conpty.dll", CONPTY_DLL),
        ("OpenConsole.exe", OPENCONSOLE_EXE),
        ("LICENSE-conpty.txt", MICROSOFT_LICENSE.as_bytes()),
    ] {
        let path = folder.join(name);
        // tauri-build watches its resources. Leave unchanged inputs alone.
        if fs::read(&path).as_deref().ok() != Some(bytes) {
            fs::write(path, bytes)?;
            written = true;
        }
    }
    // A new version of the crate brings new binaries. The app takes them only
    // with a valid Authenticode signature of Microsoft.
    let binaries = [folder.join("conpty.dll"), folder.join("OpenConsole.exe")];
    if written && let Err(error) = check_microsoft_signatures(&binaries) {
        for path in &binaries {
            let _ = fs::remove_file(path);
        }
        return Err(error);
    }
    Ok(())
}

/// Checks the Authenticode signature of each file with Windows PowerShell:
/// the status is `Valid`, and the signer is Microsoft Corporation.
#[cfg(windows)]
fn check_microsoft_signatures(paths: &[std::path::PathBuf]) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind};

    let list = paths
        .iter()
        .map(|path| format!("'{}'", path.display()))
        .collect::<Vec<_>>()
        .join(",");
    let script = format!(
        "$ErrorActionPreference = 'Stop'; \
         Get-AuthenticodeSignature -LiteralPath {list} | \
         ForEach-Object {{ '{{0}}|{{1}}' -f $_.Status, $_.SignerCertificate.Subject }}"
    );
    // A PowerShell 7 parent gives its module path, which Windows PowerShell
    // cannot load: let it use its own.
    let output = std::process::Command::new("powershell.exe")
        .env_remove("PSModulePath")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &script,
        ])
        .output()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let lines: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
    let signed = |line: &&str| {
        line.split_once('|').is_some_and(|(status, subject)| {
            status == "Valid"
                && subject
                    .split(", ")
                    .any(|part| part == "O=Microsoft Corporation")
        })
    };
    if output.status.success() && lines.len() == paths.len() && lines.iter().all(signed) {
        return Ok(());
    }
    Err(Error::new(
        ErrorKind::InvalidData,
        format!(
            "the ConPTY binaries need a valid Authenticode signature of Microsoft: {paths:?} gave {text:?} {:?}",
            String::from_utf8_lossy(&output.stderr)
        ),
    ))
}

fn main() {
    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        stage_conpty().expect("cannot stage the Windows console host");
    }

    // The app manifest makes each command of the app a permission, so that a
    // capability file allows it (`allow-<command>`), as the plugin commands.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "pc_list",
            "pc_pair",
            "pc_decide",
            "pc_connect",
            "pc_disconnect",
            "pc_forget",
            "pc_drafts",
            "pc_resume",
            "request",
            "stream",
            "media_base",
            "read_document",
            "set_menus",
            "read_terminal_selection",
            "ack",
            "startup_folders",
            "new_window",
            "claim_workspace",
            "open_link",
            "external_terminals",
            "open_external_terminal",
            "open_external_entry",
            "list_engines",
            "device_certificate",
            "agent_home",
            "pager_hooks",
            "claude_status_line",
            "check_mail_plugin",
            "read_agent_instruction",
            "local_access",
            "pair_device",
            "pairing_decision",
            "add_engine",
            "authorize_engine",
            "engine_drafts",
            "remove_engine",
            "use_engine",
            "read_settings",
            "write_settings",
            "browser_open",
            "browser_place",
            "browser_navigate",
            "browser_history",
            "browser_close",
            "check_update",
            "install_update",
        ]),
    ))
    .expect("the Tauri build step runs");
}
