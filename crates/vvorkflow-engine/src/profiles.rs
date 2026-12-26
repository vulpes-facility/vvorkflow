//! The terminal profiles of the engine (`docs/architecture.md`, "Terminal
//! sessions", "Profiles"): the shells that the operating system lists, and
//! the one that it names as the shell of the user.

use std::path::{Path, PathBuf};

use vvorkflow_protocol::{SessionShell, TerminalProfile};

#[cfg(any(unix, test))]
mod unix;
#[cfg(test)]
use unix::unix_profiles;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::command_interpreter as windows_profiles;

/// The engine owns the list and the launch arguments on each platform.
pub fn profiles() -> Vec<TerminalProfile> {
    #[cfg(unix)]
    {
        unix::profiles()
    }
    #[cfg(windows)]
    {
        windows::profiles(windows_profiles())
    }
}

/// The command language of a session whose program is `program`, by the
/// name of its file (`docs/architecture/terminals.md`, "Dropped paths"). A
/// POSIX shell or fish on Windows, such as Git Bash or WSL, reads other paths
/// than those of the engine, so it is [`SessionShell::Other`].
pub fn session_shell(program: &str, windows: bool) -> SessionShell {
    let name = program
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(program)
        .to_ascii_lowercase();
    let name = if windows {
        name.strip_suffix(".exe").unwrap_or(&name)
    } else {
        &name
    };
    match (name, windows) {
        ("pwsh" | "powershell", _) => SessionShell::PowerShell,
        ("cmd", true) => SessionShell::Cmd,
        ("sh" | "bash" | "zsh" | "dash" | "ksh" | "mksh" | "ash", false) => SessionShell::Posix,
        ("fish", false) => SessionShell::Fish,
        _ => SessionShell::Other,
    }
}

const AGENT_NAMES: [&str; 3] = ["claude", "codex", "agy"];

/// The folders that hold the agent programs, in the order of a search: the
/// `PATH` of the engine, then the folders where the agents install
/// themselves.
fn program_dirs() -> Vec<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut directories: Vec<_> = std::env::split_paths(&path)
        .filter(|p| p.is_absolute())
        .collect();
    if let Some(home) = std::env::home_dir() {
        directories.push(home.join(".local/bin"));
        directories.push(home.join(".codex/packages/standalone/current/bin"));
        directories.push(home.join(".antigravity/antigravity/bin"));
    }
    #[cfg(windows)]
    if let Some(roaming) = dirs::data_dir() {
        directories.push(roaming.join("npm"));
    }
    #[cfg(unix)]
    directories.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    directories
}

pub fn agents() -> Vec<vvorkflow_protocol::AgentProgram> {
    let directories = program_dirs();
    AGENT_NAMES
        .into_iter()
        .map(|command| {
            let path = directories.iter().find_map(|dir| find_agent(dir, command));
            vvorkflow_protocol::AgentProgram {
                command: command.into(),
                path: path.and_then(|p| p.to_str().map(str::to_owned)),
            }
        })
        .collect()
}

#[cfg(unix)]
fn find_agent(dir: &Path, name: &str) -> Option<PathBuf> {
    let candidate = dir.join(name);
    unix::executable_file(&candidate).map(|_| candidate)
}

#[cfg(windows)]
fn find_agent(dir: &Path, name: &str) -> Option<PathBuf> {
    ["exe", "cmd", "bat"]
        .iter()
        .map(|ext| dir.join(name).with_extension(ext))
        .find(|p| p.is_file())
}

