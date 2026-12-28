//! The desktop reads this local inventory. It is never exposed
//! through a remote engine request or the workspace file API.
mod bundle;
pub(crate) mod catalog;
pub(crate) mod codex;
pub(crate) mod discovery;
pub(crate) mod launch;
mod pager;
mod private_file;
pub use pager::{PagerHooks, pager_hooks};
pub(crate) mod owner_commands;
mod plugin;
mod status_line;
pub use bundle::{MAIL_VERSION, mail_plugin};
pub use status_line::{StatusLine, status_line};
pub(crate) mod usage;
use plugin::Plugin;

use cap_std::{ambient_authority, fs::Dir};
use std::{
    io::Read,
    path::{Path, PathBuf},
};
use vvorkflow_protocol::EngineError;

// Resolve an installed program again. Neither a peer nor a workspace
// setting may select the executable for a background operation.
pub(crate) fn program(command: &str) -> Option<PathBuf> {
    vvorkflow_engine::detected_agents()
        .into_iter()
        .find(|agent| agent.command == command)?
        .path
        .map(PathBuf::from)
}

// The engine reads or discards the output of a helper. A helper never uses
// the console of its caller, also when a hook or the CLI starts it.
pub(crate) fn background(path: &Path) -> tokio::process::Command {
    let mut child = tokio::process::Command::from(agent(vvorkflow_engine::process::helper(path)));
    child
        .kill_on_drop(true)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    child
}

// A command that the user starts in a terminal. It shares the console of
// that terminal for its prompts, output and errors, and Ctrl+C stops it with
// its caller.
pub(crate) fn foreground(path: &Path) -> std::process::Command {
    agent(vvorkflow_engine::process::in_terminal(path))
}

// An agent CLI never receives the mail credentials or the session of its
// caller.
fn agent(mut child: std::process::Command) -> std::process::Command {
    if let Some(home) = dirs::home_dir() {
        child.current_dir(home);
    }
    for key in [
        "VVORKFLOW_MAILBOX_KEY",
        "VVORKFLOW_AGENT_TOKEN",
        "VVORKFLOW_TOKEN",
        "VVORKFLOW_CLI",
        "VVORKFLOW_PROFILE",
        "VVORKFLOW_SESSION",
        "VVORKFLOW_CODEX_TURN",
    ] {
        child.env_remove(key);
    }
    child
}

#[derive(serde::Serialize)]
pub struct Inventory {
    files: Vec<String>,
    plugins: Vec<Plugin>,
}

struct Locations {
    home: PathBuf,
    claude: PathBuf,
    codex: PathBuf,
    gemini: PathBuf,
}

impl Locations {
    fn user() -> Result<Self, String> {
        let home = dirs::home_dir().ok_or("Cannot find your home folder.")?;
        let config = |key: &str, default: &str| {
            std::env::var_os(key)
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .unwrap_or_else(|| home.join(default))
        };
        Ok(Self {
            claude: config("CLAUDE_CONFIG_DIR", ".claude"),
            codex: config("CODEX_HOME", ".codex"),
            gemini: home.join(".gemini"),
            home,
        })
    }

    fn files(&self) -> Vec<Instruction> {
        let mut files = Vec::new();
        for (folder, names, rules) in [
            (
                &self.home,
                &[
                    "AGENTS.md",
                    "AGENTS.override.md",
                    "CLAUDE.md",
                    "CLAUDE.local.md",
                    "GEMINI.md",
                ][..],
                None,
            ),
            (&self.claude, &["CLAUDE.md"][..], Some("rules")),
            (&self.codex, &["AGENTS.override.md", "AGENTS.md"][..], None),
            (
                &self.gemini,
                &[
                    "AGENTS.md",
                    "GEMINI.md",
                    "config/AGENTS.md",
                    "config/GEMINI.md",
                ][..],
                Some("config/rules"),
            ),
        ] {
            let Ok(root) = Dir::open_ambient_dir(folder, ambient_authority()) else {
                continue;
            };
            let mut candidates: Vec<PathBuf> = names.iter().map(PathBuf::from).collect();
            if let Some(rules) = rules
                && let Ok(entries) = root.read_dir(rules)
            {
                for entry in entries.flatten().take(512) {
                    let path = Path::new(rules).join(entry.file_name());
                    if path.extension().is_some_and(|ext| ext == "md") {
                        candidates.push(path);
                    }
                }
            }
            for relative in candidates {
                if !root
                    .symlink_metadata(&relative)
                    .is_ok_and(|meta| meta.is_file())
                {
                    continue;
                }
                let full = folder.join(&relative);
                let label = full
                    .strip_prefix(&self.home)
                    .map(|path| {
                        format!(
                            "~/{}",
                            path.to_string_lossy()
                                .replace(std::path::MAIN_SEPARATOR, "/")
                        )
                    })
                    .unwrap_or_else(|_| full.display().to_string());
                files.push(Instruction {
                    label,
                    folder: folder.clone(),
                    relative,
                });
            }
        }
        files.sort_by(|a, b| a.label.cmp(&b.label));
        files.dedup_by(|a, b| a.label == b.label);
        files
    }

