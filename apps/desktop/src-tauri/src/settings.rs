//! The settings of the app (`docs/architecture.md`, "Tools", "Settings"), in
//! `settings.json` of the config folder of the app.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
// The protocol owns the schema of an agent command, which the local engine
// also keeps (`agent.setCommands`).
use vvorkflow_protocol::{AgentCommand, AgentCommands, EditorWhitespace, EngineError};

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
    /// Last extensions that open in the default app from a terminal link.
    pub terminal_default_app_extensions: Vec<String>,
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
            terminal_default_app_extensions: vec!["html".into(), "htm".into()],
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
        for font in [&self.editor_font_family, &self.terminal_font_family]
            .into_iter()
            .flatten()
        {
            if font.chars().count() > 256 {
                return Err(EngineError::invalid(
                    "Use at most 256 characters for a font family.",
                ));
            }
        }
        for size in [self.editor_font_size, self.terminal_font_size]
            .into_iter()
            .flatten()
        {
            if !(10..=32).contains(&size) {
                return Err(EngineError::invalid(
                    "Use a font size from 10 to 32 pixels.",
                ));
            }
        }
        if self
            .editor_line_height
            .is_some_and(|h| !(1.0..=2.5).contains(&h))
        {
            return Err(EngineError::invalid(
                "Use an editor line height from 1 to 2.5.",
            ));
        }
        if self
            .terminal_line_height
            .is_some_and(|h| !(1.0..=2.0).contains(&h))
        {
            return Err(EngineError::invalid(
                "Use a terminal line height from 1 to 2.",
            ));
        }
        if self
            .window_zoom
            .is_some_and(|level| !WINDOW_ZOOM.contains(&level))
        {
            return Err(EngineError::invalid(
                "Use a window zoom level from -4 to 5.",
            ));
        }
        if self.editor_tab_size.is_some_and(|n| !(1..=8).contains(&n)) {
            return Err(EngineError::invalid("Use a tab size from 1 to 8 columns."));
        }
        if self
            .terminal_scrollback
            .is_some_and(|n| !(500..=50_000).contains(&n))
        {
            return Err(EngineError::invalid(
                "Keep from 500 to 50000 lines in terminal scrollback.",
            ));
        }
        Ok(())
    }

    /// The zoom factor of the workbench windows.
    pub fn zoom_factor(&self) -> f64 {
        1.2_f64.powi(self.window_zoom.unwrap_or(0).into())
    }

    /// The commands of the agent programs of the local engine (the entries
    /// `local:<agent>`), which that engine keeps for its launches
    /// (`agent.setCommands`).
    pub fn local_agent_commands(&self) -> AgentCommands {
        AgentCommands::of_entries(&self.agent_commands, "local:")
    }

    /// Replace all hints from the WebView. The server intersects these
    /// approvals with the projects that the active engine actually opens.
    pub fn scope_resume(
        &self,
        resume: &mut vvorkflow_protocol::ResumeWorkspace,
        engine: Option<&str>,
    ) {
        let mut projects = std::collections::BTreeMap::<String, Vec<String>>::new();
        for entry in &self.approved_worktrees {
            if entry.engine.as_deref() == engine {
                projects
                    .entry(entry.project.clone())
                    .or_default()
                    .push(entry.path.clone());
            }
        }
        resume.worktree_root = if engine.is_none() {
            self.worktree_root.clone()
        } else {
            None
        };
        resume.approvals = projects
            .into_iter()
            .map(|(project, paths)| vvorkflow_protocol::ProjectApprovals { project, paths })
            .collect();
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

/// Who changed the settings: the window with this label, which has the new
/// settings already, or the app core itself (`None`).
pub type Writer<'a> = Option<&'a str>;

/// Tells the windows that the settings changed. The app sets it, so that
/// this module knows no windows.
type Notice = Box<dyn Fn(Writer<'_>) + Send + Sync>;

/// The settings, and the file that keeps them.
pub struct SettingsFile {
    file: PathBuf,
    current: Mutex<Settings>,
    notice: Option<Notice>,
}

/// A change of the approved worktrees: each entry to take away, then each
/// entry to add. The array has the entries of all engines, so a window
/// changes only its entries and keeps the others as they are now.
#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct ApprovalChange {
    add: Vec<WorktreeApproval>,
    remove: Vec<WorktreeApproval>,
}

/// The first member of `sent` that `kept` does not have, with its path,
/// where `kept` is the same value after a read into its type and back. A
/// read drops a member that its type does not have, such as `engin` in
/// place of `engine`, so this finds the members that a patch would lose.
fn unknown_member(sent: &serde_json::Value, kept: &serde_json::Value) -> Option<String> {
    use serde_json::Value;
    match (sent, kept) {
        (Value::Object(sent), Value::Object(kept)) => {
            sent.iter().find_map(|(key, value)| match kept.get(key) {
                None => Some(key.clone()),
                Some(known) => unknown_member(value, known).map(|inner| format!("{key}.{inner}")),
            })
        }
        (Value::Array(sent), Value::Array(kept)) => sent
            .iter()
            .zip(kept)
            .find_map(|(value, known)| unknown_member(value, known)),
        _ => None,
    }
}

/// The first member that `patch` names and the settings do not have, with
/// its path. `kept` is the settings after the patch, read into their type
/// and back. The check reads the patch itself, so it also finds a member
/// with `null`, which the merge takes away. The entries of a map, such as
/// `agentCommands`, have names of their own, and `null` takes an entry away,
/// also one that is not there; only the members of each entry count.
fn unknown_in_patch(patch: &serde_json::Value, kept: &serde_json::Value) -> Option<String> {
    let serde_json::Value::Object(members) = patch else {
        return None;
    };
    // A map takes an empty object as its default, and a setting of another
    // kind never does.
    let defaults = serde_json::to_value(Settings::default()).ok()?;
    members.iter().find_map(|(key, value)| {
        let Some(known) = kept.get(key) else {
            return Some(key.clone());
        };
        let map = defaults
            .get(key)
            .and_then(serde_json::Value::as_object)
            .is_some_and(serde_json::Map::is_empty);
        if !map {
            return unknown_member(value, known).map(|inner| format!("{key}.{inner}"));
        }
        let serde_json::Value::Object(entries) = value else {
            return None;
        };
        entries.iter().find_map(|(name, entry)| {
            let inner = unknown_member(entry, known.get(name)?)?;
            Some(format!("{key}.{name}.{inner}"))
        })
    })
}

/// Reads `value` into `T`, and refuses a member that `T` does not have,
/// also one with `null` or one inside an approval. A settings file keeps
/// its own read, which drops such members (`Settings::from_file`).
fn exact<T: Serialize + serde::de::DeserializeOwned>(
    value: serde_json::Value,
    prefix: &str,
) -> Result<T, EngineError> {
    let read: T =
        serde_json::from_value(value.clone()).map_err(|e| EngineError::invalid(e.to_string()))?;
    let kept = serde_json::to_value(&read).map_err(|e| EngineError::invalid(e.to_string()))?;
    match unknown_member(&value, &kept) {
        Some(path) => Err(EngineError::invalid(format!(
            "The settings have no {prefix}{path}."
        ))),
        None => Ok(read),
    }
}

/// Merges `patch` into `target` by JSON Merge Patch (RFC 7396): an object
/// merges each of its members, `null` takes the member away, and each other
/// value takes the place of the one before.
fn merge(target: &mut serde_json::Value, patch: serde_json::Value) {
    let serde_json::Value::Object(members) = patch else {
        *target = patch;
        return;
    };
    if !target.is_object() {
        *target = serde_json::Value::Object(Default::default());
    }
    let serde_json::Value::Object(fields) = target else {
        return;
    };
    for (key, value) in members {
        if value.is_null() {
            fields.remove(&key);
        } else {
            merge(fields.entry(key).or_insert(serde_json::Value::Null), value);
        }
    }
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
            notice: None,
        }
    }

    /// Calls `notice` after each change of the settings, with no lock held.
    pub fn with_notice(mut self, notice: impl Fn(Writer<'_>) + Send + Sync + 'static) -> Self {
        self.notice = Some(Box::new(notice));
        self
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

    /// Applies the patch of a window to the settings of now, so that a
    /// window with an older copy changes only the settings that it changed
    /// (`docs/architecture/workbench.md`, "Settings", rule 2). The patch is
    /// a JSON Merge Patch of the settings, except `approvedWorktrees`, which
    /// takes an [`ApprovalChange`]. Refuses a member that the settings do
    /// not have (`invalidArgument`).
    pub fn update(
        &self,
        patch: serde_json::Value,
        writer: Writer<'_>,
    ) -> Result<Settings, EngineError> {
        let serde_json::Value::Object(mut members) = patch else {
            return Err(EngineError::invalid(
                "Send the changes of the settings as an object.",
            ));
        };
        // An array, also an empty one, would replace the approvals of all
        // engines, so only an object of changes passes.
        let approvals = members
            .remove("approvedWorktrees")
            .map(|value| {
                if !value.is_object() {
                    return Err(EngineError::invalid(
                        "Add or remove approved worktrees one by one.",
                    ));
                }
                exact::<ApprovalChange>(value, "approvedWorktrees.")
            })
            .transpose()?;
        self.change(writer, |settings| {
            let mut value = serde_json::to_value(&*settings)
                .map_err(|e| EngineError::invalid(e.to_string()))?;
            let patch = serde_json::Value::Object(members);
            merge(&mut value, patch.clone());
            let next: Settings =
                serde_json::from_value(value).map_err(|e| EngineError::invalid(e.to_string()))?;
            let kept =
                serde_json::to_value(&next).map_err(|e| EngineError::invalid(e.to_string()))?;
            if let Some(path) = unknown_in_patch(&patch, &kept) {
                return Err(EngineError::invalid(format!(
                    "The settings have no {path}."
                )));
            }
            *settings = next;
            if let Some(change) = approvals {
                let approved = &mut settings.approved_worktrees;
                approved.retain(|entry| !change.remove.contains(entry));
                for entry in change.add {
                    if !approved.contains(&entry) {
                        approved.push(entry);
                    }
                }
            }
            Ok(())
        })
    }

    /// Forgets the settings that only a removed engine uses: the worktrees
    /// that the user approved on it and its agent commands.
    pub fn forget_engine(&self, id: &str) -> Result<(), EngineError> {
        let prefix = format!("{id}:");
        self.change(None, |settings| {
            settings
                .approved_worktrees
                .retain(|entry| entry.engine.as_deref() != Some(id));
            settings
                .agent_commands
                .retain(|key, _| !key.starts_with(&prefix));
            Ok(())
        })
        .map(drop)
    }

    /// Puts `settings` in the place of the settings, as a whole.
    #[cfg(test)]
    pub fn write(&self, settings: Settings) -> Result<Settings, EngineError> {
        self.change(None, |current| {
            *current = settings;
            Ok(())
        })
    }

    /// The one way to change the settings: `edit` changes a copy of the
    /// settings of now under the lock, and the file keeps the result. A
    /// change tells the windows after the lock ends; an edit that changes
    /// nothing writes nothing and tells nobody.
    fn change(
        &self,
        writer: Writer<'_>,
        edit: impl FnOnce(&mut Settings) -> Result<(), EngineError>,
    ) -> Result<Settings, EngineError> {
        let kept = {
            let mut current = self.lock();
            let mut next = current.clone();
            edit(&mut next)?;
            next.validate()?;
            self.resolve_root(&current, &mut next)?;
            // Compare the settings as the file would keep them, so that the
            // same folder in another form writes nothing and tells nobody.
            if next == *current {
                return Ok(next);
            }
            self.keep(&mut current, next)?
        };
        if let Some(notice) = &self.notice {
            notice(writer);
        }
        Ok(kept)
    }

    fn failed(&self, message: std::io::Error) -> EngineError {
        EngineError::failed(format!(
            "The app cannot keep the settings in {}: {message}.",
            self.file.display()
        ))
    }

    /// Gives a new folder of the linked worktrees as the real path that the
    /// engine reads back with no call to the file system.
    fn resolve_root(&self, current: &Settings, settings: &mut Settings) -> Result<(), EngineError> {
        if current.worktree_root != settings.worktree_root
            && let Some(base) = &mut settings.worktree_root
        {
            let path = vvorkflow_engine::RealPath::resolve(&*base).map_err(|e| self.failed(e))?;
            if !path.as_path().is_dir() {
                return Err(EngineError::invalid(
                    "Select a folder for linked worktrees.",
                ));
            }
            *base = path.as_str().to_owned();
        }
        Ok(())
    }

    /// Keeps new settings: a new file takes the place of the file at once
    /// ([`vvorkflow_server::atomic_file`]), so that a stop of the app leaves
    /// the old settings or the new ones. Fails when the app cannot write it
    /// (`failedPrecondition`), and then keeps the old settings.
    fn keep(&self, current: &mut Settings, settings: Settings) -> Result<Settings, EngineError> {
        let failed = |message| self.failed(message);
        if let Some(folder) = self.file.parent() {
            std::fs::create_dir_all(folder).map_err(failed)?;
        }
        let bytes = serde_json::to_vec_pretty(&settings)
            .map_err(std::io::Error::other)
            .map_err(failed)?;
        vvorkflow_server::atomic_file::write(&self.file, &bytes).map_err(failed)?;
        *current = settings.clone();
        Ok(settings)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::{AgentCommand, ColorTheme, Settings, SettingsFile, WorktreeApproval};
    use serde_json::json;
    use vvorkflow_protocol::{AgentArguments, ErrorCode};

    fn approval(engine: &str, path: &str) -> WorktreeApproval {
        WorktreeApproval {
            engine: Some(engine.into()),
            project: "/code/app".into(),
            path: path.into(),
        }
    }

    #[test]
    fn the_local_engine_gets_only_its_own_agent_commands() {
        let settings: Settings = serde_json::from_value(json!({"agentCommands": {
            "local:codex": {"program": "/opt/codex", "args": "-m gpt"},
            "remote-1:claude": {"program": "claude", "args": []},
        }}))
        .unwrap();
        let commands = settings.local_agent_commands();
        assert_eq!(commands.get("codex").unwrap().program, "/opt/codex");
        assert_eq!(commands.get("claude"), None);
    }

    fn command(program: &str) -> AgentCommand {
        AgentCommand {
            program: program.into(),
            args: AgentArguments::List(vec![]),
        }
    }

    // A window keeps an older copy of the settings while the app core
    // forgets an engine. Each later change of that window leaves the engine
    // forgotten (docs/architecture/workbench.md, "Settings", rule 2).
    #[test]
    fn a_window_with_an_older_copy_cannot_write_back_a_forgotten_engine() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("settings.json");
        let file = SettingsFile::load(path.clone());
        file.write(Settings {
            approved_worktrees: vec![approval("a", "/code/app-a"), approval("b", "/code/app-b")],
            agent_commands: [
                ("a:codex".to_owned(), command("codex")),
                ("b:codex".to_owned(), command("codex")),
            ]
            .into(),
            ..Settings::default()
        })
        .unwrap();
        let old = serde_json::to_value(file.read()).unwrap();
        file.forget_engine("a").unwrap();

        file.update(
            json!({"pagerAgentGrouping": "machine"}),
            Some("workbench-2"),
        )
        .unwrap();
        file.update(
            json!({"agentCommands": {"b:codex": {"program": "/usr/bin/codex", "args": []}}}),
            Some("workbench-2"),
        )
        .unwrap();
        file.update(
            json!({"approvedWorktrees": {"add": [approval("b", "/code/app-fix")]}}),
            Some("workbench-2"),
        )
        .unwrap();
        // The whole list of the older copy is no change that a window can send.
        let whole = file.update(
            json!({"approvedWorktrees": old["approvedWorktrees"]}),
            Some("workbench-2"),
        );
        assert_eq!(whole.unwrap_err().code, ErrorCode::InvalidArgument);

        for settings in [file.read(), SettingsFile::load(path.clone()).read()] {
            assert_eq!(
                settings.approved_worktrees,
                [approval("b", "/code/app-b"), approval("b", "/code/app-fix")]
            );
            assert_eq!(
                settings.agent_commands,
                [("b:codex".to_owned(), command("/usr/bin/codex"))].into()
            );
            assert_eq!(
                settings.pager_agent_grouping,
                super::PagerAgentGrouping::Machine
            );
        }
    }

    #[test]
    fn terminal_links_keep_an_empty_list_until_reset() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("settings.json");
        let file = SettingsFile::load(path.clone());
        file.update(json!({"terminalDefaultAppExtensions": []}), None)
            .unwrap();
        let reopened = SettingsFile::load(path);
        assert!(reopened.read().terminal_default_app_extensions.is_empty());
        let reset = reopened
            .update(json!({"terminalDefaultAppExtensions": null}), None)
            .unwrap();
        assert_eq!(reset.terminal_default_app_extensions, ["html", "htm"]);
    }

    #[test]
    fn a_patch_changes_only_its_members_and_refuses_what_the_settings_do_not_have() {
        let folder = tempfile::tempdir().unwrap();
        let file = SettingsFile::load(folder.path().join("settings.json"));
        file.write(Settings {
            terminal_profile: Some("bash".into()),
            preview_tabs: false,
            hotkeys: [("a".into(), "x".into()), ("b".into(), "y".into())].into(),
            approved_worktrees: vec![approval("a", "/code/app-a")],
            ..Settings::default()
        })
        .unwrap();
        // `null` gives a setting its default and takes a map entry away.
        let kept = file
            .update(
                json!({"terminalProfile": null, "previewTabs": null, "hotkeys": {"a": null, "c": "z"}}),
                None,
            )
            .unwrap();
        assert_eq!(kept.terminal_profile, None);
        assert!(kept.preview_tabs);
        assert_eq!(
            kept.hotkeys,
            [("b".into(), "y".into()), ("c".into(), "z".into())].into()
        );
        // An approval goes away or comes once.
        let added = approval("b", "/code/app-b");
        let kept = file
            .update(
                json!({"approvedWorktrees": {"remove": [approval("a", "/code/app-a")], "add": [added, added]}}),
                None,
            )
            .unwrap();
        assert_eq!(kept.approved_worktrees, std::slice::from_ref(&added));

        for refused in [
            json!({"previewTab": true}),
            json!({"approvedWorktrees": []}),
            json!({"approvedWorktrees": {"replace": []}}),
            json!({"windowZoom": 9}),
            json!({"colorTheme": "sepia"}),
            json!(["previewTabs"]),
        ] {
            assert_eq!(
                file.update(refused, None).unwrap_err().code,
                ErrorCode::InvalidArgument
            );
            assert_eq!(file.read(), kept);
        }
    }

    // A read into the type of an entry drops a member that the type does
    // not have, such as `engin`, so the patch refuses it before the merge.
    // The read of a settings file still drops such members of an old file.
    #[test]
    fn a_patch_refuses_a_member_that_an_entry_does_not_have_and_an_old_file_still_loads() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("settings.json");
        std::fs::write(
            &path,
            r#"{"colorTheme":"dark","unknownSetting":1,"agentCommands":{"b:codex":{"program":"codex","args":[],"extra":true}},"approvedWorktrees":[{"engine":"b","project":"/code/app","path":"/code/app-b","note":"x"}]}"#,
        )
        .unwrap();
        let file = SettingsFile::load(path);
        let loaded = file.read();
        assert_eq!(loaded.color_theme, ColorTheme::Dark);
        assert_eq!(
            loaded.agent_commands,
            [("b:codex".to_owned(), command("codex"))].into()
        );
        assert_eq!(loaded.approved_worktrees, [approval("b", "/code/app-b")]);

        for (refused, member) in [
            (
                json!({"approvedWorktrees": {"add": [{"engin": "remote", "project": "p", "path": "t"}]}}),
                "approvedWorktrees.add.engin",
            ),
            (
                json!({"approvedWorktrees": {"remove": [{"engine": "b", "project": "/code/app", "path": "/code/app-b", "note": "x"}]}}),
                "approvedWorktrees.remove.note",
            ),
            (
                json!({"agentCommands": {"b:codex": {"program": "x", "args": [], "argz": []}}}),
                "agentCommands.b:codex.argz",
            ),
            (json!({"previewTab": false}), "previewTab"),
        ] {
            let error = file.update(refused, None).unwrap_err();
            assert_eq!(error.code, ErrorCode::InvalidArgument);
            assert_eq!(error.message, format!("The settings have no {member}."));
            assert_eq!(file.read(), loaded);
        }
        let kept = file.update(json!({"previewTabs": false}), None).unwrap();
        assert!(!kept.preview_tabs);
        assert_eq!(kept.approved_worktrees, loaded.approved_worktrees);
    }

    // A member with `null` is gone after the merge, so the check reads the
    // patch itself: a patch with such a member changes nothing, also its
    // other members. `null` for an entry of a map stays a deletion.
    #[test]
    fn a_patch_with_an_unknown_member_set_to_null_changes_nothing() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("settings.json");
        let heard = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let file = SettingsFile::load(path.clone()).with_notice({
            let heard = heard.clone();
            move |_| {
                heard.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        });
        let start = file
            .update(
                json!({"agentCommands": {"b:codex": {"program": "codex", "args": []}}}),
                Some("workbench-1"),
            )
            .unwrap();
        let disk = std::fs::read(&path).unwrap();
        let count = || heard.load(std::sync::atomic::Ordering::SeqCst);
        assert_eq!(count(), 1);

        for (refused, member) in [
            (json!({"previewTab": null}), "previewTab"),
            (
                json!({"previewTab": null, "previewTabs": false}),
                "previewTab",
            ),
            (
                json!({"agentCommands": {"b:codex": {"argz": null, "program": "changed"}}}),
                "agentCommands.b:codex.argz",
            ),
            (
                json!({"approvedWorktrees": {"add": [{"engine": "b", "project": "/code/app", "path": "/code/app-b", "note": null}]}}),
                "approvedWorktrees.add.note",
            ),
        ] {
            let error = file.update(refused, Some("workbench-1")).unwrap_err();
            assert_eq!(error.code, ErrorCode::InvalidArgument);
            assert_eq!(error.message, format!("The settings have no {member}."));
            assert_eq!(file.read(), start);
            assert_eq!(std::fs::read(&path).unwrap(), disk);
            assert_eq!(count(), 1);
        }

        // An entry that is not there any more is no change, and one that is
        // there goes away.
        file.update(
            json!({"agentCommands": {"gone:codex": null}}),
            Some("workbench-1"),
        )
        .unwrap();
        assert_eq!(count(), 1);
        let kept = file
            .update(
                json!({"agentCommands": {"b:codex": null}}),
                Some("workbench-1"),
            )
            .unwrap();
        assert!(kept.agent_commands.is_empty());
        assert_eq!(count(), 2);
    }

    // The settings compare as the file keeps them: the same folder of the
    // linked worktrees in another form changes nothing.
    #[test]
    fn the_same_worktree_folder_in_another_form_writes_nothing_and_tells_nobody() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("worktrees");
        std::fs::create_dir(&root).unwrap();
        let path = folder.path().join("config").join("settings.json");
        let heard = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let file = SettingsFile::load(path.clone()).with_notice({
            let heard = heard.clone();
            move |_| {
                heard.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        });
        let kept = file
            .update(
                json!({"worktreeRoot": root.to_str().unwrap()}),
                Some("workbench-1"),
            )
            .unwrap();
        let resolved = kept.worktree_root.clone().unwrap();
        let written = std::fs::read(&path).unwrap();
        std::fs::write(&path, "the file that a second write would replace").unwrap();
        let same = std::path::Path::new(&resolved).join(".");
        let again = file
            .update(
                json!({"worktreeRoot": same.to_str().unwrap()}),
                Some("workbench-1"),
            )
            .unwrap();
        assert_eq!(again, kept);
        assert_eq!(heard.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "the file that a second write would replace"
        );
        assert!(!written.is_empty());
    }

    #[test]
    fn each_change_tells_the_windows_once_and_no_change_tells_nobody() {
        let folder = tempfile::tempdir().unwrap();
        let heard = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let file = SettingsFile::load(folder.path().join("settings.json")).with_notice({
            let heard = heard.clone();
            move |writer| heard.lock().unwrap().push(writer.map(str::to_owned))
        });
        file.update(json!({"previewTabs": false}), Some("workbench-1"))
            .unwrap();
        file.update(json!({"previewTabs": false}), Some("workbench-1"))
            .unwrap();
        file.update(json!({"windowZoom": 9}), Some("workbench-1"))
            .unwrap_err();
        file.forget_engine("a").unwrap();
        file.update(
            json!({"agentCommands": {"a:codex": {"program": "codex", "args": []}}}),
            Some("workbench-2"),
        )
        .unwrap();
        file.forget_engine("a").unwrap();
        assert_eq!(
            *heard.lock().unwrap(),
            [
                Some("workbench-1".to_owned()),
                Some("workbench-2".to_owned()),
                None
            ]
        );
    }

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
            AgentArguments::List(vec!["--profile".into(), "my profile".into()])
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
                    args: AgentArguments::Line("--profile review".into()),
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
            terminal_default_app_extensions: vec!["pdf".into()],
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
        let mut resume = vvorkflow_protocol::ResumeWorkspace {
            target: vvorkflow_protocol::ResumeTarget::Last,
            worktree_root: Some("/untrusted".into()),
            approvals: Vec::new(),
        };
        changed.scope_resume(&mut resume, None);
        assert_eq!(resume.worktree_root, changed.worktree_root);
        assert_eq!(resume.approvals[0].paths, ["/code/other"]);
        changed.scope_resume(&mut resume, Some("remote"));
        assert!(resume.worktree_root.is_none() && resume.approvals.is_empty());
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
        assert_eq!(partial.terminal_default_app_extensions, ["html", "htm"]);
        assert_eq!(partial.terminal_profile, None);
        std::fs::write(&file, "not json").unwrap();
        assert_eq!(SettingsFile::load(file).read(), Settings::default());
    }
}
