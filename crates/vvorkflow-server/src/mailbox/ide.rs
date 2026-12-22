//! The part of the mailbox that `vv ide` uses (`crate::ide::commands`): the
//! agent that calls, the agents of its workspace, and the record of each
//! terminal that an agent launches in its ledger.
use super::*;
use vvorkflow_engine::session::{LaunchOrigin, Session};
use vvorkflow_protocol::MailLaunch;

/// A caller that is not one terminal of the registration.
pub(crate) const NOT_VERIFIED: &str = "Run vv ide in the one workspace terminal of this agent. Its own processes must name the terminal.";

/// The agent that runs a `vv ide` command: its public ID, its workspace,
/// and the one terminal that its registration verified, which the processes
/// of the caller also name.
pub(crate) struct IdeCaller {
    pub(crate) agent: Agent,
    pub(crate) address: Uuid,
    pub(crate) workspace: String,
    pub(crate) session: Arc<Session>,
}

impl IdeCaller {
    /// 0 for a terminal of the user, 1 for a launched one.
    pub(crate) fn depth(&self) -> u8 {
        self.session.launched().map_or(0, |_| LaunchOrigin::DEPTH)
    }
}

/// The launch fields of a terminal for the JSON of `vv ide`.
pub(crate) fn launch_fields(session: Option<&Session>) -> Value {
    match session.and_then(|session| session.launched()) {
        Some(launch) => json!({
            "launchedBy": launch.parent_agent,
            "profile": launch.profile,
            "model": launch.model,
            "effort": launch.effort,
            "depth": LaunchOrigin::DEPTH,
        }),
        None => json!({
            "launchedBy": null, "profile": null, "model": null, "effort": null, "depth": 0,
        }),
    }
}

impl Mail {
    /// The caller of a `vv ide` command, from its credentials and the
    /// terminal that its processes name.
    pub(crate) fn ide_caller(
        &self,
        agent: Agent,
        key: Uuid,
        native: Uuid,
        terminal: Option<&str>,
    ) -> Result<IdeCaller, &'static str> {
        let members = self.members();
        let member = members
            .values()
            .find(|m| m.agent == agent && m.binding == (key, native))
            .ok_or("No registered run for this conversation.")?;
        let session = member
            .origin
            .as_ref()
            .and_then(|origin| origin.verified_session())
            .filter(|session| terminal == Some(session.id()))
            .ok_or(NOT_VERIFIED)?;
        Ok(IdeCaller {
            agent,
            address: member.address,
            workspace: member.workspace.clone(),
            session: Arc::clone(session),
        })
    }

    /// The agents of the workspace `key` on this engine, each with its
    /// terminal and how that terminal started.
    pub(crate) fn workspace_agents(&self, key: &str) -> Vec<Value> {
        let members = self.members();
        let mut agents: Vec<Value> = members
            .values()
            .filter(|member| member.workspace == key)
            .map(|member| {
                let session = member
                    .origin
                    .as_ref()
                    .and_then(|origin| origin.verified_session());
                let mut value = json!({
                    "id": member.address,
                    "agent": member.agent,
                    "terminal": session.map(|session| session.id()),
                });
                let fields = launch_fields(session.map(Arc::as_ref));
                if let (Some(value), Value::Object(fields)) = (value.as_object_mut(), fields) {
                    value.extend(fields);
                }
                value
            })
            .collect();
        agents.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        agents
    }

    /// Keeps a launch in the ledger of the agent `parent`.
    pub(crate) fn launched(&self, parent: Uuid, launch: MailLaunch) {
        let members = self.members();
        let Some(member) = members.values().find(|member| member.address == parent) else {
            return;
        };
        let entry = history::LaunchEntry {
            id: Uuid::new_v4(),
            time_ms: self.history.now(),
            from: history::Party::local(member),
            launch,
        };
        // The write of the history notifies the workbench.
        self.history.launched(&member.owner(), entry);
    }
}
