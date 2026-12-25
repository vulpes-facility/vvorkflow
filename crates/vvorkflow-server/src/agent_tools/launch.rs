//! What the owner lets agents launch through `vv ide`
//! (`docs/architecture/limits.md`, "Agent launches"): the policy in the
//! private file `agent-launch.json` beside `listener.json`, its checks, and
//! the checks of one launch against it. The engine counts the launched
//! sessions and keeps the gap between two launches
//! (`vvorkflow_engine::session::Sessions::create_launched`).
use super::private_file;
use std::path::PathBuf;
use std::sync::Mutex;
use tokio::sync::watch;
use vvorkflow_protocol::{
    AgentLaunchPolicy, AgentLaunchProfile, EngineError, ErrorCode, LaunchPolicyField,
    LaunchPolicyProblem, LaunchPolicySaved, LaunchProfileName, LaunchProfiles,
};

/// The name of the policy file beside `listener.json`.
pub(crate) const FILE: &str = "agent-launch.json";
/// The most launched sessions that a policy allows at once.
pub(crate) const MAX_CONCURRENT: u8 = vvorkflow_engine::session::MAX_LAUNCHED as u8;
/// The most models in one profile.
const MAX_MODELS: usize = 32;

fn invalid(message: impl Into<String>) -> EngineError {
    EngineError {
        code: ErrorCode::InvalidArgument,
        message: message.into(),
    }
}

/// A model ID: 1 to 128 bytes of `[A-Za-z0-9._:/@+\[\]-]`, which begins with
/// a letter or a digit, so it never reads as an option of a program.
pub(crate) fn is_model(id: &str) -> bool {
    let mut bytes = id.bytes();
    (1..=128).contains(&id.len())
        && bytes.next().is_some_and(|b| b.is_ascii_alphanumeric())
        && bytes.all(|b| b.is_ascii_alphanumeric() || b"._:/@+[]-".contains(&b))
}

/// An effort: 1 to 32 bytes of `[a-z0-9_-]` that begin with a letter, and
/// none of the words that a program could read as a boolean or a number.
pub(crate) fn is_effort(effort: &str) -> bool {
    let mut bytes = effort.bytes();
    (1..=32).contains(&effort.len())
        && bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
        && !matches!(effort, "true" | "false" | "inf" | "nan")
}

fn problem(
    profile: Option<LaunchProfileName>,
    field: LaunchPolicyField,
    message: String,
) -> LaunchPolicyProblem {
    LaunchPolicyProblem {
        profile,
        field,
        message,
    }
}

