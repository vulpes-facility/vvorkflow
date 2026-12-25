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

/// Refuses for `cmd.exe` a word that its double quotes do not keep as it
/// is: a `"` ends the quotes, `%` expands also inside them, and so does `!`
/// where delayed expansion is on. The program path and each word that the
/// line quotes pass this one check.
fn cmd_keeps(what: &str, word: &str) -> Result<(), String> {
    if word.contains(['"', '%', '!']) {
        return Err(format!(
            "cmd.exe cannot pass {what} {word:?}: it has \", % or !, which its quotes do not \
             keep. Use a PowerShell profile for this launch."
        ));
    }
    Ok(())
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

/// The flags of the owner's arguments that pick the model and the effort, as
/// written, in each form of the three programs: `--model`, `-m`, `--effort`,
/// their `--flag=value` forms, and the Codex settings `model` and
/// `model_reasoning_effort` after `-c` or `--config`. A line of shell text
/// splits at spaces, and each word loses its quotes.
pub(crate) fn owner_choices(owner: &Args) -> (Option<String>, Option<String>) {
    let words: Vec<&str> = match owner {
        Args::Line(line) => line.split_whitespace().collect(),
        Args::Words(words) => words.iter().map(String::as_str).collect(),
    };
    let bare = |word: &str| word.trim_matches(['"', '\'']).to_owned();
    let (mut model, mut effort) = (None, None);
    for (index, word) in words.iter().enumerate() {
        let word = bare(word);
        let setting = match word.as_str() {
            "-c" | "--config" => words.get(index + 1).map(|next| bare(next)),
            _ => word
                .strip_prefix("--config=")
                .or_else(|| word.strip_prefix("-c").filter(|rest| !rest.is_empty()))
                .map(|rest| rest.trim_start_matches('=').to_owned()),
        };
        if let Some(setting) = setting {
            let key = bare(setting.split('=').next().unwrap_or_default().trim());
            match key.as_str() {
                "model" => model = model.or(Some(format!("-c {key}="))),
                "model_reasoning_effort" => effort = effort.or(Some(format!("-c {key}="))),
                _ => {}
            }
        } else if word == "--model" || word.starts_with("--model=") {
            model = model.or(Some("--model".into()));
        } else if word.starts_with("-m") {
            model = model.or(Some("-m".into()));
        } else if word == "--effort" || word.starts_with("--effort=") {
            effort = effort.or(Some("--effort".into()));
        }
    }
    (model, effort)
}

/// The arguments that pick the model and the effort of `agent`, after those
/// of the owner. A program may refuse a flag twice, as Codex does, so the
/// launch never sets what the arguments of the owner set: it refuses with
/// the flag and the place of the owner's arguments.
pub(crate) fn model_args(
    agent: MailAgent,
    owner: &Args,
    model: Option<&str>,
    effort: Option<&str>,
) -> Result<Vec<String>, String> {
    let name = match agent {
        MailAgent::Claude => "claude",
        MailAgent::Codex => "codex",
        MailAgent::Agy => "agy",
    };
    let (owner_model, owner_effort) = owner_choices(owner);
    for (what, launch, flag) in [
        ("model", model, owner_model),
        ("effort", effort, owner_effort),
    ] {
        if let (Some(_), Some(flag)) = (launch, flag) {
            return Err(format!(
                "The arguments of {name} in Settings > Agents set the {what} with {flag}, \
                 and this launch sets the {what} too. Launch {name} with no {what} and no \
                 default {what} in the launch policy, or remove {flag} from Settings > Agents."
            ));
        }
    }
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
    Ok(args)
}

/// The one command line that runs `program` with the arguments of the owner
/// and then `extra`, which are always in quotes. Refuses a line with a
/// control character, which a terminal reads as a key, and for `cmd.exe` a
/// program path or a word with a character that its quotes do not keep. A
/// line of the owner is shell text that `cmd.exe` reads as the owner wrote
/// it, so it has no such check.
pub(crate) fn command_line(
    program: &str,
    owner: &Args,
    extra: &[String],
    shell: Shell,
) -> Result<String, String> {
    if shell == Shell::Cmd {
        cmd_keeps("the program", program)?;
        let words = match owner {
            Args::Words(words) => words.as_slice(),
            Args::Line(_) => &[],
        };
        for word in words.iter().chain(extra) {
            cmd_keeps("the argument", word)?;
        }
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

    fn line(text: &str) -> Args {
        Args::Line(text.into())
    }

    fn words(list: &[&str]) -> Args {
        Args::Words(list.iter().map(|word| (*word).to_owned()).collect())
    }

    #[test]
    fn the_model_and_the_effort_follow_the_owner_in_quotes() {
        let none = Args::default();
        let owner = Args::Line("--verbose".into());
        let extra =
            model_args(MailAgent::Claude, &owner, Some("sonnet[1m]"), Some("high")).unwrap();
        assert_eq!(extra, ["--model", "sonnet[1m]", "--effort", "high"]);
        assert_eq!(
            command_line("claude", &owner, &extra, Shell::Posix).unwrap(),
            "claude --verbose '--model' 'sonnet[1m]' '--effort' 'high'"
        );
        let codex = model_args(MailAgent::Codex, &none, Some("gpt-5.5"), Some("xhigh")).unwrap();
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
                &model_args(MailAgent::Agy, &none, None, Some("low")).unwrap(),
                Shell::Pwsh
            )
            .unwrap(),
            r"& 'C:\it''s\agy.exe' '--effort' 'low'"
        );
        assert!(
            model_args(MailAgent::Agy, &none, None, None)
                .unwrap()
                .is_empty()
        );
    }

    /// The reason of a refused launch, which names the flag and the place
    /// where the owner set it.
    fn refused(agent: MailAgent, owner: &Args, model: bool, effort: bool) -> String {
        let reason = model_args(
            agent,
            owner,
            model.then_some("m1"),
            effort.then_some("high"),
        )
        .unwrap_err();
        assert!(reason.contains("Settings > Agents"), "{reason}");
        reason
    }

    #[test]
    fn a_launch_never_sets_again_what_the_arguments_of_the_owner_set() {
        // Claude Code: `--model` and `--effort`, also with `=`, in a line or
        // in words.
        let claude = MailAgent::Claude;
        let model = words(&["--model", "opus"]);
        assert!(refused(claude, &model, true, false).contains("--model"));
        assert_eq!(
            model_args(claude, &model, None, Some("high")).unwrap(),
            ["--effort", "high"]
        );
        assert!(refused(claude, &line("--verbose --effort=max"), false, true).contains("--effort"));
        assert!(refused(claude, &line("'--model=sonnet[1m]'"), true, true).contains("--model"));
        // Codex refuses a second `-m` or `--model`, and reads its settings
        // from `-c` or `--config`.
        let codex = MailAgent::Codex;
        assert!(refused(codex, &line("-m gpt-5.5"), true, false).contains("-m"));
        assert!(refused(codex, &words(&["-mgpt-5.5"]), true, false).contains("-m"));
        assert!(refused(codex, &line("--config 'model=\"o3\"'"), true, false).contains("model"));
        let reasoning = line("-c model_reasoning_effort=high");
        assert!(refused(codex, &reasoning, false, true).contains("model_reasoning_effort"));
        assert!(
            refused(
                codex,
                &words(&["--config=model_reasoning_effort=low"]),
                false,
                true
            )
            .contains("model_reasoning_effort")
        );
        assert_eq!(
            model_args(codex, &reasoning, Some("gpt-5.5"), None).unwrap(),
            ["-m", "gpt-5.5"]
        );
        // Another setting of Codex, or a word that only starts the same, is
        // no conflict.
        let other = line("-c model_provider=openai --model-catalog x --effortless");
        assert!(model_args(claude, &other, Some("m1"), Some("high")).is_ok());
        assert!(model_args(codex, &line("-c sandbox_mode=x"), Some("m1"), Some("high")).is_ok());
        // Antigravity: the same flags as Claude Code.
        let agy = MailAgent::Agy;
        assert!(refused(agy, &words(&["--model=gemini-3-pro"]), true, false).contains("--model"));
        assert!(refused(agy, &words(&["--effort", "low"]), false, true).contains("--effort"));
        // A launch that sets nothing keeps the arguments of the owner.
        assert!(
            model_args(agy, &words(&["--model", "x"]), None, None)
                .unwrap()
                .is_empty()
        );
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

    /// Each word that `cmd.exe` gets in quotes has the rule of the program
    /// path: a word of the owner or of the launch with `"` could end the
    /// quotes and run a second command, and one with `%` or `!` expands.
    #[test]
    fn each_quoted_word_for_cmd_has_the_rule_of_the_program_path() {
        let program = r"C:\Program Files\nodejs\codex.cmd";
        for word in [r#"a" & calc & ""#, "%USERPROFILE%", "!PATH!", "50%"] {
            let owner = words(&["--profile", word]);
            let reason = command_line(program, &owner, &[], Shell::Cmd).unwrap_err();
            assert!(reason.contains(&format!("{word:?}")), "{reason}");
            let extra = [word.to_owned()];
            assert!(command_line(program, &Args::default(), &extra, Shell::Cmd).is_err());
            for shell in [Shell::Pwsh, Shell::Posix] {
                assert!(command_line(program, &owner, &extra, shell).is_ok());
            }
        }
        // A line of the owner is cmd text as the owner wrote it.
        let line = line(r#"--profile "%USERPROFILE%\review""#);
        assert!(command_line(program, &line, &[], Shell::Cmd).is_ok());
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
