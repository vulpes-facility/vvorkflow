use std::path::{Path, PathBuf};
use vvorkflow_protocol::TerminalProfile;

#[cfg(unix)]
pub fn profiles() -> Vec<TerminalProfile> {
    let listed = std::fs::read_to_string("/etc/shells").unwrap_or_default();
    // A macOS app does not inherit the login environment.
    unix_profiles(
        user_shell().as_deref(),
        &listed,
        cfg!(target_os = "macos"),
        executable_file,
    )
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
pub(super) fn executable_file(path: &Path) -> Option<PathBuf> {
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
pub(super) fn unix_profiles(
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
