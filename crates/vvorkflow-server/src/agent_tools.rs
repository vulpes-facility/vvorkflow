//! The desktop reads this local inventory. It is never exposed
//! through a remote engine request or the workspace file API.
mod bundle;
pub(crate) mod codex;
mod pager;
pub use pager::{PagerHooks, pager_hooks};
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

// Resolve an installed program again. Neither a peer nor a workspace
// setting may select the executable for a background operation.
pub(crate) fn program(command: &str) -> Option<PathBuf> {
    vvorkflow_engine::detected_agents()
        .into_iter()
        .find(|agent| agent.command == command)?
        .path
        .map(PathBuf::from)
}

pub(crate) fn background(path: &Path) -> tokio::process::Command {
    let mut child = tokio::process::Command::new(path);
    #[cfg(windows)]
    child.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    if let Some(home) = dirs::home_dir() {
        child.current_dir(home);
    }
    for key in [
        "VVORKFLOW_MAILBOX_KEY",
        "VVORKFLOW_AGENT_TOKEN",
        "VVORKFLOW_TOKEN",
        "VVORKFLOW_CLI",
        "VVORKFLOW_SESSION",
        "VVORKFLOW_CODEX_TURN",
    ] {
        child.env_remove(key);
    }
    child
        .kill_on_drop(true)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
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

    fn read(&self, label: &str) -> Result<String, String> {
        // Resolve labels again. Never join a caller-supplied path to home.
        let entry = self
            .files()
            .into_iter()
            .find(|f| f.label == label)
            .ok_or("This instruction file is unavailable. Refresh agent paths.")?;
        let mut text = String::new();
        let file = Dir::open_ambient_dir(entry.folder, ambient_authority())
            .and_then(|dir| dir.open(entry.relative))
            .map_err(|e| e.to_string())?;
        const LIMIT: u64 = 1024 * 1024;
        file.take(LIMIT + 1)
            .read_to_string(&mut text)
            .map_err(|e| e.to_string())?;
        if text.len() as u64 > LIMIT {
            return Err("This instruction file is larger than 1 MiB.".into());
        }
        Ok(text)
    }
}

struct Instruction {
    label: String,
    folder: PathBuf,
    relative: PathBuf,
}

pub fn inventory() -> Result<Inventory, String> {
    let locations = Locations::user()?;
    Ok(Inventory {
        files: locations.files().into_iter().map(|f| f.label).collect(),
        plugins: plugin::inventory(&locations),
    })
}

pub fn read_instruction(label: &str) -> Result<String, String> {
    Locations::user()?.read(label)
}

#[cfg(test)]
mod tests {
    use super::*;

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
            assert!(dirs.read(denied).is_err());
        }
    }
}
