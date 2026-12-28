//! The models and the efforts that each agent program offers, for the
//! catalog (`catalog.rs`). Each program runs in the background with no
//! window, at most [`DEADLINE`] for one read:
//!
//! - Codex: `model/list` of its app server, with its plugins off: at most
//!   [`PAGES`] pages and [`MODELS`] models, without the hidden ones.
//! - Antigravity: `agy models`, one model on each line with tabs between the
//!   fields, and the choices of `--effort` in `agy --help`, which prints its
//!   help on its errors.
//! - Claude Code: the choices of `--effort` in `claude --help`, and the model
//!   aliases that its documentation names, as the source `aliases`.
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};

use serde_json::{Value, json};
use vvorkflow_protocol::{AgentCatalogSource, CatalogModel, MailAgent};

use super::catalog::{Entry, Source};
use super::launch::{is_effort, is_model};
use super::owner_commands::OwnerCommands;

/// The longest read of one program.
pub(crate) const DEADLINE: Duration = Duration::from_secs(10);
const PAGES: usize = 10;
const MODELS: usize = 256;
/// The most bytes of the output of one program that a read takes.
const OUTPUT: usize = 1024 * 1024;
/// The most bytes of the errors of a help that a read takes.
const HELP_ERRORS: usize = 64 * 1024;

/// The model aliases of the documentation of Claude Code.
const CLAUDE_ALIASES: [&str; 5] = ["opus", "sonnet", "haiku", "sonnet[1m]", "opusplan"];

/// Runs the programs that the launches run: the commands of the owner
/// (`agent.setCommands`), or the programs that the engine finds.
pub(crate) struct Discovery {
    commands: Arc<OwnerCommands>,
}

impl Discovery {
    pub(crate) fn new(commands: Arc<OwnerCommands>) -> Self {
        Self { commands }
    }

    fn program(&self, agent: MailAgent) -> PathBuf {
        let name = crate::ide::commands::agent_name(agent);
        PathBuf::from(crate::ide::commands::owner_command(self.commands.get(name), name).0)
    }
}

/// Reads `pipe` to its end and keeps only its first `most` bytes, so that a
/// program that prints more takes no more memory: the rest is read and
/// dropped.
async fn capped(pipe: Option<impl AsyncRead + Unpin>, most: usize) -> std::io::Result<Vec<u8>> {
    let Some(mut pipe) = pipe else {
        return Ok(Vec::new());
    };
    let mut kept = Vec::new();
    let mut buffer = [0; 8192];
    loop {
        let read = pipe.read(&mut buffer).await?;
        if read == 0 {
            return Ok(kept);
        }
        let room = most.saturating_sub(kept.len());
        kept.extend_from_slice(&buffer[..read.min(room)]);
    }
}

/// The output of `program` with `args`, at most [`OUTPUT`] bytes, and with
/// `errors` also its errors, at most [`HELP_ERRORS`] bytes, within the
/// deadline. Both pipes are read at once; the program dies at the deadline.
fn run(program: &Path, args: &[&str], errors: bool) -> Result<(String, String), String> {
    let failed = |error: std::io::Error| format!("{} does not start: {error}", program.display());
    let read = async {
        let mut command = super::background(program);
        command.args(args).stdout(Stdio::piped()).stderr(if errors {
            Stdio::piped()
        } else {
            Stdio::null()
        });
        let mut child = command.spawn().map_err(failed)?;
        let (out, err, status) = tokio::join!(
            capped(child.stdout.take(), OUTPUT),
            capped(child.stderr.take(), HELP_ERRORS),
            child.wait(),
        );
        Ok::<_, String>((
            out.map_err(failed)?,
            err.map_err(failed)?,
            status.map_err(failed)?,
        ))
    };
    // A late program ends with its future: the child dies on its drop.
    let (out, err, status) = block_on(async { tokio::time::timeout(DEADLINE, read).await })
        .map_err(|_| format!("{} did not answer in time.", program.display()))??;
    if !status.success() {
        return Err(format!("{} ended with {status}.", program.display()));
    }
    let text = |bytes: Vec<u8>| String::from_utf8_lossy(&bytes).into_owned();
    Ok((text(out), text(err)))
}

