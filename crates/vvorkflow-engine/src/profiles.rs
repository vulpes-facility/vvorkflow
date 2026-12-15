//! The terminal profiles of the engine (`docs/architecture.md`, "Terminal
//! sessions", "Profiles"): the shells that the operating system lists, and
//! the one that it names as the shell of the user.

use std::path::{Path, PathBuf};

use vvorkflow_protocol::TerminalProfile;

pub(crate) fn agents() -> Vec<vvorkflow_protocol::AgentProgram> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut directories: Vec<_> = std::env::split_paths(&path)
        .filter(|p| p.is_absolute())
        .collect();
    if let Some(home) = std::env::home_dir() {
        directories.push(home.join(".local/bin"));
        directories.push(home.join(".codex/packages/standalone/current/bin"));
        directories.push(home.join(".antigravity/antigravity/bin"));
        #[cfg(windows)]
        directories.push(home.join("AppData/Roaming/npm"));
    }
    #[cfg(unix)]
    directories.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    ["claude", "codex", "agy"]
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
pub(crate) const MAIL_PREFIX: &str = "vvorkflow/mail/codex/";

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
    executable_file(&candidate).map(|_| candidate)
}

#[cfg(windows)]
fn find_agent(dir: &Path, name: &str) -> Option<PathBuf> {
    ["exe", "cmd", "bat"]
        .iter()
        .map(|ext| dir.join(name).with_extension(ext))
        .find(|p| p.is_file())
}

/// The profiles of this computer, read now. The shell that the operating
/// system names for the user comes first, as the default profile; with no
/// such shell, no profile is the default.
pub fn profiles() -> Vec<TerminalProfile> {
    #[cfg(windows)]
    {
        windows_profiles()
    }
    #[cfg(not(windows))]
    {
        let listed = std::fs::read_to_string("/etc/shells").unwrap_or_default();
        // An app on macOS does not get the environment of the login, so each
        // shell starts as a login shell there, as in Terminal.app.
        unix_profiles(
            user_shell().as_deref(),
            &listed,
            cfg!(target_os = "macos"),
            executable_file,
        )
    }
}

/// The shell that the operating system names for the user: the login shell
/// of the user database, or `$SHELL`.
#[cfg(unix)]
fn user_shell() -> Option<String> {
    login_shell().or_else(|| {
        std::env::var("SHELL")
            .ok()
            .filter(|value| !value.is_empty())
    })
}

/// The login shell of the user of this process in the user database, which
/// is Directory Services on macOS and the name service of Linux.
#[cfg(unix)]
fn login_shell() -> Option<String> {
    let mut size = 1024;
    loop {
        let mut buffer = vec![0 as libc::c_char; size];
        // SAFETY: an all-zero `passwd` is a valid value, which
        // `getpwuid_r` fills.
        let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
        let mut found: *mut libc::passwd = std::ptr::null_mut();
        // SAFETY: each pointer is to a live value of this frame, and the
        // length is the length of `buffer`.
        let code = unsafe {
            libc::getpwuid_r(
                libc::geteuid(),
                &mut entry,
                buffer.as_mut_ptr(),
                buffer.len(),
                &mut found,
            )
        };
        if code == libc::ERANGE && size < 1 << 20 {
            size *= 2;
            continue;
        }
        if code != 0 || found.is_null() || entry.pw_shell.is_null() {
            return None;
        }
        // SAFETY: `pw_shell` points to a C string in `buffer`, which lives
        // until the end of this block.
        let shell = unsafe { std::ffi::CStr::from_ptr(entry.pw_shell) }
            .to_string_lossy()
            .into_owned();
        return (!shell.is_empty()).then_some(shell);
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

/// The profiles of macOS and Linux: the shell of the user as the default
/// profile, then each shell of `listed` (the text of `/etc/shells`) for which
/// `file` gives a real path. The shell of the user stays also when `file`
/// gives none, so that its session tells why it does not start. A real path
/// has one profile, and a name that is already in the list gets the path of
/// its program after it.
#[cfg_attr(windows, allow(dead_code))]
fn unix_profiles(
    user: Option<&str>,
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
    for (program, is_user) in user.map(|user| (user, true)).into_iter().chain(shells) {
        let real = match file(Path::new(program)) {
            Some(real) => real,
            None if is_user => PathBuf::from(program),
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
            default: is_user,
        });
    }
    found
}

/// The profile of Windows: the command interpreter that the operating
/// system names in `%COMSPEC%`.
#[cfg(windows)]
fn windows_profiles() -> Vec<TerminalProfile> {
    std::env::var_os("COMSPEC")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .map(|program| TerminalProfile {
            name: program
                .file_stem()
                .map_or_else(String::new, |stem| stem.to_string_lossy().into_owned()),
            program: program.to_string_lossy().into_owned(),
            arguments: Vec::new(),
            default: true,
        })
        .into_iter()
        .collect()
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
