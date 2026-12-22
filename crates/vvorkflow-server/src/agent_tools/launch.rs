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
    AgentLaunchPolicy, AgentLaunchProfile, EngineError, ErrorCode, LaunchProfiles,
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
fn is_model(id: &str) -> bool {
    let mut bytes = id.bytes();
    (1..=128).contains(&id.len())
        && bytes.next().is_some_and(|b| b.is_ascii_alphanumeric())
        && bytes.all(|b| b.is_ascii_alphanumeric() || b"._:/@+[]-".contains(&b))
}

/// An effort: 1 to 32 bytes of `[a-z0-9_-]` that begin with a letter, and
/// none of the words that a program could read as a boolean or a number.
fn is_effort(effort: &str) -> bool {
    let mut bytes = effort.bytes();
    (1..=32).contains(&effort.len())
        && bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
        && !matches!(effort, "true" | "false" | "inf" | "nan")
}

fn check_profile(name: &str, profile: &AgentLaunchProfile) -> Result<(), EngineError> {
    if profile.models.len() > MAX_MODELS {
        return Err(invalid(format!(
            "The profile {name} has more than {MAX_MODELS} models."
        )));
    }
    if let Some(model) = profile.models.iter().find(|model| !is_model(model)) {
        return Err(invalid(format!(
            "The profile {name} has the model ID {model:?}, which is not 1 to 128 letters, digits and ._:/@+[]- that begin with a letter or a digit."
        )));
    }
    if let Some(effort) = profile.efforts.iter().find(|effort| !is_effort(effort)) {
        return Err(invalid(format!(
            "The profile {name} has the effort {effort:?}, which is not 1 to 32 lowercase letters, digits, _ and - that begin with a letter."
        )));
    }
    if let Some(model) = &profile.default_model
        && !profile.models.contains(model)
    {
        return Err(invalid(format!(
            "The default model {model:?} of the profile {name} is not in its models."
        )));
    }
    if let Some(effort) = &profile.default_effort
        && !profile.efforts.contains(effort)
    {
        return Err(invalid(format!(
            "The default effort {effort:?} of the profile {name} is not in its efforts."
        )));
    }
    Ok(())
}

/// Checks a policy before the engine keeps it.
pub(crate) fn check(policy: &AgentLaunchPolicy) -> Result<(), EngineError> {
    if !(1..=MAX_CONCURRENT).contains(&policy.max_concurrent) {
        return Err(invalid(format!(
            "maxConcurrent is 1 to {MAX_CONCURRENT}, not {}.",
            policy.max_concurrent
        )));
    }
    let LaunchProfiles {
        claude, codex, agy, ..
    } = &policy.profiles;
    for (name, profile) in [("claude", claude), ("codex", codex), ("agy", agy)] {
        check_profile(name, profile)?;
    }
    Ok(())
}

/// One launch that an agent asks for.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "the launch request of `vv ide` checks it")
)]
pub(crate) struct LaunchRequest {
    /// `claude`, `codex`, `agy` or `shell`.
    pub profile: String,
    pub model: Option<String>,
    pub effort: Option<String>,
}

/// The terminal of the agent that asks: one terminal that the processes of
/// the caller proved, and its depth, which is 1 for a launched session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "the launch request of `vv ide` checks it")
)]
pub(crate) struct Caller<'a> {
    pub session: &'a str,
    pub depth: u8,
}

#[cfg_attr(
    not(test),
    expect(dead_code, reason = "the launch request of `vv ide` checks it")
)]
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
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "the launch request of `vv ide` checks it")
)]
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
                Ok(policy) => policy.filter(|policy| check(policy).is_ok()),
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

    /// Checks `policy`, writes it to the file, and keeps it. A policy that
    /// fails a check or the write changes nothing.
    pub(crate) fn set(&self, policy: AgentLaunchPolicy) -> Result<AgentLaunchPolicy, EngineError> {
        check(&policy)?;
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
        Ok(policy)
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
        store.set(approved()).unwrap();
        assert!(updates.has_changed().unwrap());
        assert_eq!(LaunchPolicy::load(Some(file.clone())).get(), approved());
        let bad = AgentLaunchPolicy {
            max_concurrent: 9,
            ..approved()
        };
        assert!(store.set(bad).is_err());
        assert_eq!(store.get(), approved());
        assert_eq!(LaunchPolicy::load(Some(file)).get(), approved());
        // An engine without a settings folder keeps the default policy.
        assert!(LaunchPolicy::load(None).set(approved()).is_err());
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
