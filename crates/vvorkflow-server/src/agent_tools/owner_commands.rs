//! The commands that the owner sets for the agent programs of this engine
//! (`docs/architecture/workbench.md`, "IDE actions of agents", rule 6): the
//! private file `agent-commands.json` beside `listener.json`. The desktop
//! app sends them with `agent.setCommands` for its local engine. The engine
//! reads no settings file of an app.
use super::private_file;
use std::path::PathBuf;
use std::sync::Mutex;
use vvorkflow_protocol::locks;
use vvorkflow_protocol::{AgentCommand, AgentCommands, EngineError};

/// The name of the file beside `listener.json`.
pub(crate) const FILE: &str = "agent-commands.json";

/// The commands, in memory and in their file.
#[derive(Default)]
pub(crate) struct OwnerCommands {
    file: Option<PathBuf>,
    current: Mutex<AgentCommands>,
}

impl OwnerCommands {
    /// The commands of the file at `file`. No file, or a file that the
    /// engine cannot read, gives no command, so the engine starts the
    /// programs that it finds.
    pub(crate) fn load(file: Option<PathBuf>) -> Self {
        let current = file
            .as_deref()
            .and_then(|path| {
                private_file::read::<AgentCommands>(path).unwrap_or_else(|error| {
                    eprintln!("Could not read the agent commands: {error}");
                    None
                })
            })
            .unwrap_or_default();
        Self {
            file,
            current: Mutex::new(current),
        }
    }

    /// The command of the agent program `agent`, if the owner set one.
    pub(crate) fn get(&self, agent: &str) -> Option<AgentCommand> {
        locks::lock(&self.current).get(agent).cloned()
    }

    /// Keeps `commands` in place of the commands before, and writes them to
    /// the file, if the engine has one. The same commands, which the app
    /// sends at each connection, write nothing. A failed write changes
    /// nothing.
    pub(crate) fn set(&self, commands: AgentCommands) -> Result<(), EngineError> {
        let mut current = locks::lock(&self.current);
        if *current == commands {
            return Ok(());
        }
        if let Some(file) = &self.file {
            private_file::write(file, &commands).map_err(|message| {
                EngineError::failed(format!("Could not write the agent commands: {message}"))
            })?;
        }
        *current = commands;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::AgentArguments;

    fn codex(program: &str) -> AgentCommands {
        AgentCommands {
            codex: Some(AgentCommand {
                program: program.into(),
                args: AgentArguments::Line("-m gpt".into()),
            }),
            ..AgentCommands::default()
        }
    }

    #[test]
    fn the_commands_stay_in_their_file_for_the_next_start() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("config").join(FILE);
        let store = OwnerCommands::load(Some(file.clone()));
        assert_eq!(store.get("codex"), None);
        store.set(codex("/opt/codex")).unwrap();
        assert_eq!(store.get("codex").unwrap().program, "/opt/codex");
        assert_eq!(store.get("claude"), None);
        let next = OwnerCommands::load(Some(file.clone()));
        assert_eq!(next.get("codex"), store.get("codex"));
        // An empty set takes each command away.
        next.set(AgentCommands::default()).unwrap();
        assert_eq!(OwnerCommands::load(Some(file)).get("codex"), None);
    }

    #[test]
    fn an_engine_with_no_folder_keeps_the_commands_in_memory() {
        let store = OwnerCommands::load(None);
        store.set(codex("codex")).unwrap();
        assert_eq!(store.get("codex").unwrap().program, "codex");
    }

    #[test]
    fn a_failed_write_keeps_the_commands_before() {
        let root = tempfile::tempdir().unwrap();
        // A file in the place of the folder: no write can make the folder.
        let blocked = root.path().join("blocked");
        std::fs::write(&blocked, "").unwrap();
        let store = OwnerCommands::load(Some(blocked.join(FILE)));
        assert!(store.set(codex("codex")).is_err());
        assert_eq!(store.get("codex"), None);
    }
}
