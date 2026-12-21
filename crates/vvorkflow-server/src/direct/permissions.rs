use serde::{Deserialize, Serialize};
use vvorkflow_protocol::Request;

pub use vvorkflow_protocol::Permission;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, Default)]
pub struct Permissions(pub std::collections::BTreeSet<Permission>);

impl Permissions {
    pub(super) fn check_client(&self) -> Result<(), String> {
        if !self.0.contains(&Permission::Read)
            || self.0.contains(&Permission::Mail)
            || self.0.contains(&Permission::Admin)
        {
            return Err(
                "A workspace client needs Read files. It can also change files or run terminals."
                    .into(),
            );
        }
        Ok(())
    }

    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(crate) fn mail(&self) -> bool {
        self.0.contains(&Permission::Mail)
    }

    pub(crate) fn app(&self) -> bool {
        self.0.iter().any(|p| *p != Permission::Mail)
    }

    /// Every new protocol operation must declare its required permission.
    pub(crate) fn allows(&self, request: &Request) -> bool {
        use Request::*;
        let required = match request {
            Hello(_) => return self.app(),
            Shutdown(_) | ReadMail(_) | ReadMailHistory(_) | ClearMailHistory(_) => {
                Permission::Admin
            }
            CreateSession(_) | ListSessions(_) | ListProfiles(_) | ListAgents(_)
            | ReadAgentUsage(_) | AttachSession(_) | DetachSession(_) | HideSession(_)
            | WriteSession(_) | ResizeSession(_) | KillSession(_) => Permission::Terminal,
            CreateProject(_)
            | GitUpdate(_)
            | WriteFile(_)
            | CreateDirectory(_)
            | RenameEntry(_)
            | CopyEntry(_)
            | DeleteEntry(_)
            | ReplaceMatches(_)
            | WriteWorkspace(_)
            | SaveWorkspaceState(_) => Permission::Write,
            ListProjects(_)
            | OpenFolder(_)
            | ListDirectory(_)
            | ResolveEntry(_)
            | ReadStatus(_)
            | GitState(_)
            | GitPatch(_)
            | GitHistory(_)
            | GitCommitFiles(_)
            | GitSnapshot(_)
            | GitBlame(_)
            | ReadFile(_)
            | ShowFile(_)
            | ReadRange(_)
            | WatchWorktree(_)
            | UnwatchWorktree(_)
            | SearchText(_)
            | SearchFiles(_)
            | OpenWorkspace(_)
            | ListRecentWorkspaces(_) => Permission::Read,
        };
        self.0.contains(&required)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::{ClearMailHistory, MailAgent, ReadAgentUsage, ReadMailHistory};

    #[test]
    fn account_usage_requires_the_terminal_grant() {
        let request = Request::ReadAgentUsage(ReadAgentUsage {
            agent: MailAgent::Codex,
        });
        for permission in [
            Permission::Read,
            Permission::Write,
            Permission::Mail,
            Permission::Admin,
        ] {
            assert!(!Permissions([permission].into()).allows(&request));
        }
        assert!(Permissions([Permission::Terminal].into()).allows(&request));
    }

    // Only the owner reads and clears the mail history.
    #[test]
    fn the_mail_history_requires_the_admin_grant() {
        let requests = [
            Request::ReadMailHistory(ReadMailHistory::default()),
            Request::ClearMailHistory(ClearMailHistory::default()),
        ];
        for request in &requests {
            for permission in [
                Permission::Read,
                Permission::Write,
                Permission::Mail,
                Permission::Terminal,
            ] {
                assert!(!Permissions([permission].into()).allows(request));
            }
            assert!(Permissions([Permission::Admin].into()).allows(request));
        }
    }
}
