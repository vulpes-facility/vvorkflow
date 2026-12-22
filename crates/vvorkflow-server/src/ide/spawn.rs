//! The command of a launched agent (`docs/architecture/limits.md`, "Agent
//! launches"): one rule set for each system. The default shell, or the shell
//! profile that the agent names, runs the program of the owner as one
//! command and ends with it, so the terminal closes when the agent exits.
//! The words are quoted as the harness command of the web UI quotes them
//! (`apps/desktop/src/pages/workbench/model/harness-command.ts`), and the
//! engine never types the command into a shell.
use serde::Deserialize;
use vvorkflow_protocol::{MailAgent, TerminalProfile};

/// How a shell reads one command.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Shell {
    /// `cmd.exe`: double quotes, and `%` expands even inside them.
    Cmd,
    /// PowerShell: single quotes, and `&` calls a quoted path.
    Pwsh,
    /// A POSIX shell, such as zsh, bash or fish: single quotes.
    Posix,
}

/// The shell of a program path, by the name of its file.
pub(crate) fn shell_of(program: &str) -> Shell {
    let name = program
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(program)
        .to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    match name {
        "cmd" => Shell::Cmd,
        "pwsh" | "powershell" => Shell::Pwsh,
        _ => Shell::Posix,
    }
}

/// The words that need no quotes in any shell.
fn is_plain(word: &str) -> bool {
    !word.is_empty()
        && word
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./:+-".contains(&b))
}

/// One word in quotes, for `shell`.
fn quoted(word: &str, shell: Shell) -> String {
    match shell {
        Shell::Cmd => format!("\"{word}\""),
        Shell::Pwsh => format!("'{}'", word.replace('\'', "''")),
        Shell::Posix => format!("'{}'", word.replace('\'', "'\\''")),
    }
}

/// One word for `shell`, in quotes only when it needs them.
fn word(word: &str, shell: Shell) -> String {
    if is_plain(word) {
        word.to_owned()
    } else {
        quoted(word, shell)
    }
}

/// The arguments of the owner for an agent program: one line of shell text,
/// which the shell reads as it is, or a list of words.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub(crate) enum Args {
    Line(String),
    Words(Vec<String>),
}

impl Default for Args {
    fn default() -> Self {
        Self::Line(String::new())
    }
}

/// The arguments that pick the model and the effort of `agent`, after those
/// of the owner, so that they win.
pub(crate) fn model_args(
    agent: MailAgent,
    model: Option<&str>,
    effort: Option<&str>,
) -> Vec<String> {
    let mut args = Vec::new();
    match agent {
        MailAgent::Claude | MailAgent::Agy => {
            if let Some(model) = model {
                args.extend(["--model".into(), model.into()]);
            }
            if let Some(effort) = effort {
                args.extend(["--effort".into(), effort.into()]);
            }
        }
        MailAgent::Codex => {
            if let Some(model) = model {
                args.extend(["-m".into(), model.into()]);
            }
            if let Some(effort) = effort {
                args.extend(["-c".into(), format!("model_reasoning_effort={effort}")]);
            }
        }
    }
    args
}

/// The one command line that runs `program` with the arguments of the owner
/// and then `extra`, which are always in quotes. Refuses a line with a
/// control character, which a terminal reads as a key, and for `cmd.exe` a
/// program path with a character that its quotes do not keep.
pub(crate) fn command_line(
    program: &str,
    owner: &Args,
    extra: &[String],
    shell: Shell,
) -> Result<String, String> {
    if shell == Shell::Cmd && program.contains(['"', '%', '!']) {
        return Err(format!(
            "cmd.exe cannot run the program {program:?}: its path has \", % or !."
        ));
    }
    let path = word(program, shell);
    let call = if shell == Shell::Pwsh && path.starts_with('\'') {
        "& "
    } else {
        ""
    };
    let mut parts = vec![format!("{call}{path}")];
    match owner {
        Args::Line(line) if !line.trim().is_empty() => parts.push(line.trim().to_owned()),
        Args::Line(_) => {}
        Args::Words(words) => parts.extend(words.iter().map(|w| word(w, shell))),
    }
    parts.extend(extra.iter().map(|w| quoted(w, shell)));
    let line = parts.join(" ");
    if line.chars().any(char::is_control) {
        return Err("The command of the agent has a control character.".into());
    }
    Ok(line)
}

/// The variable that holds the command for `cmd.exe`, which expands it once,
/// so that its quotes reach `cmd.exe` as they are.
pub(crate) const CMD_LINE: &str = "VVORKFLOW_LAUNCH";

