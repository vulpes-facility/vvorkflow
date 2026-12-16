//! The terminal profiles of the engine (`docs/architecture.md`, "Terminal
//! sessions", "Profiles"): the shells that the operating system lists, and
//! the one that it names as the shell of the user.

use std::path::{Path, PathBuf};

use vvorkflow_protocol::TerminalProfile;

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

pub(crate) const AGENT_NAMES: [&str; 3] = ["claude", "codex", "agy"];

pub fn agents() -> Vec<vvorkflow_protocol::AgentProgram> {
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
    AGENT_NAMES
        .into_iter()
        .map(|command| {
            let path = directories.iter().find_map(|dir| find_agent(dir, command));
            let mail_profile = path
                .as_deref()
                .filter(|_| command == "codex")
                .and_then(codex_profile)
                .map(|profile| profile.name);
            vvorkflow_protocol::AgentProgram {
                mail_profile,
                command: command.into(),
                path: path.and_then(|p| p.to_str().map(str::to_owned)),
            }
        })
        .collect()
}

// Keep this out of session.profiles so a project setting cannot select it.
// Recheck the detected path at launch. Never execute a path from the client.
pub(crate) const PLUGIN_PREFIX: &str = "vvorkflow/plugin/";
pub(crate) const MAIL_PREFIX: &str = "vvorkflow/mail/codex/";

/// The installer can offer a nonempty subset of the detected programs.
/// Reject the whole request if it repeats or adds a name.
pub fn plugin_setup_targets(command: &str) -> Option<Vec<&str>> {
    let mut targets = Vec::new();
    for name in command.strip_prefix("setup/")?.split(',') {
        if !AGENT_NAMES.contains(&name) || targets.contains(&name) {
            return None;
        }
        targets.push(name);
    }
    Some(targets)
}

pub(crate) fn mail_profile(name: &str) -> Option<TerminalProfile> {
    let agent = agents()
        .into_iter()
        .find(|agent| agent.mail_profile.as_deref() == Some(name))?;
    codex_profile(Path::new(&agent.path?))
}

fn codex_profile(path: &Path) -> Option<TerminalProfile> {
    let program = path.to_str()?;
    let name = format!("{MAIL_PREFIX}{program}");
    #[cfg(windows)]
    if path.extension()? != "exe" {
        // npm installs cmd shims. Only use the system interpreter and a
        // literal, detected path. Refuse cmd expansion and control characters.
        if program.contains(['%', '!', '^', '&', '|', '<', '>', '(', ')', '"', '\r', '\n']) {
            return None;
        }
        let mut profile = windows_profiles().pop()?;
        profile.name = name;
        profile.default = false;
        profile.arguments = ["/D", "/V:OFF", "/C", program, "--no-daemon"]
            .map(String::from)
            .into();
        return Some(profile);
    }
    Some(TerminalProfile {
        name,
        program: program.into(),
        arguments: vec!["--no-daemon".into()],
        default: false,
    })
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mail_runs_only_the_selected_program_with_one_fixed_argument() {
        let path = if cfg!(windows) {
            r"C:\Program Files\Codex\codex.exe"
        } else {
            "/opt/Agent Tools/codex"
        };
        let profile = codex_profile(Path::new(path)).unwrap();
        assert_eq!(profile.program, path);
        assert_eq!(profile.arguments, ["--no-daemon"]);
        assert!(!profile.default);
    }

    #[cfg(windows)]
    #[test]
    fn npm_shims_use_a_literal_path_with_cmd_expansion_disabled() {
        let path = r"C:\Agent Tools\codex.cmd";
        let profile = codex_profile(Path::new(path)).unwrap();
        assert_eq!(
            profile.arguments,
            ["/D", "/V:OFF", "/C", path, "--no-daemon"]
        );
        for unsafe_path in [r"C:\a&b\codex.cmd", r"C:\%TEMP%\codex.bat"] {
            assert!(codex_profile(Path::new(unsafe_path)).is_none());
        }
    }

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