    /// The text of the instruction file `label`. Refuses a label that names
    /// no instruction file (`notFound`) and a file of more than 1 MiB
    /// (`tooLarge`); a read that fails is `failedPrecondition`.
    fn read(&self, label: &str) -> Result<String, EngineError> {
        // Resolve labels again. Never join a caller-supplied path to home.
        let entry = self
            .files()
            .into_iter()
            .find(|f| f.label == label)
            .ok_or_else(|| {
                EngineError::not_found("This instruction file is unavailable. Refresh agent paths.")
            })?;
        let mut text = String::new();
        let file = Dir::open_ambient_dir(entry.folder, ambient_authority())
            .and_then(|dir| dir.open(entry.relative))
            .map_err(|e| EngineError::failed(e.to_string()))?;
        const LIMIT: u64 = 1024 * 1024;
        file.take(LIMIT + 1)
            .read_to_string(&mut text)
            .map_err(|e| EngineError::failed(e.to_string()))?;
        if text.len() as u64 > LIMIT {
            return Err(EngineError::too_large(
                "This instruction file is larger than 1 MiB.",
            ));
        }
        Ok(text)
    }
}

struct Instruction {
    label: String,
    folder: PathBuf,
    relative: PathBuf,
}

/// The instruction files and the plugins of this user. A home folder that
/// the app cannot find is `failedPrecondition`.
pub fn inventory() -> Result<Inventory, EngineError> {
    let locations = Locations::user().map_err(EngineError::failed)?;
    Ok(Inventory {
        files: locations.files().into_iter().map(|f| f.label).collect(),
        plugins: plugin::inventory(&locations),
    })
}

impl Inventory {
    /// Only local labels and detected programs. No instruction contents or
    /// registration data. Launches still resolve the program on the engine.
    pub fn into_display(self) -> vvorkflow_protocol::DisplayInventory {
        vvorkflow_protocol::DisplayInventory {
            files: self.files,
            plugins: self.plugins.into_iter().map(Into::into).collect(),
            programs: vvorkflow_engine::detected_agents(),
        }
    }
}

/// The text of the instruction file `label`, as `Locations::read` tells.
pub fn read_instruction(label: &str) -> Result<String, EngineError> {
    Locations::user().map_err(EngineError::failed)?.read(label)
}

#[cfg(test)]
mod tests {
    use super::*;

    // The test starts itself as the child and reads its console window: the
    // window of the caller, or none when the caller has none.
    #[cfg(windows)]
    #[test]
    fn only_a_foreground_command_shares_the_console_window() {
        const NAME: &str =
            "agent_tools::tests::only_a_foreground_command_shares_the_console_window";
        let window = unsafe { windows_sys::Win32::System::Console::GetConsoleWindow() } as usize;
        if std::env::var_os("VVORKFLOW_CONSOLE_PROBE").is_some() {
            println!("console window {window}");
            return;
        }
        let probe = |mut child: std::process::Command| {
            let output = child
                .args(["--exact", NAME, "--nocapture", "--test-threads", "1"])
                .env("VVORKFLOW_CONSOLE_PROBE", "1")
                .output()
                .unwrap();
            let text = String::from_utf8(output.stdout).unwrap();
            let (_, window) = text.split_once("console window ").unwrap();
            window
                .split_whitespace()
                .next()
                .unwrap()
                .parse::<usize>()
                .unwrap()
        };
        let exe = std::env::current_exe().unwrap();
        assert_eq!(probe(foreground(&exe)), window);
        assert_eq!(probe(background(&exe).into_std()), 0);
    }

    #[test]
    fn only_read_named_instructions_and_rules() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().to_owned();
        let dirs = Locations {
            claude: home.join(".claude"),
            codex: home.join("custom"),
            gemini: home.join(".gemini"),
            home,
        };
        for file in [
            "CLAUDE.md",
            ".claude/CLAUDE.md",
            ".claude/rules/ui.md",
            "custom/AGENTS.override.md",
            ".gemini/config/GEMINI.md",
            ".gemini/config/rules/dev.md",
            "custom/auth.json",
            "private.md",
        ] {
            let path = dirs.home.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, file).unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(dirs.home.join("private.md"), dirs.home.join("AGENTS.md"))
            .unwrap();
        assert_eq!(dirs.files().len(), 6);
        for entry in dirs.files() {
            assert_eq!(
                dirs.read(&entry.label).unwrap(),
                entry.label.trim_start_matches("~/")
            );
        }
        for denied in [
            "~/AGENTS.md",
            "~/private.md",
            "~/custom/auth.json",
            "~/.claude/../private.md",
        ] {
            assert_eq!(
                dirs.read(denied).unwrap_err().code,
                vvorkflow_protocol::ErrorCode::NotFound,
                "{denied}"
            );
        }
        std::fs::write(dirs.home.join("CLAUDE.md"), vec![b'a'; 1024 * 1024 + 1]).unwrap();
        assert_eq!(
            dirs.read("~/CLAUDE.md").unwrap_err().code,
            vvorkflow_protocol::ErrorCode::TooLarge
        );
    }
}