/// The shell profile that runs `line` and ends with it, and the variables
/// that it needs. macOS starts a login shell, as its terminals do, so the
/// agent gets the PATH of the user.
pub(crate) fn launch_profile(
    shell: &TerminalProfile,
    line: String,
) -> (TerminalProfile, Vec<(String, String)>) {
    let mut profile = shell.clone();
    let mut env = Vec::new();
    profile.arguments = match shell_of(&shell.program) {
        Shell::Cmd => {
            env.push((CMD_LINE.into(), line));
            ["/d", "/s", "/c", "%VVORKFLOW_LAUNCH%"]
                .map(Into::into)
                .into()
        }
        Shell::Pwsh => vec!["-NoLogo".into(), "-Command".into(), line],
        Shell::Posix => {
            let mut args = Vec::new();
            if cfg!(target_os = "macos") {
                args.push("-l".into());
            }
            args.extend(["-c".into(), format!("exec {line}")]);
            args
        }
    };
    (profile, env)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_model_and_the_effort_follow_the_owner_in_quotes() {
        let extra = model_args(MailAgent::Claude, Some("sonnet[1m]"), Some("high"));
        assert_eq!(extra, ["--model", "sonnet[1m]", "--effort", "high"]);
        let owner = Args::Line("--verbose".into());
        assert_eq!(
            command_line("claude", &owner, &extra, Shell::Posix).unwrap(),
            "claude --verbose '--model' 'sonnet[1m]' '--effort' 'high'"
        );
        let codex = model_args(MailAgent::Codex, Some("gpt-5.5"), Some("xhigh"));
        assert_eq!(
            codex,
            ["-m", "gpt-5.5", "-c", "model_reasoning_effort=xhigh"]
        );
        assert_eq!(
            command_line(
                r"C:\Program Files\nodejs\codex.cmd",
                &Args::Words(vec!["--a b".into()]),
                &codex,
                Shell::Cmd
            )
            .unwrap(),
            r#""C:\Program Files\nodejs\codex.cmd" "--a b" "-m" "gpt-5.5" "-c" "model_reasoning_effort=xhigh""#
        );
        assert_eq!(
            command_line(
                r"C:\it's\agy.exe",
                &Args::default(),
                &model_args(MailAgent::Agy, None, Some("low")),
                Shell::Pwsh
            )
            .unwrap(),
            r"& 'C:\it''s\agy.exe' '--effort' 'low'"
        );
        assert!(model_args(MailAgent::Agy, None, None).is_empty());
    }

    #[test]
    fn a_control_character_or_a_cmd_metacharacter_is_refused() {
        let none = Args::default();
        assert!(command_line("claude", &Args::Line("a\rb".into()), &[], Shell::Posix).is_err());
        assert!(command_line("cla\u{1b}ude", &none, &[], Shell::Pwsh).is_err());
        for program in [
            r"C:\a%PATH%\claude.cmd",
            r#"C:\a"b\claude.cmd"#,
            r"C:\a!b\x.cmd",
        ] {
            assert!(
                command_line(program, &none, &[], Shell::Cmd).is_err(),
                "{program}"
            );
        }
        assert!(command_line(r"C:\a%b\claude.cmd", &none, &[], Shell::Pwsh).is_ok());
    }

    #[test]
    fn each_shell_runs_the_line_once_and_ends_with_it() {
        let shell = |program: &str| TerminalProfile {
            name: "shell".into(),
            program: program.into(),
            arguments: vec!["-l".into()],
            default: true,
        };
        let (cmd, env) = launch_profile(&shell(r"C:\Windows\System32\cmd.exe"), "a \"b\"".into());
        assert_eq!(cmd.arguments, ["/d", "/s", "/c", "%VVORKFLOW_LAUNCH%"]);
        assert_eq!(env, [(CMD_LINE.to_owned(), "a \"b\"".to_owned())]);
        let (pwsh, env) = launch_profile(&shell("pwsh.exe"), "& 'a b'".into());
        assert_eq!(pwsh.arguments, ["-NoLogo", "-Command", "& 'a b'"]);
        assert!(env.is_empty());
        let (posix, _) = launch_profile(&shell("/bin/zsh"), "claude".into());
        let login: &[&str] = if cfg!(target_os = "macos") {
            &["-l"]
        } else {
            &[]
        };
        assert_eq!(posix.arguments, [login, &["-c", "exec claude"]].concat());
        assert_eq!(shell_of("PowerShell.EXE"), Shell::Pwsh);
        assert_eq!(shell_of("/usr/bin/fish"), Shell::Posix);
    }

    // zsh expands `[1m]` as a pattern unless it is in quotes.
    #[cfg(unix)]
    #[test]
    fn zsh_keeps_a_model_with_brackets() {
        if !std::path::Path::new("/bin/zsh").exists() {
            return;
        }
        let line = command_line(
            "printf",
            &Args::Line("%s\\\\n".into()),
            &["sonnet[1m]".into()],
            Shell::Posix,
        )
        .unwrap();
        let output = std::process::Command::new("/bin/zsh")
            .args(["-c", &format!("exec {line}")])
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert_eq!(String::from_utf8_lossy(&output.stdout), "sonnet[1m]\n");
    }
}
