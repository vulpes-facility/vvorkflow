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
    Ok(())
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
