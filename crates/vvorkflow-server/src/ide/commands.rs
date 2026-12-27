//! The `vv ide` commands of an agent (`docs/architecture/workbench.md`,
//! "IDE actions of agents"): only on the local mail endpoint, and only in
//! the workspace of the caller and its open worktrees. An agent lists the
//! terminals and the agents, opens a file or a diff in a background tab, and
//! launches a terminal as the launch policy allows. After the initial
//! argument, instructions go by Pager. No command types into a terminal, closes
//! one, or changes a setting.
use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use vvorkflow_engine::RealPath;
use vvorkflow_engine::session::{Launch, LaunchOrigin};
use vvorkflow_protocol::{
    IdeOpen, IdeOpenKind, ListProfiles, ListSessions, MailAgent, MailLaunch, ReadFile, ReadStatus,
    SessionInfo, TerminalProfile,
};

use super::spawn;
use crate::agent_tools::launch::{Caller, LaunchRequest, admit};
use crate::connection::Shared;
use crate::mailbox::{IdeCaller, launch_fields};

/// A command of `vv ide`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum IdeCommand {
    Terminals,
    Agents,
    /// `path` is absolute: the CLI joins a relative path to its folder.
    Open {
        path: String,
        line: Option<u32>,
        column: Option<u32>,
        diff: bool,
    },
    Launch {
        profile: String,
        worktree: Option<String>,
        /// The shell profile that runs the agent, or the shell to launch.
        shell: Option<String>,
        model: Option<String>,
        effort: Option<String>,
        prompt: Option<String>,
    },
}

/// The columns and the rows of a launched terminal until a workbench shows
/// it.
const SIZE: (u16, u16) = (120, 30);

/// The variables of the engine that a launched agent never gets: the
/// session of an agent that started the engine, and the effort that would
/// win over the one of the launch.
const STRIPPED: [&str; 4] = [
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_EFFORT_LEVEL",
    "CLAUDE_CODE_SSE_PORT",
];

pub(crate) async fn run(
    shared: &Shared,
    caller: IdeCaller,
    command: IdeCommand,
) -> Result<Value, String> {
    match command {
        IdeCommand::Terminals => terminals(shared, &caller).await,
        IdeCommand::Agents => Ok(agents(shared, &caller)),
        IdeCommand::Open {
            path,
            line,
            column,
            diff,
        } => open(shared, &caller, &path, line, column, diff).await,
        IdeCommand::Launch {
            profile,
            worktree,
            shell,
            model,
            effort,
            prompt,
        } => {
            let request = LaunchRequest {
                profile,
                model,
                effort,
                prompt,
            };
            launch(shared, &caller, request, worktree, shell).await
        }
    }
}

/// The sessions of the earlier engines of the user, which keep their
/// sessions during a handover.
async fn earlier_sessions(shared: &Shared) -> Vec<SessionInfo> {
    match crate::router::SessionRouter::earlier(shared) {
        Some(router) => router.list_sessions(Vec::new()).await,
        None => Vec::new(),
    }
}

async fn terminals(shared: &Shared, caller: &IdeCaller) -> Result<Value, String> {
    let mut sessions = earlier_sessions(shared).await;
    sessions.extend(
        shared
            .engine
            .list_sessions(ListSessions { watch_ends: None }),
    );
    let workspace = caller.workspace.clone();
    let own = caller.session.id.as_str().to_owned();
    let list: Vec<Value> = sessions
        .into_iter()
        .filter(|info| info.workspace.as_deref() == Some(workspace.as_str()))
        .map(|info| {
            let launched = info.launched.as_ref();
            json!({
                "id": info.id,
                "title": info.title,
                "folder": shown(&info.folder),
                "launchedBy": launched.and_then(|l| l.parent_agent.clone()),
                "profile": launched.map(|l| l.profile.clone()),
                "model": launched.and_then(|l| l.model.clone()),
                "effort": launched.and_then(|l| l.effort.clone()),
                "promptBytes": launched.and_then(|l| l.prompt_bytes),
                "depth": launched.map_or(0, |l| l.depth),
                "self": info.id == own,
            })
        })
        .collect();
    Ok(json!({ "terminals": list }))
}

