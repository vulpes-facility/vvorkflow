use serde::{Deserialize, Serialize};
use vvorkflow_protocol::Request;

pub use vvorkflow_protocol::Permission;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, Default)]
pub struct Permissions(pub std::collections::BTreeSet<Permission>);

impl Permissions {
    pub fn check_client(&self) -> Result<(), String> {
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
            StageImage(_) | FinishImage(_) => {
                return self.0.contains(&Permission::Terminal)
                    && self.0.contains(&Permission::Write);
            }
            ReadDisplay(_) | PublishDisplay(_) | InvalidateDisplay(_) => return false,
            Shutdown(_) | ReadMail(_) | ReadMailHistory(_) | ClearMailHistory(_)
            | ReadLaunchPolicy(_) | SetLaunchPolicy(_) | SetAgentCommands(_)
            | ReadAgentCatalog(_) => Permission::Admin,
            CreateSession(_) | ListSessions(_) | ListProfiles(_) | ListAgents(_)
            | ReadAgentUsage(_) | AttachSession(_) | DetachSession(_) | HideSession(_)
            | WriteSession(_) | ResizeSession(_) | ClearSession(_) | KillSession(_) => {
                Permission::Terminal
            }
            CreateProject(_)
            | GitUpdate(_)
            | WriteFile(_)
            | WriteLoose(_)
            | CreateLoose(_)
            | CreateDirectory(_)
            | TransferMkdir(_)
            | TransferBegin(_)
            | TransferWrite(_)
            | TransferCommit(_)
            | TransferAbort(_)
            | TransferPutSmall(_)
            | RenameEntry(_)
            | CopyEntry(_)
            | DeleteEntry(_)
            | ReplaceMatches(_)
            | WriteWorkspace(_)
            | SaveWorkspaceState(_)
            | ForgetWorkspace(_) => Permission::Write,
            // A device with terminal reaches more folders with a browse
            // (`vvorkflow_engine::Grant`), but each one needs Read files.
            ListProjects(_)
            | OpenFolder(_)
            | BrowseFolder(_)
            | ListDirectory(_)
            | ResolveEntry(_)
            | ResolveLoose(_)
            | OpenLoose(_)
            | CloseLoose(_)
            | ReadLoose(_)
            | ReadCopyRange(_)
            | TransferList(_)
            | TransferRead(_)
            | TransferReadSmall(_)
            | TransferAbortRead(_)
            | LocateEntry(_)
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
            | SearchMore(_)
            | CancelSearch(_)
            | SearchFiles(_)
            | OpenWorkspace(_)
            | ResumeWorkspace(_)
            | ListRecentWorkspaces(_)
            | WatchIde(_) => Permission::Read,
        };
        self.0.contains(&required)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vvorkflow_protocol::{
        AgentLaunchPolicy, ClearMailHistory, MailAgent, ReadAgentCatalog, ReadAgentUsage,
        ReadLaunchPolicy, ReadMailHistory, WatchIde,
    };

    /// A browse of the folder picker needs Read files, also for a device that
    /// may run terminals.
    #[test]
    fn a_browse_requires_the_read_grant() {
        let request = Request::BrowseFolder(vvorkflow_protocol::BrowseFolder::default());
        for permission in [
            Permission::Write,
            Permission::Terminal,
            Permission::Mail,
            Permission::Admin,
        ] {
            assert!(!Permissions([permission].into()).allows(&request));
        }
        assert!(Permissions([Permission::Read].into()).allows(&request));
    }

    #[test]
    fn transfer_reads_and_their_cursors_need_file_access() {
        use vvorkflow_protocol::{
            TransferAbortRead, TransferList, TransferRead, TransferReadSmall,
        };
        for request in [
            Request::TransferList(TransferList {
                worktree: "tree".into(),
                path: String::new(),
                children: true,
                cursor: None,
            }),
            Request::TransferRead(TransferRead {
                worktree: "tree".into(),
                path: "a".into(),
                offset: "0".into(),
                revision: None,
                length: 1,
            }),
            Request::TransferReadSmall(TransferReadSmall {
                worktree: "tree".into(),
                sources: vec![],
            }),
            Request::TransferAbortRead(TransferAbortRead {
                worktree: "tree".into(),
                token: "id".into(),
            }),
        ] {
            assert!(Permissions([Permission::Read].into()).allows(&request));
            assert!(
                !Permissions([Permission::Terminal, Permission::Write, Permission::Admin].into())
                    .allows(&request)
            );
        }
    }