/// The output of `program` with `args`, within the deadline.
fn output(program: &Path, args: &[&str]) -> Result<String, String> {
    run(program, args, false).map(|(out, _)| out)
}

/// The help of `program`: its output, or its errors when only they have the
/// option `--effort`, as `agy --help` prints them.
fn help(program: &Path) -> Result<String, String> {
    let (out, errors) = run(program, &["--help"], true)?;
    let on_errors =
        option_block(&out, "--effort").is_none() && option_block(&errors, "--effort").is_some();
    Ok(if on_errors { errors } else { out })
}

/// Runs `future` on the runtime of the engine from a blocking thread, or on
/// a runtime of its own in a test.
fn block_on<F: std::future::Future>(future: F) -> F::Output {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) => handle.block_on(future),
        Err(_) => tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("a runtime starts")
            .block_on(future),
    }
}

/// Whether a line of a help text starts an option, such as `--effort`,
/// `-e, --effort` or `-h`.
fn is_option(line: &str) -> bool {
    let word = line.trim_start().as_bytes();
    match word {
        [b'-', b'-', ..] => true,
        [b'-', letter] => letter.is_ascii_alphanumeric(),
        [b'-', letter, next, ..] => {
            letter.is_ascii_alphanumeric() && matches!(next, b',' | b' ' | b'=' | b'\t')
        }
        _ => false,
    }
}

/// The text of the option `name` in a help text: its own line, and the
/// lines of its description after it, which are more indented, up to the
/// next option.
fn option_block(help: &str, name: &str) -> Option<String> {
    let indent = |line: &str| line.len() - line.trim_start().len();
    let mut lines = help.lines();
    let first = lines.find(|line| {
        is_option(line)
            && line
                .split([' ', ',', '=', '\t'])
                .any(|word| word.trim() == name)
    })?;
    let mut block = first.trim().to_owned();
    for line in lines {
        if line.trim().is_empty() {
            continue;
        }
        if indent(line) <= indent(first) || is_option(line) {
            break;
        }
        block.push('\n');
        block.push_str(line.trim());
    }
    Some(block)
}

/// The words of a list of choices, without their quotes.
fn choice_words(list: &str) -> impl Iterator<Item = &str> {
    list.split([',', '|'])
        .map(|choice| choice.trim().trim_matches(['"', '\'', '`', '.']))
}

/// The choices of `--effort` in the help of a program, in the option and
/// the lines of its description: after `possible values:`, `choices:` or
/// `one of:`, in braces, or in parentheses, brackets or angle brackets with
/// `,` or `|` between them, when each one is a valid effort.
pub(crate) fn effort_choices(help: &str) -> Vec<String> {
    let Some(text) = option_block(help, "--effort") else {
        return Vec::new();
    };
    let lower = text.to_ascii_lowercase();
    let until = |list: &'_ str, ends: &[char]| -> String {
        list[..list.find(ends).unwrap_or(list.len())].to_owned()
    };
    let keyword = ["possible values:", "choices:", "one of:"]
        .iter()
        .find_map(|key| {
            lower
                .find(key)
                .map(|i| until(&text[i + key.len()..], &[']', ')', '\n']))
        });
    let mut choices: Vec<String> = if let Some(list) = keyword {
        list.split([',', '|', ' '])
            .map(|choice| choice.trim().trim_matches(['"', '\'', '`', '.']))
            .filter(|choice| is_effort(choice))
            .map(str::to_owned)
            .collect()
    } else if let Some(i) = text.find('{') {
        // Braces only hold choices, as argparse and clap print them.
        choice_words(&until(&text[i + 1..], &['}']))
            .filter(|choice| is_effort(choice))
            .map(str::to_owned)
            .collect()
    } else {
        // The first group in which each word is an effort, such as
        // `(low, high)` or `<low|max>`, and not `<level>` or `(default: x)`.
        text.match_indices(['(', '[', '<'])
            .find_map(|(i, open)| {
                let close = match open {
                    "(" => ')',
                    "[" => ']',
                    _ => '>',
                };
                let list = until(&text[i + 1..], &[close]);
                let words: Vec<&str> = choice_words(&list).collect();
                (words.len() > 1 && words.iter().all(|word| is_effort(word)))
                    .then(|| words.into_iter().map(str::to_owned).collect())
            })
            .unwrap_or_default()
    };
    choices.dedup();
    choices
}

