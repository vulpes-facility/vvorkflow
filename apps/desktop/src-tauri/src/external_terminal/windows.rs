use super::{ExternalTerminal, Found};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

pub(super) enum Launch {
    Console(PathBuf, Vec<String>),
    Terminal(PathBuf),
}

impl Launch {
    pub(super) fn command(&self, folder: &Path) -> Command {
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        let folder = dunce::simplified(folder);
        let mut command = match self {
            Self::Console(program, args) => {
                let mut command = Command::new(program);
                command.args(args).creation_flags(CREATE_NEW_CONSOLE);
                command
            }
            Self::Terminal(program) => {
                let mut command = Command::new(program);
                // Pass the working directory through the OS. Terminal parses semicolons in arguments.
                command.args(["-d", "."]);
                command
            }
        };
        command.current_dir(folder);
        command
    }
}

pub(super) fn found() -> Vec<Found> {
    let mut apps: Vec<_> = vvorkflow_engine::terminal_profiles()
        .into_iter()
        .map(|profile| {
            let id = if profile.default {
                "windows".to_owned()
            } else {
                format!("windows:{}", profile.name)
            };
            Found {
                terminal: ExternalTerminal {
                    id,
                    name: profile.name,
                    default: profile.default,
                },
                launch: Launch::Console(PathBuf::from(profile.program), profile.arguments),
            }
        })
        .collect();
    let path = std::env::var_os("PATH").unwrap_or_default();
    if let Some(program) = std::env::split_paths(&path)
        .filter(|p| p.is_absolute())
        .map(|dir| dir.join("wt.exe"))
        .find(|p| p.is_file())
    {
        apps.push(Found {
            terminal: ExternalTerminal {
                id: "windows-terminal".into(),
                name: "Windows Terminal".into(),
                default: false,
            },
            launch: Launch::Terminal(program),
        });
    }
    apps
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_launcher_uses_the_selected_folder_as_its_working_directory() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("sub folder; 경로");
        std::fs::create_dir(&folder).unwrap();
        let folder = folder.canonicalize().unwrap();
        for (launch, expected) in [
            (
                Launch::Console("bash.exe".into(), vec!["-i".into()]),
                vec!["-i"],
            ),
            (Launch::Terminal("wt.exe".into()), vec!["-d", "."]),
        ] {
            let command = launch.command(&folder);
            assert_eq!(command.get_current_dir(), Some(dunce::simplified(&folder)));
            assert_eq!(command.get_args().collect::<Vec<_>>(), expected);
        }
    }
}