/// The agent profiles, with their names.
fn agent_profiles(
    profiles: &LaunchProfiles,
) -> [(&'static str, LaunchProfileName, &AgentLaunchProfile); 3] {
    [
        ("claude", LaunchProfileName::Claude, &profiles.claude),
        ("codex", LaunchProfileName::Codex, &profiles.codex),
        ("agy", LaunchProfileName::Agy, &profiles.agy),
    ]
}

fn profile_problems(
    name: &str,
    id: LaunchProfileName,
    profile: &AgentLaunchProfile,
    problems: &mut Vec<LaunchPolicyProblem>,
) {
    let mut add = |field, message| problems.push(problem(Some(id), field, message));
    if profile.models.len() > MAX_MODELS {
        add(
            LaunchPolicyField::Models,
            format!("The profile {name} has more than {MAX_MODELS} models."),
        );
    }
    if let Some(model) = profile.models.iter().find(|model| !is_model(model)) {
        add(
            LaunchPolicyField::Models,
            format!(
                "The profile {name} has the model ID {model:?}, which is not 1 to 128 letters, digits and ._:/@+[]- that begin with a letter or a digit."
            ),
        );
    }
    if let Some(effort) = profile.efforts.iter().find(|effort| !is_effort(effort)) {
        add(
            LaunchPolicyField::Efforts,
            format!(
                "The profile {name} has the effort {effort:?}, which is not 1 to 32 lowercase letters, digits, _ and - that begin with a letter."
            ),
        );
    }
    if let Some(model) = &profile.default_model
        && !profile.models.contains(model)
    {
        add(
            LaunchPolicyField::DefaultModel,
            format!("The default model {model:?} of the profile {name} is not in its models."),
        );
    }
    if let Some(effort) = &profile.default_effort
        && !profile.efforts.contains(effort)
    {
        add(
            LaunchPolicyField::DefaultEffort,
            format!("The default effort {effort:?} of the profile {name} is not in its efforts."),
        );
    }
}

/// The problems of a policy, which the engine never keeps.
pub(crate) fn problems(policy: &AgentLaunchPolicy) -> Vec<LaunchPolicyProblem> {
    let mut problems = Vec::new();
    if !(1..=MAX_CONCURRENT).contains(&policy.max_concurrent) {
        problems.push(problem(
            None,
            LaunchPolicyField::MaxConcurrent,
            format!(
                "maxConcurrent is 1 to {MAX_CONCURRENT}, not {}.",
                policy.max_concurrent
            ),
        ));
    }
    for (name, id, profile) in agent_profiles(&policy.profiles) {
        profile_problems(name, id, profile, &mut problems);
    }
    problems
}

/// The flags of the arguments that the owner set for an agent program,
/// which pick the model and the effort (`ide::spawn::owner_choices`).
pub(crate) type OwnerFlags<'a> = &'a dyn Fn(&str) -> (Option<String>, Option<String>);

/// The models and the efforts of an approved profile that a launch would
/// set while the arguments of the owner set them too, which the launch
/// refuses (`docs/architecture/workbench.md`, "IDE actions of agents").
pub(crate) fn conflicts(policy: &AgentLaunchPolicy, owner: OwnerFlags) -> Vec<LaunchPolicyProblem> {
    let mut problems = Vec::new();
    if !policy.enabled {
        return problems;
    }
    for (name, id, profile) in agent_profiles(&policy.profiles) {
        if !profile.enabled {
            continue;
        }
        let (model, effort) = owner(name);
        for (what, flag, field, set) in [
            (
                "model",
                model,
                LaunchPolicyField::Models,
                !profile.models.is_empty(),
            ),
            (
                "effort",
                effort,
                LaunchPolicyField::Efforts,
                !profile.efforts.is_empty(),
            ),
        ] {
            if let (Some(flag), true) = (flag, set) {
                problems.push(problem(
                    Some(id),
                    field,
                    format!(
                        "The arguments of {name} in Settings > Agents set the {what} with {flag}, so a launch cannot set it. Remove the {what}s of this profile, or remove {flag} from those arguments."
                    ),
                ));
            }
        }
    }
    problems
}

pub(crate) const MAX_PROMPT_BYTES: usize = 4096;

/// The CLI checks this before it connects. The engine checks the request
/// again because a caller can also use the local endpoint directly.
pub(crate) fn check_prompt(profile: &str, prompt: Option<&str>) -> Result<(), &'static str> {
    match (profile, prompt) {
        ("shell", None) => Ok(()),
        ("shell", Some(_)) => Err("A shell launch does not take --prompt."),
        (_, None) => Err("An agent launch needs --prompt <text> or --prompt - to read stdin."),
        (_, Some(text)) if !(1..=MAX_PROMPT_BYTES).contains(&text.len()) => {
            Err("The first prompt must have 1 to 4096 UTF-8 bytes.")
        }
        (_, Some(text))
            if text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\t' | '\n')) =>
        {
            Err("Only a tab or a line feed is allowed as a control character in the first prompt.")
        }
        _ => Ok(()),
    }
}

/// One launch that an agent asks for.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct LaunchRequest {
    /// `claude`, `codex`, `agy` or `shell`.
    pub profile: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub prompt: Option<String>,
}

/// The terminal of the agent that asks: one terminal that the processes of
/// the caller proved, and its depth, which is 1 for a launched session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Caller<'a> {
    pub session: &'a str,
    pub depth: u8,
}

fn refused(message: impl Into<String>) -> EngineError {
    EngineError {
        code: ErrorCode::PermissionDenied,
        message: message.into(),
    }
}

