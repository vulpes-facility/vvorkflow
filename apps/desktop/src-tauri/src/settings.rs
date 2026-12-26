//! The settings of the app (`docs/architecture.md`, "Tools", "Settings"), in
//! `settings.json` of the config folder of the app.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use vvorkflow_protocol::{EditorWhitespace, EngineError, ErrorCode};

/// How Pager groups the live agents in the side bar.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PagerAgentGrouping {
    #[default]
    Workspace,
    Machine,
    None,
}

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

/// The user opened one external checkout for this project on this engine.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeApproval {
    pub engine: Option<String>,
    pub project: String,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentCommand {
    pub program: String,
    pub args: AgentArguments,
}

// Keep old per-argument settings intact until the user edits them. Only the
// connected engine knows which shell will interpret the combined line.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum AgentArguments {
    Line(String),
    List(Vec<String>),
}

/// The shape of a terminal cursor. It does not blink.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CursorStyle {
    #[default]
    Block,
    Bar,
    Underline,
}

/// The zoom levels of the workbench windows (docs/architecture/workbench.md,
/// "Zoom").
const WINDOW_ZOOM: std::ops::RangeInclusive<i8> = -4..=5;

/// The settings of the app. A setting that a file does not have takes its
/// default.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub worktree_root: Option<String>,
    pub approved_worktrees: Vec<WorktreeApproval>,
    pub associations: std::collections::BTreeMap<String, String>,
    pub agent_commands: std::collections::BTreeMap<String, AgentCommand>,
    pub hotkeys: std::collections::BTreeMap<String, String>,
    pub color_theme: ColorTheme,
    /// Skip the local idle delay after the last client and session leave.
    pub stop_engine_when_idle: bool,
    /// Whether a file that a single click, a match of the search or Quick
    /// Open opens shows in the preview tab of its group.
    pub preview_tabs: bool,
    pub pager_agent_grouping: PagerAgentGrouping,
    /// Whether the terminals keep a text for screen readers.
    pub terminal_screen_reader: bool,
    pub editor_font_family: Option<String>,
    pub editor_font_size: Option<u8>,
    pub editor_line_height: Option<f64>,
    pub editor_word_wrap: bool,
    pub editor_tab_size: Option<u8>,
    pub editor_whitespace: EditorWhitespace,
    pub terminal_font_family: Option<String>,
    pub terminal_font_size: Option<u8>,
    pub terminal_line_height: Option<f64>,
    pub terminal_scrollback: Option<u32>,
    pub terminal_cursor_style: CursorStyle,
    /// The name of the profile of a new terminal, or none for the default
    /// profile of the engine.
    pub terminal_profile: Option<String>,
    /// The id of the terminal app that opens a folder outside the app, or
    /// none for the default app of the operating system.
    pub external_terminal: Option<String>,
    /// The zoom level of the workbench windows, from -4 to 5, or none for
    /// level 0. Each level is 1.2 times the level below it.
    pub window_zoom: Option<i8>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            worktree_root: None,
            approved_worktrees: Vec::new(),
            associations: Default::default(),
            agent_commands: Default::default(),
            hotkeys: Default::default(),
            color_theme: ColorTheme::default(),
            stop_engine_when_idle: false,
            preview_tabs: true,
            pager_agent_grouping: PagerAgentGrouping::default(),
            terminal_screen_reader: false,
            editor_font_family: None,
            editor_font_size: None,
            editor_line_height: None,
            editor_word_wrap: false,
            editor_tab_size: None,
            editor_whitespace: EditorWhitespace::default(),
            terminal_font_family: None,
            terminal_font_size: None,
            terminal_line_height: None,
            terminal_scrollback: None,
            terminal_cursor_style: CursorStyle::default(),
            terminal_profile: None,
            external_terminal: None,
            window_zoom: None,
        }
    }
}

impl Settings {
    // Keep the other fields of a settings file when one appearance value
    // has a wrong type, an unknown enum variant or a value outside its range.
    fn from_file(bytes: &[u8]) -> Option<Self> {
        let mut fields: serde_json::Map<String, serde_json::Value> =
            serde_json::from_slice(bytes).ok()?;
        fields.retain(|key, value| {
            let single = serde_json::json!({(key):value});
            serde_json::from_value::<Self>(single).is_ok_and(|item| item.validate().is_ok())
        });
        serde_json::from_value(serde_json::Value::Object(fields)).ok()
    }