/// The file that runs the agent program `program` on Windows, as a shell
/// finds it: a name, such as `codex`, in the folders of the agents, and a
/// name or a path without an extension with the first of `.exe`, `.cmd` and
/// `.bat` that exists. None leaves `program` as it is. The standard library,
/// which starts the program, adds only `.exe`, and the `.cmd` file of npm
/// would not start.
#[cfg(windows)]
pub fn program_file(program: &str) -> Option<PathBuf> {
    let path = Path::new(program);
    let name = path.file_name()?.to_str()?;
    match path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        Some(_) if path.extension().is_some() => None,
        Some(parent) => find_agent(parent, name),
        None if path.extension().is_some() => program_dirs()
            .into_iter()
            .map(|dir| dir.join(name))
            .find(|file| file.is_file()),
        None => program_dirs().iter().find_map(|dir| find_agent(dir, name)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file check where each path in `files` is an executable file, and
    /// `/usr/bin/bash` is the same file as `/bin/bash`.
    fn files(files: &[&str]) -> impl Fn(&Path) -> Option<PathBuf> {
        let files: Vec<String> = files.iter().map(|path| (*path).to_owned()).collect();
        move |path: &Path| {
            let path = path.to_str()?;
            let real = if path == "/usr/bin/bash" {
                "/bin/bash"
            } else {
                path
            };
            files
                .iter()
                .any(|file| file == path)
                .then(|| PathBuf::from(real))
        }
    }

    #[test]
    fn a_session_reads_the_command_language_of_the_file_of_its_program() {
        let unix = [
            ("/bin/zsh", SessionShell::Posix),
            ("/usr/bin/bash", SessionShell::Posix),
            ("/bin/sh", SessionShell::Posix),
            ("/opt/homebrew/bin/fish", SessionShell::Fish),
            ("/usr/local/bin/pwsh", SessionShell::PowerShell),
            ("/usr/bin/nu", SessionShell::Other),
            ("/usr/bin/cmd", SessionShell::Other),
            ("/usr/bin/bash.exe", SessionShell::Other),
        ];
        for (program, kind) in unix {
            assert_eq!(session_shell(program, false), kind, "{program}");
        }
        let windows = [
            (r"C:\Windows\System32\cmd.exe", SessionShell::Cmd),
            (r"C:\Windows\System32\CMD.EXE", SessionShell::Cmd),
            (
                r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
                SessionShell::PowerShell,
            ),
            (
                r"C:\Program Files\PowerShell\7\pwsh.exe",
                SessionShell::PowerShell,
            ),
            (r"C:\Program Files\Git\bin\bash.exe", SessionShell::Other),
            (r"C:\Windows\System32\wsl.exe", SessionShell::Other),
            (r"C:\tools\fish.exe", SessionShell::Other),
        ];
        for (program, kind) in windows {
            assert_eq!(session_shell(program, true), kind, "{program}");
        }
    }

    fn names(profiles: &[TerminalProfile]) -> Vec<&str> {
        profiles
            .iter()
            .map(|profile| profile.name.as_str())
            .collect()
    }

    #[test]
    fn the_shell_of_the_user_comes_first_and_each_file_has_one_profile() {
        let listed =
            "# List of acceptable shells\n/bin/bash\n/bin/zsh\n\n/usr/bin/bash\n/bin/missing\n";
        let found = unix_profiles(
            Some("/bin/zsh"),
            listed,
            false,
            files(&["/bin/bash", "/bin/zsh", "/usr/bin/bash"]),
        );
        assert_eq!(names(&found), ["zsh", "bash"]);
        assert_eq!(found[0].program, "/bin/zsh");
        assert!(found[0].default);
        assert!(!found[1].default);
        assert!(found[0].arguments.is_empty());
    }

    #[test]
    fn with_no_shell_of_the_user_no_profile_is_the_default() {
        let found = unix_profiles(
            None,
            "/bin/sh\n/bin/zsh\n",
            false,
            files(&["/bin/sh", "/bin/zsh"]),
        );
        assert_eq!(names(&found), ["sh", "zsh"]);
        assert!(found.iter().all(|profile| !profile.default));
    }

    #[test]
    fn a_name_that_is_already_in_the_list_gets_its_path() {
        let found = unix_profiles(
            Some("/bin/bash"),
            "/opt/homebrew/bin/bash\n",
            true,
            files(&["/bin/bash", "/opt/homebrew/bin/bash"]),
        );
        assert_eq!(names(&found), ["bash", "bash (/opt/homebrew/bin/bash)"]);
        assert_eq!(found[1].arguments, ["-l"]);
    }

    #[test]
    fn a_shell_of_the_user_that_is_not_a_file_stays_so_that_its_session_tells_why() {
        let found = unix_profiles(Some("/bin/gone"), "/bin/sh\n", false, files(&["/bin/sh"]));
        assert_eq!(names(&found), ["gone", "sh"]);
        assert!(found[0].default);
    }
}