fn agents(shared: &Shared, caller: &IdeCaller) -> Value {
    let policy = shared.launch.get();
    let mut allowed = serde_json::Map::new();
    if policy.enabled && caller.depth() == 0 {
        let profiles = &policy.profiles;
        for (name, profile) in [
            ("claude", &profiles.claude),
            ("codex", &profiles.codex),
            ("agy", &profiles.agy),
        ] {
            if profile.enabled {
                allowed.insert(
                    name.into(),
                    json!({
                        "models": profile.models,
                        "defaultModel": profile.default_model,
                        "efforts": profile.efforts,
                        "defaultEffort": profile.default_effort,
                    }),
                );
            }
        }
        if profiles.shell.enabled {
            allowed.insert("shell".into(), json!({}));
        }
    }
    json!({
        "agents": shared.mail.workspace_agents(&caller.workspace),
        "self": caller.address,
        "launch": {
            "enabled": policy.enabled && caller.depth() == 0,
            "maxConcurrent": policy.max_concurrent,
            "profiles": allowed,
        },
        "caller": launch_fields(Some(&caller.session)),
    })
}

/// A folder of the protocol as an agent reads it
/// ([`vvorkflow_engine::paths::external`]): on Windows, without the `\\?\`
/// that the engine keeps, also for a folder that is gone.
fn shown(folder: &str) -> String {
    vvorkflow_engine::paths::shown(folder).to_string()
}

/// The open worktree of the absolute path `path` of an agent, and the path
/// in it, as [`place`] gives them. The path resolves once: a link, `..` and
/// the case of a name lead to the file that the path names. A path that does
/// not exist gets that answer only when the part that exists is in a
/// worktree, so that no answer tells whether a path outside the workspace
/// exists.
fn locate(worktrees: &[RealPath], path: &str) -> Result<(RealPath, String), String> {
    let outside = || {
        format!(
            "{} is not in an open worktree of this workspace.",
            shown(path)
        )
    };
    let real = RealPath::resolve(path).map_err(|_| {
        let inside = Path::new(path)
            .parent()
            .and_then(RealPath::resolve_nearest)
            .is_some_and(|part| place(worktrees, &part).is_some());
        if inside {
            format!("{} does not exist.", shown(path))
        } else {
            outside()
        }
    })?;
    place(worktrees, &real).ok_or_else(outside)
}

/// The open worktree of the caller that has `path`, the deepest one, and
/// the path in it with `/` between the names.
fn place(worktrees: &[RealPath], path: &RealPath) -> Option<(RealPath, String)> {
    let worktree = worktrees
        .iter()
        .filter(|worktree| path.starts_with(worktree))
        .max_by_key(|worktree| worktree.depth())?;
    let parts: Option<Vec<&str>> = path
        .relative_to(worktree)?
        .components()
        .map(|part| part.as_os_str().to_str())
        .collect();
    Some((worktree.clone(), parts?.join("/")))
}

/// Refuses a part of a path that the engine keeps for itself or for git, by
/// the one rule of these names ([`vvorkflow_engine::names`]).
fn private_part(relative: &str) -> Option<&'static str> {
    use vvorkflow_engine::names;
    relative.split('/').find_map(|name| {
        if names::is_git(name.as_ref()) {
            Some("Git data")
        } else if names::is_private(name.as_ref()) {
            Some("the private folder of vvorkflow")
        } else {
            None
        }
    })
}