    #[test]
    fn all_upload_requests_require_the_write_grant() {
        use vvorkflow_protocol::{
            CreateDirectory, TransferAbort, TransferBegin, TransferCommit, TransferPutSmall,
            TransferWrite,
        };
        for request in [
            Request::TransferMkdir(CreateDirectory {
                worktree: "t".into(),
                path: "a".into(),
            }),
            Request::TransferBegin(TransferBegin {
                worktree: "t".into(),
                path: "a".into(),
                size: "0".into(),
                execute: 0,
            }),
            Request::TransferWrite(TransferWrite {
                worktree: "t".into(),
                upload: "id".into(),
                offset: "0".into(),
                data: "YQ==".into(),
            }),
            Request::TransferCommit(TransferCommit {
                worktree: "t".into(),
                upload: "id".into(),
                name: None,
            }),
            Request::TransferAbort(TransferAbort {
                worktree: "t".into(),
                upload: "id".into(),
            }),
            Request::TransferPutSmall(TransferPutSmall {
                worktree: "t".into(),
                files: vec![],
            }),
        ] {
            assert!(Permissions([Permission::Write].into()).allows(&request));
            assert!(
                !Permissions(
                    [
                        Permission::Terminal,
                        Permission::Read,
                        Permission::Admin,
                        Permission::Mail
                    ]
                    .into()
                )
                .allows(&request)
            );
        }
    }

    /// A device locates the path of a link only with `files.read`.
    #[test]
    fn locating_the_path_of_a_link_requires_the_read_grant() {
        let request = Request::LocateEntry(vvorkflow_protocol::LocateEntry {
            base: vvorkflow_protocol::LocateBase::Terminal {
                reported: None,
                session: None,
                started: None,
            },
            paths: vec!["~/notes.md".into()],
            worktrees: Vec::new(),
            outside: true,
        });
        for permission in [
            Permission::Write,
            Permission::Terminal,
            Permission::Mail,
            Permission::Admin,
        ] {
            assert!(!Permissions([permission].into()).allows(&request));
        }
        assert!(Permissions([Permission::Read].into()).allows(&request));
    }

    /// A tab of a loose file reads with `files.read` and writes with
    /// `files.write`; the engine refuses each of them for a device anyway.
    #[test]
    fn a_loose_tab_takes_the_grant_of_its_file_access() {
        let token = || vvorkflow_protocol::LooseRef { token: "t".into() };
        let read = Permissions([Permission::Read].into());
        let write = Permissions([Permission::Write].into());
        for request in [
            Request::OpenLoose(token()),
            Request::ReadLoose(token()),
            Request::CloseLoose(token()),
        ] {
            assert!(read.allows(&request));
            assert!(!write.allows(&request));
        }
        let request = Request::WriteLoose(vvorkflow_protocol::WriteLoose {
            token: "t".into(),
            text: String::new(),
            expected: String::new(),
        });
        assert!(write.allows(&request));
        assert!(!read.allows(&request));
        let request = Request::CreateLoose(vvorkflow_protocol::CreateLoose {
            path: "/a".into(),
            text: String::new(),
            worktrees: Vec::new(),
        });
        assert!(write.allows(&request));
        assert!(!read.allows(&request));
    }

    #[test]
    fn account_usage_requires_the_terminal_grant() {
        let request = Request::ReadAgentUsage(ReadAgentUsage {
            refresh: false,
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

    // Only the owner reads and changes what agents may launch, and reads the
    // models of the agent programs (docs/architecture/peers.md).
    #[test]
    fn the_launch_policy_and_the_catalog_require_the_admin_grant() {
        let requests = [
            Request::ReadLaunchPolicy(ReadLaunchPolicy {}),
            Request::SetLaunchPolicy(AgentLaunchPolicy::default()),
            Request::ReadAgentCatalog(ReadAgentCatalog::default()),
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

    #[test]
    fn both_steps_of_an_image_paste_need_write_and_terminal() {
        for request in [
            Request::StageImage(vvorkflow_protocol::StageImage {
                session: "s".into(),
                upload: None,
                total: 1,
                offset: 0,
                data: "YQ==".into(),
            }),
            Request::FinishImage(vvorkflow_protocol::FinishImage {
                session: "s".into(),
                upload: "u".into(),
                text: Some("a.png".into()),
            }),
        ] {
            for only in [
                Permission::Read,
                Permission::Write,
                Permission::Terminal,
                Permission::Admin,
                Permission::Mail,
            ] {
                assert!(!Permissions([only].into()).allows(&request));
            }
            assert!(Permissions([Permission::Terminal, Permission::Write].into()).allows(&request));
        }
    }

    #[test]
    fn clearing_a_session_requires_the_terminal_grant() {
        let request = Request::ClearSession(vvorkflow_protocol::SessionRef {
            session: "s".into(),
        });
        assert!(Permissions([Permission::Terminal].into()).allows(&request));
        for permission in [
            Permission::Read,
            Permission::Write,
            Permission::Mail,
            Permission::Admin,
        ] {
            assert!(!Permissions([permission].into()).allows(&request));
        }
    }

    // A client that reads files watches the IDE events of a workspace; the
    // connection adds `session.created` only with the terminal grant.
    #[test]
    fn the_ide_watch_requires_the_read_grant() {
        let request = Request::WatchIde(WatchIde::default());
        assert!(Permissions([Permission::Read].into()).allows(&request));
        for permission in [Permission::Mail, Permission::Terminal, Permission::Admin] {
            assert!(!Permissions([permission].into()).allows(&request));
        }
    }
}
