use super::{ExternalTerminal, Found};
use std::path::{Path, PathBuf};
use std::process::Command;
use vvorkflow_engine::process::visible;

pub(super) enum Launch {
    Console(PathBuf, Vec<String>),
    Terminal(PathBuf),
}

impl Launch {
    pub(super) fn command(&self, folder: &Path) -> Command {
        let mut command = match self {
            Self::Console(program, args) => {
                let mut command = visible(program);
                command.args(args);
                command
            }
            Self::Terminal(program) => {
                let mut command = visible(program);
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
        // `open` passes the form of a shell: cmd.exe can fall back to the
        // Windows folder for a verbatim path.
        let real = vvorkflow_engine::RealPath::resolve(&folder).unwrap();
        assert!(real.as_str().starts_with(r"\\?\"));
        let shell = vvorkflow_engine::paths::for_shell(real.as_path()).unwrap();
        let folder = shell.as_ref();
        assert!(!folder.to_str().unwrap().starts_with(r"\\?\"));
        for (launch, expected) in [
            (
                Launch::Console("bash.exe".into(), vec!["-i".into()]),
                vec!["-i"],
            ),
            (Launch::Terminal("wt.exe".into()), vec!["-d", "."]),
        ] {
            let command = launch.command(folder);
            assert_eq!(command.get_current_dir(), Some(folder));
            assert_eq!(command.get_args().collect::<Vec<_>>(), expected);
        }
    }
}
