//! The models and the efforts that each agent program offers, for the
//! catalog (`catalog.rs`). Each program runs in the background with no
//! window, at most [`DEADLINE`] for one read:
//!
//! - Codex: `model/list` of its app server, with its plugins off: at most
//!   [`PAGES`] pages and [`MODELS`] models, without the hidden ones.
//! - Antigravity: `agy models`, one model on each line with tabs between the
//!   fields, and the choices of `--effort` in `agy --help`.
//! - Claude Code: the choices of `--effort` in `claude --help`, and the model
//!   aliases that its documentation names, as the source `aliases`.
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{Value, json};
use vvorkflow_protocol::{AgentCatalogSource, CatalogModel, MailAgent};

use super::catalog::{Entry, Source};
use super::launch::{is_effort, is_model};

/// The longest read of one program.
pub(crate) const DEADLINE: Duration = Duration::from_secs(10);
const PAGES: usize = 10;
const MODELS: usize = 256;
/// The most bytes of the output of one program that a read takes.
const OUTPUT: usize = 1024 * 1024;

/// The model aliases of the documentation of Claude Code.
const CLAUDE_ALIASES: [&str; 5] = ["opus", "sonnet", "haiku", "sonnet[1m]", "opusplan"];

/// Runs the programs that the launches run: the commands of the owner in
/// the settings of the app, or the programs that the engine finds.
pub(crate) struct Discovery {
    settings: Option<PathBuf>,
}

impl Discovery {
    pub(crate) fn new(settings: Option<PathBuf>) -> Self {
        Self { settings }
    }

    fn program(&self, agent: MailAgent) -> PathBuf {
        let name = crate::ide::commands::agent_name(agent);
        PathBuf::from(crate::ide::commands::owner_command(self.settings.as_deref(), name).0)
    }
}

/// The output of `program` with `args`, within the deadline.
fn output(program: &Path, args: &[&str]) -> Result<String, String> {
    let run = async {
        let mut command = super::background(program);
        command.args(args).stdout(std::process::Stdio::piped());
        tokio::time::timeout(DEADLINE, command.output()).await
    };
    let output = block_on(run)
        .map_err(|_| format!("{} did not answer in time.", program.display()))?
        .map_err(|error| format!("{} does not start: {error}", program.display()))?;
    if !output.status.success() {
        return Err(format!(
            "{} ended with {}.",
            program.display(),
            output.status
        ));
    }
    let take = output.stdout.len().min(OUTPUT);
    Ok(String::from_utf8_lossy(&output.stdout[..take]).into_owned())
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

/// The choices of `--effort` in the help of a program: after `possible
/// values:`, `choices:` or `one of:`, in braces, or in brackets with `|`
/// between them, each a valid effort.
pub(crate) fn effort_choices(help: &str) -> Vec<String> {
    let Some(at) = help.find("--effort") else {
        return Vec::new();
    };
    // The option and its description, up to the next option.
    let rest = &help[at + "--effort".len()..];
    let text = &rest[..rest.find("\n  -").unwrap_or(rest.len())];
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
    let braces = || text.find('{').map(|i| until(&text[i + 1..], &['}']));
    let bars = || {
        ['<', '(', '['].iter().find_map(|open| {
            let i = text.find(*open)?;
            let list = until(&text[i + 1..], &['>', ')', ']']);
            list.contains('|').then_some(list)
        })
    };
    let list = keyword.or_else(braces).or_else(bars).unwrap_or_default();
    let mut choices: Vec<String> = list
        .split([',', '|', ' '])
        .map(|choice| choice.trim().trim_matches(['"', '\'', '`', '.']))
        .filter(|choice| is_effort(choice))
        .map(str::to_owned)
        .collect();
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
                    efforts: effort_choices(&output(&program, &["--help"])?),
                    models,
                }
            }
            MailAgent::Claude => Entry {
                cli_version: None,
                updated_at: 0,
                source: AgentCatalogSource::Aliases,
                efforts: effort_choices(&output(&program, &["--help"])?),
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
        #[cfg(windows)]
        {
            let path = folder.join(format!("{name}.cmd"));
            let lines: String = text
                .lines()
                .map(|line| format!("echo {line}\r\n"))
                .collect();
            std::fs::write(&path, format!("@echo off\r\n{lines}")).unwrap();
            path
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let path = folder.join(name);
            std::fs::write(&path, format!("#!/bin/sh\ncat <<'EOF'\n{text}\nEOF\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }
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
        let discovery = Discovery::new(None);
        for agent in [MailAgent::Claude, MailAgent::Codex, MailAgent::Agy] {
            match discovery.read(agent) {
                Ok(entry) => println!("{agent:?}: {entry:?}"),
                Err(error) => println!("{agent:?}: {error}"),
            }
        }
    }
}
