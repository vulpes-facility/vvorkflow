fn main() {
    // The app manifest makes each command of the app a permission, so that a
    // capability file allows it (`allow-<command>`), as the plugin commands.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "request",
            "stop_other_engine",
            "stream",
            "ack",
            "startup_folders",
            "open_link",
        ]),
    ))
    .expect("the Tauri build step runs");
}