async fn open(
    shared: &Shared,
    caller: &IdeCaller,
    path: &str,
    line: Option<u32>,
    column: Option<u32>,
    diff: bool,
) -> Result<Value, String> {
    let answer = |worktree: Option<&RealPath>, relative: Option<&str>, reason: Option<String>| {
        json!({
            "opened": reason.is_none(),
            "worktree": worktree.map(|worktree| worktree.for_external().display().to_string()),
            "path": relative,
            "diff": diff,
            "line": line,
            "column": column,
            "reason": reason,
        })
    };
    if line == Some(0) || column == Some(0) {
        return Ok(answer(
            None,
            None,
            Some("Lines and columns count from 1.".into()),
        ));
    }
    if column.is_some() && line.is_none() {
        return Ok(answer(None, None, Some("A column needs a line.".into())));
    }
    if !Path::new(path).is_absolute() {
        return Ok(answer(
            None,
            None,
            Some(format!("{path} is not an absolute path.")),
        ));
    }
    let engine = Arc::clone(&shared.engine);
    let workspace = caller.workspace.clone();
    let given = path.to_owned();
    let checked = tokio::task::spawn_blocking(move || {
        let worktrees = engine
            .workspace_worktrees(&workspace)
            .map_err(|e| (None, e.message))?;
        let (worktree, relative) = locate(&worktrees, &given).map_err(|reason| (None, reason))?;
        let refuse = |reason: String| Err((Some((worktree.clone(), relative.clone())), reason));
        if relative.is_empty() {
            return refuse("A worktree is a folder, not a file.".into());
        }
        if let Some(part) = private_part(&relative) {
            return refuse(format!("The path reaches {part}."));
        }
        // The read goes through the handle of the worktree: it refuses a
        // link out of the worktree, a folder, and a file that is not UTF-8.
        let read = ReadFile {
            worktree: worktree.as_str().to_owned(),
            path: relative.clone(),
        };
        if let Err(error) = engine.read_file(read) {
            return refuse(error.message);
        }
        if diff {
            let status = ReadStatus {
                worktree: worktree.as_str().to_owned(),
            };
            if engine.read_status(status).is_err() {
                return refuse("A diff needs a worktree in Git.".into());
            }
        }
        Ok((worktree, relative))
    })
    .await
    .map_err(|error| format!("The check stopped: {error}"))?;
    let (worktree, relative) = match checked {
        Ok(found) => found,
        Err((found, reason)) => {
            let (worktree, relative) = found.unzip();
            return Ok(answer(worktree.as_ref(), relative.as_deref(), Some(reason)));
        }
    };
    if !shared.ide.watched(&caller.workspace) {
        let reason = "No workbench shows this workspace.".to_owned();
        return Ok(answer(Some(&worktree), Some(&relative), Some(reason)));
    }
    shared.ide.send(super::IdeEvent::open(IdeOpen {
        workspace: caller.workspace.clone(),
        worktree: worktree.as_str().to_owned(),
        path: relative.clone(),
        kind: if diff {
            IdeOpenKind::Diff
        } else {
            IdeOpenKind::File
        },
        line,
        column,
        agent: Some(caller.agent),
    }));
    Ok(answer(Some(&worktree), Some(&relative), None))
}

/// The name of the program and of the launch profile of `agent`.
pub(crate) fn agent_name(agent: MailAgent) -> &'static str {
    match agent {
        MailAgent::Claude => "claude",
        MailAgent::Codex => "codex",
        MailAgent::Agy => "agy",
    }
}

/// The agent of a launch profile.
fn agent_of(profile: &str) -> Option<MailAgent> {
    match profile {
        "claude" => Some(MailAgent::Claude),
        "codex" => Some(MailAgent::Codex),
        "agy" => Some(MailAgent::Agy),
        _ => None,
    }
}

