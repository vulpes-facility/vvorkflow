fn main() {
    // The app manifest makes each command of the app a permission, so that a
    // capability file allows it (`allow-<command>`), as the plugin commands.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "request",
            "stream",
            "media_base",
            "read_document",
            "set_menus",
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
            "read_agent_instruction",
            "local_access",
            "pair_device",
            "pairing_decision",
            "add_engine",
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
