//! The requests of the agent programs: the launch policy, the commands of the
//! owner, the catalog of each program, and the usage of its account. A read
//! of the policy or of the catalog arms its event.

use std::sync::Arc;

use vvorkflow_protocol::{
    AgentCommands, AgentLaunchPolicy, Done, ReadAgentCatalog, ReadAgentUsage, Response,
};

use super::answer;
use super::dispatch::{Handled, Reader};
use super::stopped;

/// A request of the agent programs.
#[allow(
    clippy::large_enum_variant,
    reason = "a request moves once, from the reader to its handler"
)]
pub(super) enum AgentWork {
    ReadLaunchPolicy,
    SetLaunchPolicy(AgentLaunchPolicy),
    SetCommands(AgentCommands),
    ReadCatalog(ReadAgentCatalog),
    ReadUsage(ReadAgentUsage),
}

impl AgentWork {
    /// Whether the request takes a place of the open requests: the policy is
    /// in memory, and the other requests write files or run programs.
    pub(super) fn takes_place(&self) -> bool {
        match self {
            AgentWork::ReadLaunchPolicy => false,
            AgentWork::SetLaunchPolicy(_)
            | AgentWork::SetCommands(_)
            | AgentWork::ReadCatalog(_)
            | AgentWork::ReadUsage(_) => true,
        }
    }
}

pub(super) async fn handle(reader: &mut Reader<'_>, id: u64, work: AgentWork) -> Handled {
    let shared = reader.shared;
    match work {
        AgentWork::ReadLaunchPolicy => {
            reader.launch.arm();
            reader
                .answer(id, Ok(Response::LaunchPolicy(shared.launch.get())))
                .await
        }
        // A write of a private file, or a refresh that runs the agent
        // programs, waits on a blocking thread.
        AgentWork::SetLaunchPolicy(policy) => {
            let (launch, commands) = (Arc::clone(&shared.launch), Arc::clone(&shared.commands));
            reader.spawn(id, async move {
                tokio::task::spawn_blocking(move || {
                    // The arguments that the owner set for each agent program.
                    let owner = |agent: &str| {
                        let (_, args) =
                            crate::ide::commands::owner_command(commands.get(agent), agent);
                        crate::ide::spawn::owner_choices(&args)
                    };
                    launch.set(policy, &owner).map(Response::LaunchPolicySaved)
                })
                .await
                .unwrap_or_else(|error| Err(stopped(error)))
            })
        }
        AgentWork::SetCommands(set) => {
            let commands = Arc::clone(&shared.commands);
            reader.spawn(id, async move {
                tokio::task::spawn_blocking(move || {
                    commands.set(set).map(|()| Response::Done(Done {}))
                })
                .await
                .unwrap_or_else(|error| Err(stopped(error)))
            })
        }
        AgentWork::ReadCatalog(read) => {
            reader.catalog.arm();
            let catalog = Arc::clone(&shared.catalog);
            reader.spawn(id, async move {
                tokio::task::spawn_blocking(move || {
                    Ok(Response::AgentCatalogs(if read.refresh == Some(true) {
                        catalog.refresh()
                    } else {
                        // A read reads a program again after its update.
                        catalog.read_current()
                    }))
                })
                .await
                .unwrap_or_else(|error| Err(stopped(error)))
            })
        }
        AgentWork::ReadUsage(query) => {
            let complete = reader.usage.begin(query.agent);
            // Each provider allows one in-flight read. Keep the worker pool
            // and this connection free for terminal I/O.
            let usage = Arc::clone(&shared.usage);
            let send = reader.send.clone();
            reader.requests.spawn(async move {
                let (version, value) = usage.read(query.agent, query.refresh).await;
                answer(&send, id, Ok(Response::AgentUsage(value))).await;
                // Queue this reply before an event for a newer version.
                complete(version);
            });
            Handled::Spawned
        }
    }
}
