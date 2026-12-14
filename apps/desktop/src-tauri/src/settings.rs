//! The settings of the app (`docs/architecture.md`, "Tools", "Settings"), in
//! `settings.json` of the config folder of the app.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use vvorkflow_protocol::{EngineError, ErrorCode};

/// The color theme of the app.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ColorTheme {
    /// The theme of the system.
    #[default]
    System,
    Light,
    Dark,
}

/// The settings of the app. A setting that a file does not have takes its
/// default.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub associations: std::collections::BTreeMap<String, String>,
    pub hotkeys: std::collections::BTreeMap<String, String>,
    pub color_theme: ColorTheme,
    /// Whether the terminals keep a text for screen readers.
    pub terminal_screen_reader: bool,
    /// The name of the profile of a new terminal, or none for the default
    /// profile of the engine.
    pub terminal_profile: Option<String>,
    /// The id of the terminal app that opens a folder outside the app, or
    /// none for the default app of the operating system.
    pub external_terminal: Option<String>,
}

/// The settings, and the file that keeps them.
pub struct SettingsFile {
    file: PathBuf,
    current: Mutex<Settings>,
}

impl SettingsFile {
    /// The settings of `file`. A file that is missing or that the app cannot
    /// read gives the defaults.
    pub fn load(file: PathBuf) -> SettingsFile {
        let current = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        SettingsFile {
            file,
            current: Mutex::new(current),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Settings> {
        self.current
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn read(&self) -> Settings {
        self.lock().clone()
    }

    /// Keeps new settings: it writes a new file, and then puts it in the
    /// place of the file, so that a stop of the app leaves the old settings
    /// or the new ones. Fails when the app cannot write it
    /// (`failedPrecondition`), and then keeps the old settings.
    pub fn write(&self, settings: Settings) -> Result<Settings, EngineError> {
        let mut current = self.lock();
        let failed = |message: std::io::Error| EngineError {
            code: ErrorCode::FailedPrecondition,
            message: format!(
                "The app cannot keep the settings in {}: {message}.",
                self.file.display()
            ),
        };
        if let Some(folder) = self.file.parent() {
            std::fs::create_dir_all(folder).map_err(failed)?;
        }
        let next = self.file.with_extension("json.new");
        let bytes = serde_json::to_vec_pretty(&settings)
            .map_err(std::io::Error::other)
            .map_err(failed)?;
        std::fs::write(&next, bytes).map_err(failed)?;
        std::fs::rename(&next, &self.file).map_err(failed)?;
        *current = settings.clone();
        Ok(settings)
    }
}

#[cfg(test)]
mod tests {
    use super::{ColorTheme, Settings, SettingsFile};

    #[test]
    fn the_settings_stay_after_a_start_and_a_missing_one_takes_its_default() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("config").join("settings.json");
        let first = SettingsFile::load(file.clone());
        assert_eq!(first.read(), Settings::default());
        let changed = Settings {
            associations: [("foo".to_owned(), "Rust".to_owned())].into(),
            hotkeys: [("markdown-preview".to_owned(), "ctrl+shift+k".to_owned())].into(),
            color_theme: ColorTheme::Light,
            terminal_screen_reader: true,
            terminal_profile: Some("bash".to_owned()),
            external_terminal: Some("com.googlecode.iterm2".to_owned()),
        };
        first.write(changed.clone()).unwrap();
        assert_eq!(SettingsFile::load(file.clone()).read(), changed);

        std::fs::write(&file, r#"{"colorTheme":"dark"}"#).unwrap();
        let partial = SettingsFile::load(file.clone()).read();
        assert_eq!(partial.color_theme, ColorTheme::Dark);
        assert!(!partial.terminal_screen_reader);
        assert_eq!(partial.terminal_profile, None);
        std::fs::write(&file, "not json").unwrap();
        assert_eq!(SettingsFile::load(file).read(), Settings::default());
    }
}