/// The program and the arguments of `agent` that the owner set for the local
/// engine in the settings of the app, or the program that the engine finds.
pub(crate) fn owner_command(settings: Option<&Path>, agent: &str) -> (String, spawn::Args) {
    #[derive(Deserialize)]
    struct Command {
        #[serde(default)]
        program: String,
        #[serde(default)]
        args: spawn::Args,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Settings {
        #[serde(default)]
        agent_commands: std::collections::BTreeMap<String, Command>,
    }
    let set = settings
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|data| serde_json::from_slice::<Settings>(&data).ok())
        .and_then(|mut settings| settings.agent_commands.remove(&format!("local:{agent}")));
    let found = || {
        vvorkflow_engine::agent_programs()
            .into_iter()
            .find(|program| program.command == agent)
            .and_then(|program| program.path)
            .unwrap_or_else(|| agent.to_owned())
    };
    match set {
        Some(command) if !command.program.trim().is_empty() => {
            (program_file(command.program.trim()), command.args)
        }
        Some(command) => (found(), command.args),
        None => (found(), spawn::Args::default()),
    }
}

/// The program of the settings as a file that the standard library starts.
/// On Windows, a name such as `codex`, or a path without an extension, gets
/// its `.exe`, `.cmd` or `.bat` file, as a shell finds it, because the
/// standard library adds only `.exe` and would not start the `.cmd` file of
/// npm.
fn program_file(program: &str) -> String {
    #[cfg(windows)]
    if let Some(file) = vvorkflow_engine::program_file(program)
        .and_then(|file| file.into_os_string().into_string().ok())
    {
        return file;
    }
    program.to_owned()
}

/// The shell profile `name`, or the default one.
fn shell_profile(
    profiles: Vec<TerminalProfile>,
    name: Option<&str>,
) -> Result<TerminalProfile, String> {
    match name {
        Some(name) => profiles
            .into_iter()
            .find(|profile| profile.name == name)
            .ok_or_else(|| format!("The engine has no shell profile named {name:?}.")),
        None => {
            let first = profiles.first().cloned();
            profiles
                .into_iter()
                .find(|profile| profile.default)
                .or(first)
                .ok_or_else(|| "The engine has no shell.".to_owned())
        }
    }
}

