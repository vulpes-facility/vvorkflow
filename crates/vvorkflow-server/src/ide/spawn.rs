//! Agent launches from the local IDE endpoint. The chosen shell starts a
//! native forwarding helper. Only that helper sees the program arguments.
mod arguments;
mod batch;
mod native;

use serde::Deserialize;
use std::path::Path;
use vvorkflow_protocol::{MailAgent, TerminalProfile};

pub use native::run_agent;
use native::{HELPER, PROGRAM, PROMPT, Program};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shell {
    Cmd,
    Pwsh,
    Posix,
}

/// The shell of a program path, by the name of its file.
fn shell_of(program: &str) -> Shell {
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

/// The owner's argument line or the list of words in old settings.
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

/// Construct the final argument vector once. The shell has no part in
/// the interpretation of these arguments, even for a program in a shim.
pub(crate) fn program(
    agent: MailAgent,
    path: String,
    owner: Args,
    model: Option<&str>,
    effort: Option<&str>,
    prompt: String,
) -> Result<Program, String> {
    if path.is_empty() || path.chars().any(char::is_control) {
        return Err("Check the program path in Settings > Agents.".into());
    }
    let extra = model_args(agent, &owner, model, effort)?;
    let mut args = arguments::owner_args(agent, &owner)?;
    args.extend(extra);
    let flag = match agent {
        MailAgent::Claude | MailAgent::Codex => "--",
        MailAgent::Agy => "--prompt-interactive",
    };
    args.extend([flag.into(), prompt]);
    // A batch file has limits that a native program has not. Report them
    // before a session or a ledger record exists.
    if cfg!(windows) && batch::is_batch(&path) {
        batch::check(&path, &args)?;
    }
    Ok(Program { path, args })
}

/// The profile still runs a single command and ends with it. Only the
/// private CLI path is part of that command. The payload goes through
/// the environment to the helper, which removes it before starting the agent.
pub(crate) fn launch_profile(
    shell: &TerminalProfile,
    helper: &Path,
    mut program: Program,
) -> Result<(TerminalProfile, Vec<(String, String)>), String> {
    let path = helper
        .to_str()
        .ok_or("The workspace CLI path is not UTF-8.")?;
    let mut profile = shell.clone();
    let mut command = path.to_owned();
    profile.arguments = match shell_of(&shell.program) {
        Shell::Cmd => {
            // No outer quotes on /c. cmd expands the variable once after
            // removing the outer quotes, so it keeps those of the path.
            command = format!(r#""{path}" --run-agent"#);
            ["/d", "/v:off", "/s", "/c", "%VVORKFLOW_LAUNCH%"]
                .map(Into::into)
                .into()
        }
        // A Ctrl+C stops the script of PowerShell after the agent exits, so
        // a plain `; exit` would not run. The `finally` block runs anyway.
        Shell::Pwsh => vec![
            "-NoLogo".into(),
            "-Command".into(),
            "try { & $env:VVORKFLOW_LAUNCH --run-agent } finally { exit $LASTEXITCODE }".into(),
        ],
        Shell::Posix => {
            let mut args = Vec::new();
            if cfg!(target_os = "macos") {
                args.push("-l".into());
            }
            args.extend([
                "-c".into(),
                r#"exec "$VVORKFLOW_LAUNCH" --run-agent"#.into(),
            ]);
            args
        }
    };
    // cmd ignores inherited variables over 8191 characters. Even a
    // 4096-byte prompt can exceed that limit after JSON escaping.
    let prompt = program.args.pop().ok_or("Missing first prompt.")?;
    let value = serde_json::to_string(&program).map_err(|error| error.to_string())?;
    Ok((
        profile,
        vec![
            (HELPER.into(), command),
            (PROGRAM.into(), value),
            (PROMPT.into(), prompt),
        ],
    ))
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
    fn the_first_prompt_is_one_argument_after_the_owner_model_and_effort() {
        let prompt = "--help ! \"quoted\" | '*'\t한글 \\";
        let build = |agent| {
            program(
                agent,
                "agent path".into(),
                line("--verbose"),
                Some("sonnet[1m]"),
                Some("high"),
                prompt.into(),
            )
            .unwrap()
            .args
        };
        assert_eq!(
            build(MailAgent::Claude),
            [
                "--verbose",
                "--model",
                "sonnet[1m]",
                "--effort",
                "high",
                "--",
                prompt
            ]
        );
        assert_eq!(
            build(MailAgent::Codex),
            [
                "--verbose",
                "-m",
                "sonnet[1m]",
                "-c",
                "model_reasoning_effort=high",
                "--",
                prompt
            ]
        );
        assert_eq!(
            build(MailAgent::Agy),
            [
                "--verbose",
                "--model",
                "sonnet[1m]",
                "--effort",
                "high",
                "--prompt-interactive",
                prompt
            ]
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
    fn only_the_helper_is_a_shell_command() {
        let prompt = "\" % ! & | < > ^ ( )\t한글";
        for name in [
            r"C:\Windows\System32\cmd.exe",
            "pwsh.exe",
            "powershell.exe",
            "/bin/zsh",
        ] {
            let shell = TerminalProfile {
                name: "shell".into(),
                program: name.into(),
                arguments: vec!["-l".into()],
                default: true,
            };
            let target = program(
                MailAgent::Codex,
                "codex".into(),
                Args::default(),
                None,
                None,
                prompt.into(),
            )
            .unwrap();
            let (profile, env) = launch_profile(&shell, Path::new("a path/vv"), target).unwrap();
            assert!(profile.arguments.iter().all(|word| !word.contains(prompt)));
            let payload: Program = serde_json::from_str(&env[1].1).unwrap();
            assert_eq!(payload.args, ["--"]);
            assert_eq!(env[2], (PROMPT.to_owned(), prompt.to_owned()));
            match shell_of(name) {
                Shell::Cmd => {
                    assert_eq!(
                        profile.arguments,
                        ["/d", "/v:off", "/s", "/c", "%VVORKFLOW_LAUNCH%"]
                    );
                    assert_eq!(env[0].1, r#""a path/vv" --run-agent"#);
                }
                Shell::Pwsh => assert!(
                    profile
                        .arguments
                        .last()
                        .unwrap()
                        .contains("& $env:VVORKFLOW_LAUNCH --run-agent")
                ),
                Shell::Posix => {
                    assert_eq!(
                        profile.arguments.contains(&"-l".into()),
                        cfg!(target_os = "macos")
                    );
                    assert_eq!(
                        profile.arguments.last().unwrap(),
                        r#"exec "$VVORKFLOW_LAUNCH" --run-agent"#
                    );
                }
            }
        }
    }

    /// A native program takes each first prompt that the CLI allows. A
    /// batch file takes only the prompts whose line `cmd.exe` can run.
    #[test]
    fn a_native_program_takes_the_longest_prompt_and_a_batch_file_its_line() {
        let prompt = "%".repeat(crate::agent_tools::launch::MAX_PROMPT_BYTES);
        let start = |path: &str| {
            program(
                MailAgent::Codex,
                path.into(),
                Args::default(),
                None,
                None,
                prompt.clone(),
            )
        };
        assert_eq!(start("codex.exe").unwrap().args.last(), Some(&prompt));
        assert_eq!(start("codex.cmd").is_err(), cfg!(windows));
        assert!(start("codex.cmd").map_or_else(|e| !e.contains('%'), |_| true));
    }

    #[test]
    fn only_a_windows_batch_file_cannot_take_a_line_feed() {
        for name in [
            "program.exe",
            "program.BaT",
            "program.cMd",
            "bat.exe",
            "claude",
        ] {
            let result = program(
                MailAgent::Claude,
                name.into(),
                Args::default(),
                None,
                None,
                "a\nb".into(),
            );
            let refused = cfg!(windows) && matches!(name, "program.BaT" | "program.cMd");
            assert_eq!(result.is_err(), refused);
        }
        assert!(
            program(
                MailAgent::Claude,
                "bad\npath".into(),
                Args::default(),
                None,
                None,
                "ok".into()
            )
            .is_err()
        );
    }
}