/// Checks a launch against the policy: the policy is on, the profile is
/// approved, the model and the effort are in its lists, and the caller is one
/// verified terminal of the user (depth 0). Gives the model and the effort of
/// the launch, with the defaults of the profile for those that the request
/// left out. The engine checks the count and the gap after this.
pub(crate) fn admit(
    policy: &AgentLaunchPolicy,
    request: &LaunchRequest,
    caller: Option<Caller<'_>>,
) -> Result<(Option<String>, Option<String>), EngineError> {
    if !policy.enabled {
        return Err(refused("The owner has not turned agent launches on."));
    }
    let Some(caller) = caller else {
        return Err(refused(
            "Only an agent in one verified terminal of this engine can launch a terminal.",
        ));
    };
    if caller.depth > 0 {
        return Err(refused(format!(
            "The terminal {} was launched by an agent, so it launches no other terminal.",
            caller.session
        )));
    }
    check_prompt(&request.profile, request.prompt.as_deref()).map_err(invalid)?;
    let profiles = &policy.profiles;
    let profile = match request.profile.as_str() {
        "claude" => &profiles.claude,
        "codex" => &profiles.codex,
        "agy" => &profiles.agy,
        "shell" => {
            if !profiles.shell.enabled {
                return Err(refused("The owner has not approved the profile shell."));
            }
            if request.model.is_some() || request.effort.is_some() {
                return Err(invalid("A shell has no model and no effort."));
            }
            return Ok((None, None));
        }
        other => return Err(invalid(format!("No launch profile is named {other:?}."))),
    };
    if !profile.enabled {
        return Err(refused(format!(
            "The owner has not approved the profile {}.",
            request.profile
        )));
    }
    let pick = |asked: &Option<String>, list: &[String], default: &Option<String>, what| match asked
    {
        Some(value) if list.contains(value) => Ok(Some(value.clone())),
        Some(value) => Err(refused(format!(
            "The owner has not approved the {what} {value:?} for the profile {}.",
            request.profile
        ))),
        None => Ok(default.clone()),
    };
    Ok((
        pick(
            &request.model,
            &profile.models,
            &profile.default_model,
            "model",
        )?,
        pick(
            &request.effort,
            &profile.efforts,
            &profile.default_effort,
            "effort",
        )?,
    ))
}

/// The policy of the engine, in memory and in its file. Each change sends a
/// notice to the clients that read it (`agent.launchPolicyChanged`).
pub(crate) struct LaunchPolicy {
    file: Option<PathBuf>,
    current: Mutex<AgentLaunchPolicy>,
    changes: watch::Sender<()>,
}

impl LaunchPolicy {
    /// The policy of the file at `file`. No file, or a file that the engine
    /// cannot read or check, gives the default policy, which is off.
    pub(crate) fn load(file: Option<PathBuf>) -> Self {
        let current = file
            .as_deref()
            .and_then(|path| match private_file::read::<AgentLaunchPolicy>(path) {
                Ok(policy) => policy.filter(|policy| problems(policy).is_empty()),
                Err(error) => {
                    eprintln!("Could not read the agent launch policy: {error}");
                    None
                }
            })
            .unwrap_or_default();
        Self {
            file,
            current: Mutex::new(current),
            changes: watch::channel(()).0,
        }
    }

