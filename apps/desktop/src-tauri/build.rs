// portable-pty looks next to the engine for Microsoft's ConPTY. Tauri copies
// the matching host, DLL and notice to both the build and the installation.
#[cfg(windows)]
fn stage_conpty() -> std::io::Result<()> {
    use conpty_bin_vendored::{CONPTY_DLL, MICROSOFT_LICENSE, OPENCONSOLE_EXE};
    use std::fs;

    let folder = std::path::Path::new("binaries/conpty");
    fs::create_dir_all(folder)?;
    for (name, bytes) in [
        ("conpty.dll", CONPTY_DLL),
        ("OpenConsole.exe", OPENCONSOLE_EXE),
        ("LICENSE-conpty.txt", MICROSOFT_LICENSE.as_bytes()),
    ] {
        let path = folder.join(name);
        // tauri-build watches its resources. Leave unchanged inputs alone.
        if fs::read(&path).as_deref().ok() != Some(bytes) {
            fs::write(path, bytes)?;
        }
    }
    // The app takes the binaries only with a valid Authenticode signature of
    // Microsoft. The stamp holds the digest of the binaries that passed the
    // check, and comes only after it: a build that stops between the staging
    // and the check leaves no stamp, so the next build checks them.
    let stamp = folder.join("verified.sha256");
    println!("cargo:rerun-if-changed={}", stamp.display());
    let digest = verified_digest(&[CONPTY_DLL, OPENCONSOLE_EXE]);
    if fs::read_to_string(&stamp).ok().as_deref() == Some(digest.as_str()) {
        return Ok(());
    }
    let _ = fs::remove_file(&stamp);
    let binaries = [folder.join("conpty.dll"), folder.join("OpenConsole.exe")];
    if let Err(error) = check_microsoft_signatures(&binaries) {
        for path in &binaries {
            let _ = fs::remove_file(path);
        }
        return Err(error);
    }
    fs::write(stamp, digest)
}

/// The SHA-256 digest of the bytes of each binary, in hexadecimal, one line
/// for each binary.
#[cfg(windows)]
fn verified_digest(binaries: &[&[u8]]) -> String {
    use sha2::{Digest, Sha256};
    binaries
        .iter()
        .map(|bytes| format!("{:x}\n", Sha256::digest(bytes)))
        .collect()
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
            "pc_check_copy",
            "pc_open_copy",
            "pc_cancel_copy",
            "pc_drafts",
            "pc_resume",
            "check_release",
            "open_release_page",
            "request",
            "pager_engines",
            "pager_request",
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
            "remote_file_class",
            "external_entry_apps",
            "inspect_dropped_paths",
            "import_dropped_entries",
            "pick_folder",
            "start_transfer",
            "transfer_state",
            "answer_transfer",
            "cancel_transfer",
            "list_engines",
            "device_certificate",
            "agent_home",
            "pager_hooks",
            "claude_status_line",
            "check_mail_plugin",
            "read_agent_instruction",
            "local_access",
            "local_sharing",
            "pair_device",
            "pairing_decision",
            "add_engine",
            "authorize_engine",
            "engine_drafts",
            "remove_engine",
            "switch_workspace",
            "create_engine_workspace",
            "browse_engine_folder",
            "open_engine_folder",
            "focus_engine_folder",
            "focus_workspace",
            "open_workspace_window",
            "list_workspaces",
            "forget_workspace",
            "bootstrap",
            "surface_display",
            "remember_layout",
            "read_settings",
            "write_settings",
            "browser_open",
            "browser_place",
            "browser_navigate",
            "browser_history",
            "browser_close",
            "check_update",
            "install_update",
            "quit_app",
            "cancel_quit",
            "about_app",
            "third_party_notices",
        ]),
    ))
    .expect("the Tauri build step runs");
}