    fn validate(&self) -> Result<(), EngineError> {
        let invalid = |message: &str| EngineError {
            code: ErrorCode::InvalidArgument,
            message: message.to_owned(),
        };
        for font in [&self.editor_font_family, &self.terminal_font_family]
            .into_iter()
            .flatten()
        {
            if font.chars().count() > 256 {
                return Err(invalid("Use at most 256 characters for a font family."));
            }
        }
        for size in [self.editor_font_size, self.terminal_font_size]
            .into_iter()
            .flatten()
        {
            if !(10..=32).contains(&size) {
                return Err(invalid("Use a font size from 10 to 32 pixels."));
            }
        }
        if self
            .editor_line_height
            .is_some_and(|h| !(1.0..=2.5).contains(&h))
        {
            return Err(invalid("Use an editor line height from 1 to 2.5."));
        }
        if self
            .terminal_line_height
            .is_some_and(|h| !(1.0..=2.0).contains(&h))
        {
            return Err(invalid("Use a terminal line height from 1 to 2."));
        }
        if self
            .window_zoom
            .is_some_and(|level| !WINDOW_ZOOM.contains(&level))
        {
            return Err(invalid("Use a window zoom level from -4 to 5."));
        }
        if self.editor_tab_size.is_some_and(|n| !(1..=8).contains(&n)) {
            return Err(invalid("Use a tab size from 1 to 8 columns."));
        }
        if self
            .terminal_scrollback
            .is_some_and(|n| !(500..=50_000).contains(&n))
        {
            return Err(invalid(
                "Keep from 500 to 50000 lines in terminal scrollback.",
            ));
        }
        Ok(())
    }

    /// The zoom factor of the workbench windows.
    pub fn zoom_factor(&self) -> f64 {
        1.2_f64.powi(self.window_zoom.unwrap_or(0).into())
    }

    /// Only app settings can grant access. A repository or workspace file cannot.
    pub fn scope_folder(&self, open: &mut vvorkflow_protocol::OpenFolder, engine: Option<&str>) {
        open.worktree_root = if engine.is_none() {
            self.worktree_root.clone()
        } else {
            None
        };
        open.approved = self
            .approved_worktrees
            .iter()
            .filter(|entry| entry.engine.as_deref() == engine && entry.project == open.path)
            .map(|entry| entry.path.clone())
            .collect();
    }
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
            .and_then(|bytes| Settings::from_file(&bytes))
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

    /// The zoom factor of the workbench windows.
    pub fn zoom_factor(&self) -> f64 {
        self.lock().zoom_factor()
    }