    pub(crate) fn get(&self) -> AgentLaunchPolicy {
        self.current
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Checks `policy`, also against the arguments of the owner, writes it
    /// to the file, and keeps it. A policy with a problem keeps the policy
    /// before, and answers it with the problems; a failed write changes
    /// nothing.
    pub(crate) fn set(
        &self,
        policy: AgentLaunchPolicy,
        owner: OwnerFlags,
    ) -> Result<LaunchPolicySaved, EngineError> {
        let mut problems = problems(&policy);
        problems.extend(conflicts(&policy, owner));
        if !problems.is_empty() {
            return Ok(LaunchPolicySaved {
                policy: self.get(),
                problems,
            });
        }
        let Some(file) = &self.file else {
            return Err(EngineError {
                code: ErrorCode::FailedPrecondition,
                message: "This engine has no settings folder for the launch policy.".into(),
            });
        };
        let mut current = self
            .current
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        private_file::write(file, &policy).map_err(|message| EngineError {
            code: ErrorCode::FailedPrecondition,
            message: format!("Could not write the launch policy: {message}"),
        })?;
        *current = policy.clone();
        drop(current);
        self.changes.send_replace(());
        Ok(LaunchPolicySaved {
            policy,
            problems: Vec::new(),
        })
    }

    pub(crate) fn updates(&self) -> watch::Receiver<()> {
        self.changes.subscribe()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::ShellLaunchProfile;

    fn approved() -> AgentLaunchPolicy {
        AgentLaunchPolicy {
            enabled: true,
            max_concurrent: 2,
            profiles: LaunchProfiles {
                claude: AgentLaunchProfile {
                    enabled: true,
                    models: vec!["opus".into(), "claude-sonnet-5-5[1m]".into()],
                    default_model: Some("opus".into()),
                    efforts: vec!["high".into(), "x_high-2".into()],
                    default_effort: Some("high".into()),
                },
                shell: ShellLaunchProfile { enabled: true },
                ..LaunchProfiles::default()
            },
        }
    }

    fn check(policy: &AgentLaunchPolicy) -> Result<(), Vec<LaunchPolicyProblem>> {
        let found = problems(policy);
        if found.is_empty() { Ok(()) } else { Err(found) }
    }

    #[test]
    fn each_problem_names_its_profile_and_its_field() {
        let mut policy = approved();
        policy.max_concurrent = 9;
        policy.profiles.codex.models = vec!["-m".into()];
        policy.profiles.claude.default_effort = Some("low".into());
        let fields: Vec<_> = problems(&policy)
            .into_iter()
            .map(|problem| (problem.profile, problem.field))
            .collect();
        assert_eq!(
            fields,
            [
                (None, LaunchPolicyField::MaxConcurrent),
                (
                    Some(LaunchProfileName::Claude),
                    LaunchPolicyField::DefaultEffort
                ),
                (Some(LaunchProfileName::Codex), LaunchPolicyField::Models),
            ]
        );
    }

    #[test]
    fn an_approved_profile_sets_no_model_or_effort_that_the_owner_sets() {
        let owner = |agent: &str| match agent {
            "claude" => (Some("--model".to_owned()), None),
            "codex" => (None, Some("-c model_reasoning_effort=".to_owned())),
            _ => (None, None),
        };
        let mut policy = approved();
        policy.profiles.codex = AgentLaunchProfile {
            enabled: true,
            efforts: vec!["high".into()],
            ..AgentLaunchProfile::default()
        };
        let found = conflicts(&policy, &owner);
        let fields: Vec<_> = found.iter().map(|p| (p.profile, p.field)).collect();
        assert_eq!(
            fields,
            [
                (Some(LaunchProfileName::Claude), LaunchPolicyField::Models),
                (Some(LaunchProfileName::Codex), LaunchPolicyField::Efforts),
            ]
        );
        assert!(found[0].message.contains("--model"), "{}", found[0].message);
        assert!(found[0].message.contains("Settings > Agents"));
        // A profile with no model, a profile that is not approved, and a
        // policy that is off launch nothing that conflicts.
        policy.profiles.claude.models.clear();
        policy.profiles.claude.default_model = None;
        policy.profiles.codex.enabled = false;
        assert!(conflicts(&policy, &owner).is_empty());
        policy = approved();
        policy.enabled = false;
        assert!(conflicts(&policy, &owner).is_empty());
    }

    #[test]
    fn a_policy_keeps_its_count_its_ids_and_its_defaults_in_their_limits() {
        assert!(check(&approved()).is_ok());
        assert!(check(&AgentLaunchPolicy::default()).is_ok());
        let with = |change: &dyn Fn(&mut AgentLaunchPolicy)| {
            let mut policy = approved();
            change(&mut policy);
            check(&policy)
        };
        assert!(with(&|p| p.max_concurrent = 0).is_err());
        assert!(with(&|p| p.max_concurrent = 5).is_err());
        assert!(with(&|p| p.max_concurrent = 4).is_ok());
        for model in [
            "",
            "-m",
            ".hidden",
            "has space",
            "semi;colon",
            &"m".repeat(129),
        ] {
            let result = with(&|p| p.profiles.codex.models = vec![model.to_owned()]);
            assert!(result.is_err(), "{model:?}");
        }
        for model in ["gpt-5.5", "a/b:c@d+e[1m]", &"m".repeat(128)] {
            let result = with(&|p| p.profiles.codex.models = vec![model.to_owned()]);
            assert!(result.is_ok(), "{model:?}");
        }
        assert!(with(&|p| p.profiles.agy.models = vec!["m".into(); 33]).is_err());
        assert!(with(&|p| p.profiles.agy.models = vec!["m".into(); 32]).is_ok());
        for effort in [
            "",
            "High",
            "1x",
            "true",
            "false",
            "inf",
            "nan",
            &"e".repeat(33),
        ] {
            let result = with(&|p| p.profiles.claude.efforts = vec![effort.to_owned()]);
            assert!(result.is_err(), "{effort:?}");
        }
        assert!(with(&|p| p.profiles.claude.default_model = Some("haiku".into())).is_err());
        assert!(with(&|p| p.profiles.claude.default_effort = Some("low".into())).is_err());
    }

    #[test]
    fn the_engine_checks_the_prompt_even_without_the_cli() {
        let policy = approved();
        let caller = Some(Caller {
            session: "s0",
            depth: 0,
        });
        let ask = |profile: &str, prompt: Option<&str>| LaunchRequest {
            profile: profile.into(),
            prompt: prompt.map(Into::into),
            ..Default::default()
        };
        for prompt in [
            None,
            Some(""),
            Some("\0"),
            Some("\u{85}"),
            Some(&"é".repeat(2049)),
        ] {
            let error = admit(&policy, &ask("claude", prompt), caller).unwrap_err();
            assert!(error.message.contains("prompt"));
        }
        assert!(admit(&policy, &ask("shell", Some("x")), caller).is_err());
        assert!(admit(&policy, &ask("claude", Some("one\ntwo\tthree")), caller).is_ok());
    }

    #[test]
    fn a_launch_needs_the_policy_an_approved_value_and_a_terminal_of_the_user() {
        let policy = approved();
        let caller = Some(Caller {
            session: "s0",
            depth: 0,
        });
        let ask = |profile: &str, model: Option<&str>, effort: Option<&str>| LaunchRequest {
            profile: profile.into(),
            model: model.map(Into::into),
            effort: effort.map(Into::into),
            prompt: (profile != "shell").then(|| "Read the guide".into()),
        };
        assert_eq!(
            admit(&policy, &ask("claude", None, None), caller).unwrap(),
            (Some("opus".into()), Some("high".into()))
        );
        assert_eq!(
            admit(
                &policy,
                &ask("claude", Some("claude-sonnet-5-5[1m]"), None),
                caller
            )
            .unwrap(),
            (Some("claude-sonnet-5-5[1m]".into()), Some("high".into()))
        );
        assert_eq!(
            admit(&policy, &ask("shell", None, None), caller).unwrap(),
            (None, None)
        );
        let refusals = [
            (
                AgentLaunchPolicy {
                    enabled: false,
                    ..approved()
                },
                ask("claude", None, None),
                caller,
            ),
            (approved(), ask("codex", None, None), caller),
            (approved(), ask("claude", Some("haiku"), None), caller),
            (approved(), ask("claude", None, Some("low")), caller),
            (approved(), ask("shell", Some("opus"), None), caller),
            (approved(), ask("vim", None, None), caller),
            (approved(), ask("claude", None, None), None),
            (
                approved(),
                ask("claude", None, None),
                Some(Caller {
                    session: "s1",
                    depth: 1,
                }),
            ),
        ];
        for (policy, request, caller) in refusals {
            assert!(
                admit(&policy, &request, caller).is_err(),
                "{request:?} {caller:?}"
            );
        }
    }

    #[test]
    fn the_policy_file_keeps_a_good_policy_and_a_bad_one_changes_nothing() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("config").join(FILE);
        let store = LaunchPolicy::load(Some(file.clone()));
        assert_eq!(store.get(), AgentLaunchPolicy::default());
        let mut updates = store.updates();
        updates.borrow_and_update();
        let none = |_: &str| (None, None);
        let saved = store.set(approved(), &none).unwrap();
        assert_eq!((saved.policy, saved.problems), (approved(), Vec::new()));
        assert!(updates.has_changed().unwrap());
        assert_eq!(LaunchPolicy::load(Some(file.clone())).get(), approved());
        let bad = AgentLaunchPolicy {
            max_concurrent: 9,
            ..approved()
        };
        // A refused policy answers the policy before, with its problems.
        let refused = store.set(bad, &none).unwrap();
        assert_eq!(refused.policy, approved());
        assert_eq!(refused.problems.len(), 1);
        assert_eq!(store.get(), approved());
        assert_eq!(LaunchPolicy::load(Some(file)).get(), approved());
        // An engine without a settings folder keeps the default policy.
        assert!(LaunchPolicy::load(None).set(approved(), &none).is_err());
    }

    // A policy in a folder that another user can change, or behind a link,
    // never loads at the start.
    #[cfg(unix)]
    #[test]
    fn a_policy_in_an_exposed_folder_does_not_load() {
        let value = serde_json::to_value(approved()).unwrap();
        for (_root, file) in private_file::tests::exposed_folders(FILE, &value) {
            assert_eq!(
                LaunchPolicy::load(Some(file)).get(),
                AgentLaunchPolicy::default()
            );
        }
    }
}