async fn launch(
    shared: &Shared,
    caller: &IdeCaller,
    request: LaunchRequest,
    worktree: Option<String>,
    shell: Option<String>,
) -> Result<Value, String> {
    let policy = shared.launch.get();
    let (model, effort) = admit(
        &policy,
        &request,
        Some(Caller {
            session: caller.session.id.as_str(),
            depth: caller.depth(),
        }),
    )
    .map_err(|error| error.message)?;
    let engine = Arc::clone(&shared.engine);
    let workspace = caller.workspace.clone();
    let own = caller.session.folder.clone();
    // The worktree that the agent names, and the folder of its terminal,
    // resolve once and compare with the worktrees of the engine.
    let folder = tokio::task::spawn_blocking(move || {
        let worktrees = engine
            .workspace_worktrees(&workspace)
            .map_err(|error| error.message)?;
        match worktree {
            Some(worktree) => RealPath::resolve(&worktree)
                .ok()
                .filter(|real| worktrees.contains(real))
                .ok_or_else(|| {
                    format!(
                        "{} is not an open worktree of this workspace.",
                        shown(&worktree)
                    )
                }),
            None => RealPath::resolve(&own)
                .ok()
                .and_then(|own| place(&worktrees, &own))
                .map(|(worktree, _)| worktree)
                .or_else(|| worktrees.into_iter().next())
                .ok_or_else(|| "The workspace has no open worktree.".to_owned()),
        }
    })
    .await
    .map_err(|error| error.to_string())??;
    let shells = shared.engine.list_profiles(ListProfiles {});
    let shell_profile = shell_profile(shells, shell.as_deref())?;
    let mut env: Vec<(String, Option<String>)> = STRIPPED
        .iter()
        .map(|name| ((*name).to_owned(), None))
        .collect();
    let terminal = match agent_of(&request.profile) {
        None => shell_profile,
        Some(agent) => {
            let (program, owner) = owner_command(shared.settings.as_deref(), &request.profile);
            let prompt = request.prompt.as_ref().ok_or("Missing --prompt.")?;
            let target = spawn::program(
                agent,
                program,
                owner,
                model.as_deref(),
                effort.as_deref(),
                prompt.clone(),
            )?;
            let helper = shared
                .engine
                .sessions()
                .workspace_cli()
                .map_err(|error| error.to_string())?;
            let (terminal, variables) = spawn::launch_profile(&shell_profile, &helper, target)?;
            env.extend(
                variables
                    .into_iter()
                    .map(|(name, value)| (name, Some(value))),
            );
            // Codex checks this before its list of terminals.
            if agent == MailAgent::Codex {
                env.push(("KITTY_WINDOW_ID".into(), Some("0".into())));
            }
            terminal
        }
    };
    // The earlier engines start no new session, so their count only falls
    // between this read and the check under the lock of the starts.
    let earlier = earlier_sessions(shared)
        .await
        .iter()
        .filter(|info| info.launched.is_some())
        .count();
    let origin = LaunchOrigin {
        id: uuid::Uuid::new_v4().to_string(),
        parent: caller.session.id.as_str().to_owned(),
        parent_agent: Some(caller.address.to_string()),
        parent_program: Some(caller.agent),
        profile: request.profile.clone(),
        model: model.clone(),
        effort: effort.clone(),
        prompt_bytes: request.prompt.as_ref().map(String::len),
        launched_ms: crate::mailbox::now_ms(),
    };
    let sessions = Arc::clone(shared.engine.sessions());
    let workspace = Some(caller.workspace.clone());
    let info = tokio::task::spawn_blocking(move || {
        sessions.create_launched(
            folder.as_path(),
            SIZE.0,
            SIZE.1,
            &terminal,
            workspace,
            Some(Launch {
                origin,
                max_concurrent: usize::from(policy.max_concurrent),
                earlier,
                now: std::time::Instant::now(),
                env,
            }),
        )
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.message)?;
    shared.mail.launched(
        caller.address,
        MailLaunch {
            profile: request.profile.clone(),
            session: info.id.clone(),
            folder: info.folder.for_external().display().to_string(),
            model: model.clone(),
            effort: effort.clone(),
            prompt: request.prompt,
            child: None,
        },
    );
    Ok(json!({
        "launched": true,
        "folder": info.folder.for_external().display().to_string(),
        "session": info.id,
        "profile": request.profile,
        "model": model,
        "effort": effort,
        "depth": LaunchOrigin::DEPTH,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_finds_its_deepest_open_worktree_and_never_leaves_it() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("code");
        std::fs::create_dir_all(root.join("app/src")).unwrap();
        std::fs::create_dir_all(base.path().join("other")).unwrap();
        for file in ["app/src/main.rs", "README.md"] {
            std::fs::write(root.join(file), "").unwrap();
        }
        std::fs::write(base.path().join("other/x.rs"), "").unwrap();
        let real = |path: &Path| RealPath::resolve(path).unwrap();
        let worktrees = vec![real(&root), real(&root.join("app"))];
        assert_eq!(
            place(&worktrees, &real(&root.join("app/src/main.rs"))),
            Some((worktrees[1].clone(), "src/main.rs".into()))
        );
        assert_eq!(
            place(&worktrees, &real(&root.join("app/../README.md"))),
            Some((worktrees[0].clone(), "README.md".into()))
        );
        assert_eq!(
            place(&worktrees, &real(&base.path().join("other/x.rs"))),
            None
        );
        // An agent reads each folder in the form of its shell.
        let folder = worktrees[0].as_str();
        assert_eq!(
            shown(folder),
            worktrees[0].for_external().display().to_string()
        );
        #[cfg(windows)]
        {
            // The engine keeps a worktree as `\\?\C:\...`; a shell names
            // it `C:\...`: both name one folder.
            assert!(folder.starts_with(r"\\?\"));
            assert!(!shown(folder).starts_with(r"\\?\"));
            let plain = worktrees[1].for_external().join("src").join("main.rs");
            assert_eq!(
                place(&worktrees, &real(&plain)),
                Some((worktrees[1].clone(), "src/main.rs".into()))
            );
        }
        assert_eq!(shown("/gone/folder"), "/gone/folder");
        // A missing path tells that it is missing only in a worktree.
        let text = |path: &Path| path.to_str().unwrap().to_owned();
        let missing = text(&root.join("app/src/gone.rs"));
        assert_eq!(
            locate(&worktrees, &missing),
            Err(format!("{missing} does not exist."))
        );
        for path in [
            base.path().join("other/gone.rs"),
            base.path().join("gone/deeper/gone.rs"),
            base.path().join("other/x.rs"),
        ] {
            let path = text(&path);
            assert_eq!(
                locate(&worktrees, &path),
                Err(format!(
                    "{path} is not in an open worktree of this workspace."
                ))
            );
        }
        assert_eq!(
            locate(&worktrees, &text(&root.join("app/src/main.rs"))),
            Ok((worktrees[1].clone(), "src/main.rs".into()))
        );
        // The one rule of the engine: any letter case, and a dot or a space
        // at the end, which Windows drops.
        for path in ["a/.GIT/config", "a/.git./config", "a/.git /config"] {
            assert_eq!(private_part(path), Some("Git data"), "{path}");
        }
        for path in [".vvorkflow/state.json", ".VVorkflow./state.json"] {
            assert_eq!(
                private_part(path),
                Some("the private folder of vvorkflow"),
                "{path}"
            );
        }
        assert_eq!(private_part("src/git.rs"), None);
        assert_eq!(private_part("src/.gitignore"), None);
    }

    #[test]
    fn the_owner_command_comes_from_the_settings_of_the_local_engine() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("settings.json");
        std::fs::write(
            &file,
            r#"{"agentCommands":{"local:claude":{"program":"/opt/claude","args":["--a"]},
                "remote:codex":{"program":"/r/codex","args":"--b"},
                "local:codex":{"program":" ","args":"--c"}}}"#,
        )
        .unwrap();
        assert_eq!(
            owner_command(Some(&file), "claude"),
            ("/opt/claude".into(), spawn::Args::Words(vec!["--a".into()]))
        );
        let (program, args) = owner_command(Some(&file), "codex");
        assert!(program.contains("codex"));
        assert_eq!(args, spawn::Args::Line("--c".into()));
        assert_eq!(owner_command(None, "agy").1, spawn::Args::default());
    }

    /// A path without an extension starts its `.cmd` file on Windows, as in
    /// a shell; a path with an extension stays as it is.
    #[cfg(windows)]
    #[test]
    fn a_program_without_an_extension_gets_its_batch_file_on_windows() {
        let root = tempfile::tempdir().unwrap();
        let tool = root.path().join("tool.cmd");
        std::fs::write(&tool, "@exit /b 0\r\n").unwrap();
        let file = root.path().join("settings.json");
        let settings = |program: &Path| {
            let program = program.to_str().unwrap();
            let json = serde_json::json!({"agentCommands": {"local:codex": {"program": program}}});
            std::fs::write(&file, json.to_string()).unwrap();
            owner_command(Some(&file), "codex").0
        };
        assert_eq!(settings(&root.path().join("tool")), tool.to_str().unwrap());
        assert_eq!(settings(&tool), tool.to_str().unwrap());
        let other = root.path().join("tool.exe");
        assert_eq!(settings(&other), other.to_str().unwrap());
        let missing = root.path().join("missing");
        assert_eq!(settings(&missing), missing.to_str().unwrap());
    }

    #[test]
    fn a_shell_profile_is_the_named_one_or_the_default() {
        let profile = |name: &str, default| TerminalProfile {
            name: name.into(),
            program: name.into(),
            arguments: Vec::new(),
            default,
        };
        let list = || vec![profile("bash", false), profile("zsh", true)];
        assert_eq!(shell_profile(list(), None).unwrap().name, "zsh");
        assert_eq!(shell_profile(list(), Some("bash")).unwrap().name, "bash");
        assert!(shell_profile(list(), Some("fish")).is_err());
        assert!(shell_profile(Vec::new(), None).is_err());
    }
}
