# gst-plugin-tauri

The Tauri CLI puts a prebuilt GStreamer plugin, `libgsttauriasset.so`, in each Linux package of the desktop app.\
This folder holds the manifest, the lock file and the license files of the plugin, from the tag `gst-plugin-tauri-v0.0.2` of [tauri-gstreamer-plugin](https://github.com/tauri-apps/tauri-gstreamer-plugin).\
`third-party/notices.mjs` writes the notices of the crates in the plugin from them, through the license gate of `third-party/about.toml`.

The Tauri CLI 2.13.0 downloads this release (`crates/tauri-bundler/src/bundle/linux/gst_plugin.rs` of the tag `tauri-cli-v2.13.0`).\
When the CLI changes, `notices.mjs` stops until `gstPlugin` in it names the release of the plugin of the new CLI.\
Then copy `Cargo.toml`, `Cargo.lock`, `LICENSE-MIT` and `LICENSE-APACHE-2.0` of that release here, and keep the `[workspace]` table.
