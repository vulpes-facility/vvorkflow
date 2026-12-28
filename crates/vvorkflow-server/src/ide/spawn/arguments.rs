//! Convert the owner's arguments to words once, before the launch.
//! Never interpolate a prompt into a line of shell text.

use super::{AgentArguments, MailAgent};

const ARGUMENTS: &str = "the program arguments in Settings > Agents";

/// The words of the owner's arguments.
fn words(args: &AgentArguments) -> Result<Vec<String>, String> {
    match args {
        AgentArguments::List(words) => Ok(words.clone()),
        AgentArguments::Line(line) => {
            // A backslash in a Windows path is not a shell escape.
            #[cfg(windows)]
            let line = line.replace('\\', r"\\");
            shell_words::split(line.as_str())
                .map_err(|_| format!("Close the quotes in {ARGUMENTS}."))
        }
    }
}

// A value such as the name in `--model name` is not a positional prompt.
// Options with an equals sign have already consumed their value.
fn takes_value(agent: MailAgent, flag: &str) -> bool {
    match flag {
        "--model" | "--add-dir" => true,
        _ => match agent {
            MailAgent::Codex => matches!(
                flag,
                "-m" | "-c"
                    | "--config"
                    | "--enable"
                    | "--disable"
                    | "--remote"
                    | "--remote-auth-token-env"
                    | "--env"
                    | "-i"
                    | "--image"
                    | "--local-provider"
                    | "-p"
                    | "--profile"
                    | "-s"
                    | "--sandbox"
                    | "-C"
                    | "--cd"
                    | "-a"
                    | "--ask-for-approval"
            ),
            MailAgent::Claude => matches!(
                flag,
                "--agent"
                    | "--agents"
                    | "--allowedTools"
                    | "--allowed-tools"
                    | "--append-system-prompt"
                    | "--autocompact"
                    | "--betas"
                    | "--cloud"
                    | "-d"
                    | "--debug"
                    | "--debug-file"
                    | "--disallowedTools"
                    | "--disallowed-tools"
                    | "--effort"
                    | "--environment"
                    | "--fallback-model"
                    | "--file"
                    | "--from-pr"
                    | "--input-format"
                    | "--json-schema"
                    | "--max-budget-usd"
                    | "--mcp-config"
                    | "-n"
                    | "--name"
                    | "--output-format"
                    | "--permission-mode"
                    | "--permission-prompts"
                    | "--plugin-dir"
                    | "--plugin-url"
                    | "--prompt-suggestions"
                    | "--remote-control"
                    | "--remote-control-session-name-prefix"
                    | "-r"
                    | "--resume"
                    | "--session-id"
                    | "--setting-sources"
                    | "--settings"
                    | "--system-prompt"
                    | "--system-prompt-snapshot"
                    | "--teleport"
                    | "--tools"
                    | "-w"
                    | "--worktree"
            ),
            MailAgent::Agy => matches!(
                flag,
                "--agent"
                    | "--conversation"
                    | "-r"
                    | "--resume"
                    | "--effort"
                    | "--hub-port"
                    | "--input-format"
                    | "--json-schema"
                    | "--log-file"
                    | "--mode"
                    | "--print-timeout"
                    | "--project"
                    | "--settings"
            ),
        },
    }
}

fn conflicts(agent: MailAgent, flag: &str) -> bool {
    matches!(
        flag,
        "--" | "-" | "--prompt" | "--prompt-interactive" | "--print"
    ) || (agent != MailAgent::Codex && flag == "-p")
        || (agent == MailAgent::Agy && flag == "-i")
        || !flag.starts_with('-')
}

/// An explicit first prompt or a positional in the owner's settings would
/// compete with the argument of this launch. Keep the text out of errors.
pub(super) fn owner_args(agent: MailAgent, owner: &AgentArguments) -> Result<Vec<String>, String> {
    if matches!(owner, AgentArguments::Line(text) if text.chars().any(char::is_control)) {
        return Err(format!("Remove the control character from {ARGUMENTS}."));
    }
    let words = words(owner)?;
    if words.iter().any(|word| word.chars().any(char::is_control)) {
        return Err(format!("Remove the control character from {ARGUMENTS}."));
    }
    let mut options = words.iter().peekable();
    while let Some(word) = options.next() {
        let flag = word.split('=').next().unwrap_or_default();
        if conflicts(agent, flag) {
            return Err(format!(
                "Remove the positional argument, prompt or print option from {ARGUMENTS}. This launch supplies the first prompt."
            ));
        }
        if !word.contains('=')
            && takes_value(agent, flag)
            && options.peek().is_some_and(|next| !next.starts_with('-'))
        {
            options.next();
        }
    }
    Ok(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_flags_and_positionals_are_not_program_options() {
        for agent in [MailAgent::Claude, MailAgent::Codex, MailAgent::Agy] {
            for line in [
                r#"--model model "an earlier prompt""#,
                "first",
                "--",
                "--prompt=old",
                "--print",
            ] {
                let error = owner_args(agent, &AgentArguments::Line(line.into())).unwrap_err();
                assert!(error.contains("Settings > Agents") && !error.contains("earlier"));
            }
            assert!(owner_args(agent, &AgentArguments::List(vec!["old prompt".into()])).is_err());
            assert!(
                owner_args(agent, &AgentArguments::Line("--model 'unterminated".into())).is_err()
            );
        }
        for flag in ["-i", "--prompt-interactive", "-p", "--prompt"] {
            assert!(
                owner_args(
                    MailAgent::Agy,
                    &AgentArguments::List(vec![flag.into(), "old".into()])
                )
                .is_err()
            );
        }
        assert!(owner_args(MailAgent::Claude, &AgentArguments::Line("-p".into())).is_err());
    }

    #[test]
    fn option_values_are_not_first_prompts() {
        let line = r#"--model "two words" --system-prompt "a role" --verbose"#;
        assert_eq!(
            owner_args(MailAgent::Claude, &AgentArguments::Line(line.into())).unwrap(),
            [
                "--model",
                "two words",
                "--system-prompt",
                "a role",
                "--verbose"
            ]
        );
        let words = ["-c", "mode=fast", "-p", "work", "-i", "one image.png"];
        assert_eq!(
            owner_args(
                MailAgent::Codex,
                &AgentArguments::List(words.map(Into::into).into())
            )
            .unwrap(),
            words
        );
        assert!(
            owner_args(
                MailAgent::Agy,
                &AgentArguments::Line("--model=x --effort high".into())
            )
            .is_ok()
        );
    }
}