/// The models of the output of `agy models`: the ID in the first field and
/// a label in the second, after an optional header, and the default where a
/// field says so.
pub(crate) fn agy_models(text: &str) -> Vec<CatalogModel> {
    let mut models = Vec::new();
    for line in text.lines() {
        let fields: Vec<&str> = line.split('\t').map(str::trim).collect();
        let Some(id) = fields.first().copied().filter(|id| is_model(id)) else {
            continue;
        };
        if matches!(id.to_ascii_lowercase().as_str(), "id" | "model" | "name") {
            continue;
        }
        let is_default = fields[1..].iter().any(|f| {
            matches!(
                f.to_ascii_lowercase().as_str(),
                "default" | "*" | "true" | "yes"
            )
        });
        models.push(CatalogModel {
            id: id.to_owned(),
            label: fields
                .get(1)
                .filter(|label| !label.is_empty() && label.len() <= 128)
                .map(|label| (*label).to_owned()),
            is_default,
            efforts: None,
            default_effort: None,
        });
        if models.len() == MODELS {
            break;
        }
    }
    models
}

/// The models of one page of `model/list` of the Codex app server, without
/// the hidden ones, and the cursor of the next page.
pub(crate) fn codex_page(page: &Value) -> (Vec<CatalogModel>, Option<String>) {
    let effort = |value: &Value| {
        value
            .as_str()
            .or_else(|| value["reasoningEffort"].as_str())
            .filter(|effort| is_effort(effort))
            .map(str::to_owned)
    };
    let models = page["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|model| model["hidden"] != true)
        .filter_map(|model| {
            let id = model["model"].as_str().or_else(|| model["id"].as_str())?;
            is_model(id).then_some(())?;
            let efforts: Vec<String> = model["supportedReasoningEfforts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(effort)
                .collect();
            Some(CatalogModel {
                id: id.to_owned(),
                label: model["displayName"]
                    .as_str()
                    .filter(|label| label.len() <= 128)
                    .map(str::to_owned),
                is_default: model["isDefault"] == true,
                default_effort: effort(&model["defaultReasoningEffort"]),
                efforts: (!efforts.is_empty()).then_some(efforts),
            })
        })
        .collect();
    let next = page["nextCursor"].as_str().map(str::to_owned);
    (models, next)
}

/// The efforts of a whole catalog: each effort of a model, in order.
fn all_efforts(models: &[CatalogModel]) -> Vec<String> {
    let mut efforts: Vec<String> = Vec::new();
    for effort in models.iter().flat_map(|m| m.efforts.iter().flatten()) {
        if !efforts.contains(effort) {
            efforts.push(effort.clone());
        }
    }
    efforts
}

fn codex(program: &Path) -> Result<Entry, String> {
    let read = async {
        let mut server = super::codex::Server::open(program, false)
            .await
            .map_err(|_| "The Codex app server does not start.".to_owned())?;
        let mut models = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..PAGES {
            let page = server
                .request("model/list", json!({ "cursor": cursor, "limit": 100 }))
                .await
                .map_err(|_| "The Codex app server has no model list.".to_owned())?;
            let (found, next) = codex_page(&page);
            models.extend(found);
            cursor = next;
            if cursor.is_none() || models.len() >= MODELS {
                break;
            }
        }
        server.close().await;
        models.truncate(MODELS);
        Ok::<_, String>(models)
    };
    let models = block_on(async { tokio::time::timeout(DEADLINE, read).await })
        .map_err(|_| "The Codex app server did not answer in time.".to_owned())??;
    Ok(Entry {
        cli_version: None,
        updated_at: 0,
        source: AgentCatalogSource::Cli,
        efforts: all_efforts(&models),
        models,
    })
}

impl Source for Discovery {
    fn read(&self, agent: MailAgent) -> Result<Entry, String> {
        let program = self.program(agent);
        let mut entry = match agent {
            MailAgent::Codex => codex(&program)?,
            MailAgent::Agy => {
                let models = agy_models(&output(&program, &["models"])?);
                Entry {
                    cli_version: None,
                    updated_at: 0,
                    source: AgentCatalogSource::Cli,
                    efforts: effort_choices(&help(&program)?),
                    models,
                }
            }
            MailAgent::Claude => Entry {
                cli_version: None,
                updated_at: 0,
                source: AgentCatalogSource::Aliases,
                efforts: effort_choices(&help(&program)?),
                models: CLAUDE_ALIASES
                    .iter()
                    .map(|alias| CatalogModel {
                        id: (*alias).to_owned(),
                        label: None,
                        is_default: false,
                        efforts: None,
                        default_effort: None,
                    })
                    .collect(),
            },
        };
        entry.cli_version = self.version(agent);
        Ok(entry)
    }

    fn version(&self, agent: MailAgent) -> Option<String> {
        let text = output(&self.program(agent), &["--version"]).ok()?;
        let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;
        Some(line.chars().take(128).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The options around `--effort` in `claude --help` of Claude Code
    /// 2.1.355, as it prints them: the choices are on the next line, and the
    /// options before and after have parentheses of their own.
    const CLAUDE_2_1_355: &str = r#"  --disallowedTools, --disallowed-tools <tools...>
      Comma or space-separated list of tool names to deny (e.g. "Bash(git *)
      Edit")
  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --environment <environment_id>        Create a new cloud session that runs on
                                        the given self-hosted environment
                                        (ccpool_...).
"#;

    /// The options around `--effort` in `agy --help` of Antigravity 1.6.1,
    /// whose `--effort` has no placeholder.
    const AGY_1_6_1: &str = "  --disable-slash-commands        Disable slash command and skill expansion in print mode
  --effort                        Reasoning effort for the current CLI session (none|low|medium|high|xhigh|max)
  --hub                           Serve the Web UI on a local port instead of the terminal UI
";

    #[test]
    fn the_choices_of_an_option_can_be_on_the_lines_after_it() {
        assert_eq!(
            effort_choices(CLAUDE_2_1_355),
            ["low", "medium", "high", "xhigh", "max"]
        );
        assert_eq!(
            effort_choices(AGY_1_6_1),
            ["none", "low", "medium", "high", "xhigh", "max"]
        );
        // Only `--effort` gives choices: not `(ccpool_...)` of the option
        // after it, or the text in parentheses of the option before it.
        let others = CLAUDE_2_1_355.replace("--effort <level>  ", "--effortless     ");
        assert!(effort_choices(&others).is_empty());
        assert!(
            option_block(CLAUDE_2_1_355, "--effort")
                .is_some_and(|block| { !block.contains("ccpool") && !block.contains("Bash") })
        );
        // A long help of clap puts its values a few lines lower.
        let clap = "Options:
      --effort <EFFORT>
          The reasoning effort

          [default: high]
          [possible values: low, high]

  -h, --help
          Print help
";
        assert_eq!(effort_choices(clap), ["low", "high"]);
        // The block ends at the next option, and a word in another option or
        // in the usage line is not the option.
        let other = "Usage: x [--effort <level>]
  --effort <level>  The effort, see --models
  --models          (low, high)
";
        assert!(effort_choices(other).is_empty());
        // An example or a default in parentheses is not a list of choices.
        let example = "  --effort <level>  The effort (default: \"high\") (e.g. \"low, max!\")\n";
        assert!(effort_choices(example).is_empty());
        assert_eq!(
            effort_choices("  -e, --effort <level>  The effort\n        (low|max)\n"),
            ["low", "max"]
        );
    }

    #[test]
    fn the_effort_choices_come_from_each_form_of_a_help() {
        let clap = "  --effort <EFFORT>  The effort [possible values: low, medium, high, xhigh]\n  -h, --help";
        assert_eq!(effort_choices(clap), ["low", "medium", "high", "xhigh"]);
        let commander =
            "  --effort <level>   Effort level (choices: \"low\", \"medium\", \"high\")\n  --model";
        assert_eq!(effort_choices(commander), ["low", "medium", "high"]);
        assert_eq!(
            effort_choices("  --effort {low,high,true}\n"),
            ["low", "high"]
        );
        assert_eq!(
            effort_choices("  --effort <low|max>  The effort\n"),
            ["low", "max"]
        );
        assert!(effort_choices("  --effort <level>  The effort\n").is_empty());
        assert!(effort_choices("  --model <m>\n").is_empty());
    }

    #[test]
    fn agy_lists_one_model_on_each_line() {
        let text = "ID\tNAME\tDEFAULT\ngemini-3-pro\tGemini 3 Pro\t*\nclaude-sonnet-4.5\tSonnet\t\n-bad\tx\t\n\n";
        let models = agy_models(text);
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "gemini-3-pro");
        assert_eq!(models[0].label.as_deref(), Some("Gemini 3 Pro"));
        assert!(models[0].is_default && !models[1].is_default);
    }

    #[test]
    fn codex_skips_the_hidden_models_and_keeps_their_efforts() {
        let page = json!({
            "data": [
                {"id": "a", "model": "gpt-5.5", "displayName": "GPT-5.5", "isDefault": true,
                 "supportedReasoningEfforts": [{"reasoningEffort": "low"}, {"reasoningEffort": "xhigh"}],
                 "defaultReasoningEffort": "low"},
                {"model": "secret", "hidden": true},
                {"model": "-bad"}
            ],
            "nextCursor": "next"
        });
        let (models, next) = codex_page(&page);
        assert_eq!(next.as_deref(), Some("next"));
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "gpt-5.5");
        assert_eq!(
            models[0].efforts.as_deref(),
            Some(&["low".to_owned(), "xhigh".to_owned()][..])
        );
        assert_eq!(models[0].default_effort.as_deref(), Some("low"));
        assert_eq!(all_efforts(&models), ["low", "xhigh"]);
    }

    /// A fake program that prints `text` for any arguments.
    fn fake(folder: &Path, name: &str, text: &str) -> PathBuf {
        fake_to(folder, name, text, false)
    }

    /// A fake program that prints `text` for any arguments, on its errors
    /// with `errors`, and exits with 0.
    fn fake_to(folder: &Path, name: &str, text: &str, errors: bool) -> PathBuf {
        #[cfg(windows)]
        {
            let path = folder.join(format!("{name}.cmd"));
            let to = if errors { " 1>&2" } else { "" };
            let lines: String = text
                .lines()
                .map(|line| {
                    let mut kept = String::new();
                    for c in line.chars() {
                        if "^|<>&".contains(c) {
                            kept.push('^');
                        }
                        kept.push(c);
                    }
                    format!("echo {kept}{to}\r\n")
                })
                .collect();
            std::fs::write(&path, format!("@echo off\r\n{lines}")).unwrap();
            path
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let path = folder.join(name);
            let to = if errors { " >&2" } else { "" };
            let script = format!("#!/bin/sh\ncat <<'EOF'{to}\n{text}\nEOF\n");
            std::fs::write(&path, script).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }
    }

    /// A fake program that prints the file `out` on its output and the file
    /// `errors` on its errors, and exits with 0.
    fn fake_files(folder: &Path, out: &Path, errors: &Path) -> PathBuf {
        #[cfg(windows)]
        {
            let path = folder.join("loud.cmd");
            let script = format!(
                "@echo off\r\ntype \"{}\"\r\ntype \"{}\" 1>&2\r\n",
                out.display(),
                errors.display()
            );
            std::fs::write(&path, script).unwrap();
            path
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let path = folder.join("loud");
            let script = format!(
                "#!/bin/sh\ncat '{}'\ncat '{}' >&2\n",
                out.display(),
                errors.display()
            );
            std::fs::write(&path, script).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }
    }

    #[test]
    fn a_read_keeps_only_the_first_bytes_of_a_program_that_prints_far_more() {
        let root = tempfile::tempdir().unwrap();
        // 8 MiB on each stream: the output has no option, and the errors
        // start with the help.
        let filler = "x".repeat(63) + "\n";
        let more = filler.repeat(8 * 1024 * 1024 / filler.len());
        let out = root.path().join("out.txt");
        let errors = root.path().join("errors.txt");
        std::fs::write(&out, &more).unwrap();
        std::fs::write(
            &errors,
            format!("  --effort <level>  The effort (low|max)\n{more}"),
        )
        .unwrap();
        let program = fake_files(root.path(), &out, &errors);
        let (kept, kept_errors) = run(&program, &["--help"], true).unwrap();
        assert_eq!(kept.len(), OUTPUT);
        assert_eq!(kept_errors.len(), HELP_ERRORS);
        assert_eq!(effort_choices(&help(&program).unwrap()), ["low", "max"]);
        // Without `errors`, the errors are not read at all.
        assert_eq!(run(&program, &["--help"], false).unwrap().1, "");
    }

    #[test]
    fn a_help_on_the_errors_gives_its_efforts_as_agy_prints_it() {
        let root = tempfile::tempdir().unwrap();
        // agy 1.6.1 exits with 0 and prints its help only on its errors.
        let agy = fake_to(root.path(), "agy", AGY_1_6_1, true);
        assert_eq!(output(&agy, &["--help"]).unwrap(), "");
        assert_eq!(
            effort_choices(&help(&agy).unwrap()),
            ["none", "low", "medium", "high", "xhigh", "max"]
        );
        // The output wins when it has the option, as Claude Code prints it.
        let claude = fake(
            root.path(),
            "claude",
            "  --effort <level>  The effort (low|max)",
        );
        assert_eq!(effort_choices(&help(&claude).unwrap()), ["low", "max"]);
    }

    #[test]
    fn a_fake_program_gives_its_version_and_its_efforts() {
        let root = tempfile::tempdir().unwrap();
        let program = fake(
            root.path(),
            "claude",
            "2.5.0 (Claude Code)\n  --effort LEVEL  One of: low, high\n  -h",
        );
        assert!(
            output(&program, &["--version"])
                .unwrap()
                .starts_with("2.5.0")
        );
        assert_eq!(
            effort_choices(&output(&program, &["--help"]).unwrap()),
            ["low", "high"]
        );
        let missing = root.path().join("missing");
        assert!(output(&missing, &["--version"]).is_err());
    }

    // The programs of this computer. Run with `cargo test -- --ignored`.
    #[test]
    #[ignore = "runs the agent programs of this computer"]
    fn the_programs_of_this_computer_list_their_models() {
        let discovery = Discovery::new(Arc::default());
        for agent in [MailAgent::Claude, MailAgent::Codex, MailAgent::Agy] {
            match discovery.read(agent) {
                Ok(entry) => println!("{agent:?}: {entry:?}"),
                Err(error) => println!("{agent:?}: {error}"),
            }
        }
    }
}
