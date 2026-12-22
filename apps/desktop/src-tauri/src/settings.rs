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

/// The settings of the app. A setting that a file does not have takes its
/// default.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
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
    /// Whether the terminals keep a text for screen readers.
    pub terminal_screen_reader: bool,
    /// The name of the profile of a new terminal, or none for the default
    /// profile of the engine.
    pub terminal_profile: Option<String>,
    /// The id of the terminal app that opens a folder outside the app, or
    /// none for the default app of the operating system.
    pub external_terminal: Option<String>,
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
            terminal_screen_reader: false,
            terminal_profile: None,
            external_terminal: None,
        }
    }
}

impl Settings {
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
    pub fn write(&self, mut settings: Settings) -> Result<Settings, EngineError> {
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
            terminal_screen_reader: true,
            terminal_profile: Some("bash".to_owned()),
            external_terminal: Some("com.googlecode.iterm2".to_owned()),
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
        assert!(!partial.terminal_screen_reader);
        assert_eq!(partial.terminal_profile, None);
        std::fs::write(&file, "not json").unwrap();
        assert_eq!(SettingsFile::load(file).read(), Settings::default());
    }
}
