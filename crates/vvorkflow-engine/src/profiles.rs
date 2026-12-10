//! The terminal profiles of the engine (`docs/architecture.md`, "Terminal
//! sessions", "Profiles"): the shells of this computer that a session can
//! start, with the default profile first.

use std::path::{Path, PathBuf};

use vvorkflow_protocol::TerminalProfile;

/// The profiles of this computer, read now, with the default profile first.
/// The list is empty only when the engine finds no shell.
pub fn profiles() -> Vec<TerminalProfile> {
    #[cfg(windows)]
    {
        windows_profiles()
    }
    #[cfg(not(windows))]
    {
        let default = std::env::var("SHELL")
            .ok()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "/bin/sh".to_owned());
        let listed = std::fs::read_to_string("/etc/shells").unwrap_or_default();
        // An app on macOS does not get the environment of the login, so each
        // shell starts as a login shell there.
        unix_profiles(
            &default,
            &listed,
            cfg!(target_os = "macos"),
            executable_file,
        )
    }
}

/// The real path of an executable file, or none for another path.
#[cfg(unix)]
fn executable_file(path: &Path) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let real = std::fs::canonicalize(path).ok()?;
    let metadata = std::fs::metadata(&real).ok()?;
    (metadata.is_file() && metadata.permissions().mode() & 0o111 != 0).then_some(real)
}

/// The profiles of macOS and Linux: the default shell, then each shell of
/// `listed` (the text of `/etc/shells`) for which `file` gives a real path.
/// The default shell stays also when `file` gives none, so that the session
/// tells why it does not start. A real path has one profile, and a name that
/// is already in the list gets the path of its program after it.
#[cfg_attr(windows, allow(dead_code))]
fn unix_profiles(
    default: &str,
    listed: &str,
    login: bool,
    file: impl Fn(&Path) -> Option<PathBuf>,
) -> Vec<TerminalProfile> {
    let arguments: Vec<String> = if login {
        vec!["-l".to_owned()]
    } else {
        Vec::new()
    };
    let shells = listed
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with('/'))
        .map(|line| (line, false));
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut found: Vec<TerminalProfile> = Vec::new();
    for (program, is_default) in std::iter::once((default, true)).chain(shells) {
        let real = match file(Path::new(program)) {
            Some(real) => real,
            None if is_default => PathBuf::from(program),
            None => continue,
        };
        if seen.contains(&real) {
            continue;
        }
        seen.push(real);
        let base = Path::new(program).file_name().map_or_else(
            || program.to_owned(),
            |name| name.to_string_lossy().into_owned(),
        );
        let name = if found.iter().any(|profile| profile.name == base) {
            format!("{base} ({program})")
        } else {
            base
        };
        found.push(TerminalProfile {
            name,
            program: program.to_owned(),
            arguments: arguments.clone(),
        });
    }
    found
}

/// The profiles of Windows, in the order of `docs/architecture.md`.
#[cfg(windows)]
fn windows_profiles() -> Vec<TerminalProfile> {
    let in_path = |name: &str| -> Option<PathBuf> {
        let path = std::env::var_os("PATH")?;
        std::env::split_paths(&path)
            .map(|folder| folder.join(name))
            .find(|candidate| candidate.is_file())
    };
    let command_prompt = std::env::var_os("COMSPEC")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .or_else(|| {
            std::env::var_os("SystemRoot")
                .map(|root| PathBuf::from(root).join("System32").join("cmd.exe"))
                .filter(|path| path.is_file())
        });
    let git_bash = std::env::var_os("ProgramFiles")
        .map(|folder| {
            PathBuf::from(folder)
                .join("Git")
                .join("bin")
                .join("bash.exe")
        })
        .filter(|path| path.is_file());
    let candidates = [
        ("PowerShell", in_path("pwsh.exe"), Vec::new()),
        ("Windows PowerShell", in_path("powershell.exe"), Vec::new()),
        ("Command Prompt", command_prompt, Vec::new()),
        (
            "Git Bash",
            git_bash,
            vec!["--login".to_owned(), "-i".to_owned()],
        ),
    ];
    let mut seen: Vec<String> = Vec::new();
    let mut found = Vec::new();
    for (name, program, arguments) in candidates {
        let Some(program) = program else { continue };
        let key = program.to_string_lossy().to_lowercase();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        found.push(TerminalProfile {
            name: name.to_owned(),
            program: program.to_string_lossy().into_owned(),
            arguments,
        });
    }
    found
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

    fn names(profiles: &[TerminalProfile]) -> Vec<&str> {
        profiles
            .iter()
            .map(|profile| profile.name.as_str())
            .collect()
    }

    #[test]
    fn the_default_shell_comes_first_and_each_file_has_one_profile() {
        let listed =
            "# List of acceptable shells\n/bin/bash\n/bin/zsh\n\n/usr/bin/bash\n/bin/missing\n";
        let found = unix_profiles(
            "/bin/zsh",
            listed,
            false,
            files(&["/bin/bash", "/bin/zsh", "/usr/bin/bash"]),
        );
        assert_eq!(names(&found), ["zsh", "bash"]);
        assert_eq!(found[0].program, "/bin/zsh");
        assert!(found[0].arguments.is_empty());
    }

    #[test]
    fn a_name_that_is_already_in_the_list_gets_its_path() {
        let found = unix_profiles(
            "/bin/bash",
            "/opt/homebrew/bin/bash\n",
            true,
            files(&["/bin/bash", "/opt/homebrew/bin/bash"]),
        );
        assert_eq!(names(&found), ["bash", "bash (/opt/homebrew/bin/bash)"]);
        assert_eq!(found[1].arguments, ["-l"]);
    }

    #[test]
    fn a_default_shell_that_is_not_a_file_stays_so_that_its_session_tells_why() {
        let found = unix_profiles("/bin/gone", "/bin/sh\n", false, files(&["/bin/sh"]));
        assert_eq!(names(&found), ["gone", "sh"]);
    }
}