    /// Keeps new settings: it writes a new file, and then puts it in the
    /// place of the file, so that a stop of the app leaves the old settings
    /// or the new ones. Fails when the app cannot write it
    /// (`failedPrecondition`), and then keeps the old settings.
    pub fn write(&self, mut settings: Settings) -> Result<Settings, EngineError> {
        settings.validate()?;
        let mut current = self.lock();
        let failed = |message: std::io::Error| EngineError {
            code: ErrorCode::FailedPrecondition,
            message: format!(
                "The app cannot keep the settings in {}: {message}.",
                self.file.display()
            ),
        };
        if current.worktree_root != settings.worktree_root
            && let Some(base) = &mut settings.worktree_root
        {
            // The engine reads this text back as a real path, with no
            // call to the file system.
            let path = vvorkflow_engine::RealPath::resolve(&*base).map_err(failed)?;
            if !path.as_path().is_dir() {
                return Err(EngineError {
                    code: ErrorCode::InvalidArgument,
                    message: "Select a folder for linked worktrees.".into(),
                });
            }
            *base = path.as_str().to_owned();
        }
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

    /// Forgets the settings that only a removed engine uses: the worktrees
    /// that the user approved on it and its agent commands.
    pub fn forget_engine(&self, id: &str) -> Result<(), EngineError> {
        let current = self.read();
        let mut settings = current.clone();
        settings
            .approved_worktrees
            .retain(|entry| entry.engine.as_deref() != Some(id));
        let prefix = format!("{id}:");
        settings
            .agent_commands
            .retain(|key, _| !key.starts_with(&prefix));
        if settings == current {
            return Ok(());
        }
        self.write(settings).map(drop)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::{
        AgentArguments, AgentCommand, ColorTheme, Settings, SettingsFile, WorktreeApproval,
    };

    #[test]
    fn a_removed_engine_takes_its_approved_worktrees_and_agent_commands_with_it() {
        let folder = tempfile::tempdir().unwrap();
        let file = SettingsFile::load(folder.path().join("settings.json"));
        let approval = |engine: Option<&str>| WorktreeApproval {
            engine: engine.map(str::to_owned),
            project: "/code/app".into(),
            path: "/code/app-fix".into(),
        };
        let command = || AgentCommand {
            program: "codex".into(),
            args: AgentArguments::List(vec![]),
        };
        let commands = |keys: &[&str]| -> BTreeMap<String, AgentCommand> {
            keys.iter().map(|k| (k.to_string(), command())).collect()
        };
        file.write(Settings {
            approved_worktrees: vec![approval(None), approval(Some("a")), approval(Some("b"))],
            agent_commands: commands(&["local:codex", "a:codex", "a:claude", "ab:codex"]),
            ..Settings::default()
        })
        .unwrap();
        file.forget_engine("a").unwrap();
        let again = SettingsFile::load(folder.path().join("settings.json"));
        for settings in [file.read(), again.read()] {
            assert_eq!(
                settings.approved_worktrees,
                [approval(None), approval(Some("b"))]
            );
            assert_eq!(
                settings.agent_commands,
                commands(&["local:codex", "ab:codex"])
            );
        }
    }

    #[test]
    fn invalid_appearance_fields_do_not_replace_other_settings() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("settings.json");
        std::fs::write(&path, r#"{"editorFontSize":999,"editorLineHeight":0.7,"editorWordWrap":true,"terminalCursorStyle":"unknown","terminalFontSize":18,"colorTheme":"dark","windowZoom":6}"#).unwrap();
        let file = SettingsFile::load(path);
        let good = Settings {
            editor_word_wrap: true,
            terminal_font_size: Some(18),
            color_theme: ColorTheme::Dark,
            ..Settings::default()
        };
        assert_eq!(file.read(), good);
        for bad in [
            Settings {
                editor_font_size: Some(9),
                ..good.clone()
            },
            Settings {
                terminal_font_family: Some("a".repeat(257)),
                ..good.clone()
            },
            Settings {
                terminal_line_height: Some(f64::NAN),
                ..good.clone()
            },
            Settings {
                editor_line_height: Some(2.51),
                ..good.clone()
            },
            Settings {
                editor_tab_size: Some(0),
                ..good.clone()
            },
            Settings {
                terminal_scrollback: Some(499),
                ..good.clone()
            },
            Settings {
                window_zoom: Some(-5),
                ..good.clone()
            },
        ] {
            assert_eq!(
                file.write(bad).unwrap_err().code,
                vvorkflow_protocol::ErrorCode::InvalidArgument
            );
            assert_eq!(file.read(), good);
        }
    }

    #[test]
    fn each_window_zoom_level_is_a_factor_of_one_point_two() {
        let factor = |level| {
            Settings {
                window_zoom: level,
                ..Settings::default()
            }
            .zoom_factor()
        };
        assert_eq!(factor(None), 1.0);
        assert!((factor(Some(1)) - 1.2).abs() < 1e-9);
        assert!((factor(Some(-4)) - 1.0 / 1.2_f64.powi(4)).abs() < 1e-9);
        assert!((factor(Some(5)) - 2.48832).abs() < 1e-9);
    }

    #[test]
    fn old_agent_arguments_do_not_reset_the_rest_of_the_settings() {
        let settings: Settings = serde_json::from_str(
            r#"{"colorTheme":"dark","agentCommands":{"local:codex":{"program":"codex","args":["--profile","my profile"]}}}"#,
        ).unwrap();
        assert_eq!(settings.color_theme, ColorTheme::Dark);
        assert_eq!(
            settings.agent_commands["local:codex"].args,
            super::AgentArguments::List(vec!["--profile".into(), "my profile".into()])
        );
    }

    #[test]
    fn the_settings_stay_after_a_start_and_a_missing_one_takes_its_default() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("config").join("settings.json");
        let first = SettingsFile::load(file.clone());
        assert_eq!(first.read(), Settings::default());
        let changed = Settings {
            worktree_root: Some(
                folder
                    .path()
                    .canonicalize()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned(),
            ),
            approved_worktrees: vec![super::WorktreeApproval {
                engine: None,
                project: "/code/app".into(),
                path: "/code/other".into(),
            }],
            associations: [("foo".to_owned(), "Rust".to_owned())].into(),
            agent_commands: [(
                "local:codex".into(),
                super::AgentCommand {
                    program: "/usr/bin/codex".into(),
                    args: super::AgentArguments::Line("--profile review".into()),
                },
            )]
            .into(),
            hotkeys: [("markdown-preview".to_owned(), "ctrl+shift+k".to_owned())].into(),
            color_theme: ColorTheme::Light,
            stop_engine_when_idle: true,
            preview_tabs: false,
            pager_agent_grouping: super::PagerAgentGrouping::Machine,
            terminal_screen_reader: true,
            terminal_profile: Some("bash".to_owned()),
            external_terminal: Some("com.googlecode.iterm2".to_owned()),
            editor_line_height: Some(1.7),
            terminal_scrollback: Some(50_000),
            window_zoom: Some(5),
            ..Settings::default()
        };
        let mut open = vvorkflow_protocol::OpenFolder {
            path: "/code/app".into(),
            ..Default::default()
        };
        changed.scope_folder(&mut open, None);
        assert_eq!(open.approved, ["/code/other"]);
        assert_eq!(open.worktree_root, changed.worktree_root);
        changed.scope_folder(&mut open, Some("remote"));
        assert!(open.approved.is_empty());
        assert!(open.worktree_root.is_none());
        open.path = "/code/another".into();
        changed.scope_folder(&mut open, None);
        assert!(open.approved.is_empty());
        first.write(changed.clone()).unwrap();
        assert_eq!(SettingsFile::load(file.clone()).read(), changed);

        std::fs::write(&file, r#"{"colorTheme":"dark"}"#).unwrap();
        let partial = SettingsFile::load(file.clone()).read();
        assert_eq!(partial.color_theme, ColorTheme::Dark);
        assert!(!partial.stop_engine_when_idle);
        assert!(partial.preview_tabs);
        assert_eq!(
            partial.pager_agent_grouping,
            super::PagerAgentGrouping::Workspace
        );
        assert!(!partial.terminal_screen_reader);
        assert_eq!(partial.terminal_profile, None);
        std::fs::write(&file, "not json").unwrap();
        assert_eq!(SettingsFile::load(file).read(), Settings::default());
    }
}
