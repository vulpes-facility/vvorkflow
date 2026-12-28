//! The requests that the Android app sends to a PC (docs/architecture/android.md).
//! The PC checks the permissions of the device again for each request.
use vvorkflow_protocol::{EngineError, Request};

/// Lets a request of the Android view go to the PC, or refuses it. A list of
/// the sessions always tells their ends, so that an ended session leaves the
/// list without polling. The phone has no folder picker: it never browses
/// the folders of the PC and never shares a folder with an open. This keeps
/// the view simple; the PC checks the grant of the phone for each request.
pub(crate) fn admit(request: &mut Request) -> Result<(), EngineError> {
    use Request::*;
    if let ListSessions(list) = request {
        list.watch_ends = Some(true);
    }
    if let CreateSession(session) = &request
        && session
            .profile
            .as_deref()
            .is_some_and(|name| name.starts_with("vvorkflow/"))
    {
        return Err(EngineError::denied("Choose a shell profile on the PC."));
    }
    if let OpenWorkspace(open) = &request
        && (open.approve == Some(true) || open.picked_folder_version.is_some())
    {
        return Err(EngineError::denied("Share a folder on the PC."));
    }
    if let ResumeWorkspace(resume) = &request
        && (!matches!(
            &resume.target,
            vvorkflow_protocol::ResumeTarget::Path {
                approve: None,
                picked_folder_version: None,
                ..
            }
        ) || resume.worktree_root.is_some()
            || !resume.approvals.is_empty())
    {
        return Err(EngineError::denied("Select a shared workspace on the PC."));
    }
    if !matches!(
        request,
        Hello(_)
            | ListProjects(_)
            | OpenFolder(_)
            | ListDirectory(_)
            | ReadFile(_)
            | ReadStatus(_)
            | ShowFile(_)
            | WriteFile(_)
            | WatchWorktree(_)
            | UnwatchWorktree(_)
            | SearchFiles(_)
            | SearchText(_)
            | SearchMore(_)
            | CancelSearch(_)
            | OpenWorkspace(_)
            | ResumeWorkspace(_)
            | ListRecentWorkspaces(_)
            | SaveWorkspaceState(_)
            | ListProfiles(_)
            | ListSessions(_)
            | CreateSession(_)
            | AttachSession(_)
            | DetachSession(_)
            | HideSession(_)
            | WriteSession(_)
            | ResizeSession(_)
            | ClearSession(_)
            | KillSession(_)
    ) {
        return Err(EngineError::denied(
            "This action is unavailable on Android.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use vvorkflow_protocol::ErrorCode;

    fn request(method: &str, params: serde_json::Value) -> Request {
        serde_json::from_value(json!({ "method": method, "params": params })).unwrap()
    }

    #[test]
    fn the_searches_reach_the_pc_and_a_replace_does_not() {
        let text = json!({ "worktree": "/p", "query": "main", "matchCase": false,
                           "wholeWord": false, "regex": false });
        for (method, params) in [
            (
                "search.files",
                json!({ "worktrees": ["/p"], "query": "main" }),
            ),
            ("search.text", text.clone()),
            ("search.more", json!({ "search": 1 })),
            ("search.cancel", json!({ "search": 1 })),
        ] {
            assert!(admit(&mut request(method, params)).is_ok(), "{method}");
        }
        for (method, params) in [
            (
                "search.replace",
                json!({ "search": text, "path": "a.ts", "replacement": "b",
                        "expected": "v1", "count": 1 }),
            ),
            ("shutdown", json!({})),
        ] {
            let error = admit(&mut request(method, params)).unwrap_err();
            assert_eq!(error.code, ErrorCode::PermissionDenied, "{method}");
        }
    }

    #[test]
    fn the_phone_neither_browses_the_folders_of_the_pc_nor_shares_with_an_open() {
        let error = admit(&mut request("folder.browse", json!({}))).unwrap_err();
        assert_eq!(error.code, ErrorCode::PermissionDenied);
        let error = admit(&mut request(
            "workspace.open",
            json!({ "path": "/srv/ci", "approve": true }),
        ))
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::PermissionDenied);
        let error = admit(&mut request(
            "workspace.open",
            json!({ "path": "/srv/ci", "pickedFolderVersion": "1:2" }),
        ))
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::PermissionDenied);
        assert!(admit(&mut request("workspace.open", json!({ "path": "/srv/ci" }))).is_ok());
    }

    #[test]
    fn resume_accepts_only_a_path_without_desktop_scope_or_approval() {
        let path = json!({"kind":"path", "path":"/srv/app"});
        let resume = |params| admit(&mut request("workspace.resume", params));
        resume(json!({"target":path})).unwrap();
        for params in [
            json!({"target":{"kind":"last"}}),
            json!({"target":{"kind":"path","path":"/srv","approve":true}}),
            json!({"target":{"kind":"path","path":"/srv","pickedFolderVersion":"1:2"}}),
            json!({"target":path,"worktreeRoot":"/srv"}),
            json!({"target":path,"approvals":[{"project":"/srv/app","paths":["/other"]}]}),
        ] {
            assert_eq!(
                resume(params).unwrap_err().code,
                ErrorCode::PermissionDenied
            );
        }
    }

    #[test]
    fn clear_terminal_reaches_the_pc() {
        let mut clear = request("session.clear", json!({ "session": "s" }));
        assert!(admit(&mut clear).is_ok());
    }

    #[test]
    fn the_status_and_the_head_text_reach_the_pc_and_no_git_change_does() {
        for (method, params) in [
            ("git.status", json!({ "worktree": "/p" })),
            ("git.show", json!({ "worktree": "/p", "path": "src/a.ts" })),
        ] {
            assert!(admit(&mut request(method, params)).is_ok(), "{method}");
        }
        for (method, params) in [
            ("git.state", json!({ "worktree": "/p" })),
            (
                "git.update",
                json!({ "worktree": "/p", "action": "stage", "value": "a.ts", "expected": "v1" }),
            ),
            (
                "git.patch",
                json!({ "worktree": "/p", "path": "a.ts", "staged": false }),
            ),
            (
                "git.snapshot",
                json!({ "worktree": "/p", "path": "a.ts", "revision": "HEAD~1" }),
            ),
        ] {
            let error = admit(&mut request(method, params)).unwrap_err();
            assert_eq!(error.code, ErrorCode::PermissionDenied, "{method}");
        }
    }

    #[test]
    fn a_session_list_tells_the_ends_and_an_agent_profile_stays_on_the_pc() {
        let mut list = request("session.list", json!({}));
        admit(&mut list).unwrap();
        let Request::ListSessions(list) = list else {
            unreachable!()
        };
        assert_eq!(list.watch_ends, Some(true));
        let mut agent = request(
            "session.create",
            json!({ "columns": 80, "rows": 24, "profile": "vvorkflow/claude" }),
        );
        assert_eq!(
            admit(&mut agent).unwrap_err().message,
            "Choose a shell profile on the PC."
        );
        let mut shell = request(
            "session.create",
            json!({ "columns": 80, "rows": 24, "profile": "bash" }),
        );
        assert!(admit(&mut shell).is_ok());
    }
}
