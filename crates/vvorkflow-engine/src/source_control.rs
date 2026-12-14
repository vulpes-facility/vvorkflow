//! Explicit Git operations on the worktree and git directory captured at open.
use crate::{Engine, Root, TEXT_LIMIT, error, files, git, same_folder};
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
};
use vvorkflow_protocol::{
    Attribution, EngineError, ErrorCode, FileList, FileText, GitAction, GitBlame, GitChange,
    GitCommit, GitCommitFiles, GitPatch, GitSnapshot, GitState, GitUpdate, Patch,
};

fn invalid(message: &str) -> EngineError {
    error(ErrorCode::InvalidArgument, message.to_owned())
}
fn failed(message: impl ToString) -> EngineError {
    error(ErrorCode::FailedPrecondition, message.to_string())
}
fn check_commit(id: &str) -> Result<(), EngineError> {
    if !matches!(id.len(), 40 | 64) || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(invalid("Choose a full commit ID."));
    }
    Ok(())
}

fn check_path(path: &str) -> Result<(), EngineError> {
    files::refuse_git_name(files::file_path(path)?, path)
}

impl Root {
    fn command(&self, args: &[&str]) -> Result<Command, EngineError> {
        let dir = self
            .git_dir
            .as_ref()
            .ok_or_else(|| failed("This folder has no Git repository."))?;
        if !same_folder(&self.dir, &self.path) {
            return Err(error(
                ErrorCode::PermissionDenied,
                "The open worktree moved.".into(),
            ));
        }
        let mut cmd = git::in_worktree(dir, &self.path);
        cmd.env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .arg("--literal-pathspecs")
            .args(args)
            .stdin(Stdio::null());
        Ok(cmd)
    }

    fn output(&self, args: &[&str]) -> Result<Vec<u8>, EngineError> {
        let output = self.command(args)?.output().map_err(failed)?;
        if !output.status.success() {
            return Err(failed(String::from_utf8_lossy(&output.stderr).trim()));
        }
        Ok(output.stdout)
    }

    fn bounded_output(&self, args: &[&str]) -> Result<Vec<u8>, EngineError> {
        let mut child = self
            .command(args)?
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(failed)?;
        let mut bytes = Vec::new();
        let read = child
            .stdout
            .take()
            .unwrap()
            .take(TEXT_LIMIT as u64 + 1)
            .read_to_end(&mut bytes);
        if read.is_err() || bytes.len() > TEXT_LIMIT {
            let _ = child.kill();
        }
        let status = child.wait().map_err(failed)?;
        read.map_err(failed)?;
        if bytes.len() > TEXT_LIMIT {
            return Err(error(
                ErrorCode::TooLarge,
                "This Git result exceeds 4 MiB.".into(),
            ));
        }
        if !status.success() {
            return Err(failed("Git could not read this revision."));
        }
        Ok(bytes)
    }

    fn branches(&self, commit: Option<&str>) -> Result<Vec<String>, EngineError> {
        let mut args = vec!["for-each-ref", "--format=%(refname:lstrip=2)"];
        if let Some(hash) = commit {
            args.extend(["--contains", hash]);
        }
        args.push("refs/heads/");
        Ok(String::from_utf8(self.output(&args)?)
            .map_err(failed)?
            .lines()
            .map(str::to_owned)
            .collect())
    }

    fn state(&self) -> Result<GitState, EngineError> {
        // Without rename detection each path has its own literal operation.
        // The v2 records include the HEAD and index object IDs.
        let bytes = self.output(&[
            "status",
            "--branch",
            "--porcelain=v2",
            "--no-renames",
            "--untracked-files=all",
            "-z",
        ])?;
        let mut state = GitState {
            revision: files::version(&bytes),
            branch: String::new(),
            head: String::new(),
            branches: self.branches(None)?,
            changes: Vec::new(),
        };
        let text =
            std::str::from_utf8(&bytes).map_err(|_| failed("A changed file name is not UTF-8."))?;
        for record in text.split('\0') {
            if let Some(head) = record.strip_prefix("# branch.oid ") {
                if head != "(initial)" {
                    state.head = head.to_owned();
                }
                continue;
            }
            if let Some(branch) = record.strip_prefix("# branch.head ") {
                state.branch = branch.to_owned();
                continue;
            }
            let (index, working, path) = if let Some(path) = record.strip_prefix("? ") {
                ("", "?", path)
            } else if let Some(rest) = record.strip_prefix("u ") {
                (
                    "",
                    "U",
                    rest.splitn(10, ' ')
                        .nth(9)
                        .ok_or_else(|| failed("Invalid Git conflict."))?,
                )
            } else if let Some(rest) = record.strip_prefix("1 ") {
                let mut fields = rest.splitn(8, ' ');
                let xy = fields.next().unwrap_or_default();
                let path = fields.nth(6).ok_or_else(|| failed("Invalid Git status."))?;
                (
                    xy.get(..1).unwrap_or("").trim_matches('.'),
                    xy.get(1..2).unwrap_or("").trim_matches('.'),
                    path,
                )
            } else {
                continue;
            };
            state.changes.push(GitChange {
                path: path.to_owned(),
                index: index.into(),
                working: working.into(),
            })
        }
        Ok(state)
    }
}

impl Engine {
    pub fn git_state(&self, worktree: &str) -> Result<GitState, EngineError> {
        self.root(worktree)?.state()
    }

    pub fn git_update(&self, edit: GitUpdate) -> Result<(), EngineError> {
        let root = self.root(&edit.worktree)?;
        let _changes = self.changes();
        let state = root.state()?;
        if state.revision != edit.expected {
            return Err(error(
                ErrorCode::Conflict,
                "Git changed. Review the refreshed changes and try again.".into(),
            ));
        }
        let value = edit.value.as_str();
        if value.trim().is_empty() || value.contains('\0') || value.len() > 32768 {
            return Err(invalid("Invalid Git input."));
        }
        match edit.action {
            GitAction::Stage | GitAction::Unstage => {
                check_path(value)?;
                let change = state
                    .changes
                    .iter()
                    .find(|c| c.path == value)
                    .ok_or_else(|| invalid("Choose a changed file."))?;
                if matches!(edit.action, GitAction::Stage) && !change.working.is_empty() {
                    root.output(&["add", "--", value])?;
                } else if matches!(edit.action, GitAction::Unstage) && !change.index.is_empty() {
                    if state.head.is_empty() {
                        root.output(&["rm", "--cached", "--", value])?;
                    } else {
                        root.output(&["restore", "--staged", "--", value])?;
                    }
                } else {
                    return Err(invalid("The file is not in this change list."));
                }
            }
            GitAction::Commit => {
                if !state.changes.iter().any(|c| !c.index.is_empty())
                    || state.changes.iter().any(|c| c.working == "U")
                {
                    return Err(invalid(
                        "Stage changes and resolve conflicts before committing.",
                    ));
                }
                root.output(&["commit", "-m", value])?;
            }
            GitAction::CreateBranch | GitAction::SwitchBranch => {
                if value.starts_with('-') || value == "HEAD" || value.trim() != value {
                    return Err(invalid("Invalid branch name."));
                }
                root.output(&["check-ref-format", &format!("refs/heads/{value}")])?;
                if matches!(edit.action, GitAction::CreateBranch) {
                    root.output(&[
                        "switch",
                        "--no-overwrite-ignore",
                        "--no-recurse-submodules",
                        "-c",
                        value,
                    ])?;
                } else {
                    if !state.branches.iter().any(|branch| branch == value) {
                        return Err(invalid("Choose a local branch."));
                    }
                    root.output(&[
                        "switch",
                        "--no-guess",
                        "--no-overwrite-ignore",
                        "--no-recurse-submodules",
                        "--",
                        value,
                    ])?;
                }
            }
        }
        Ok(())
    }

    pub fn git_snapshot(&self, request: GitSnapshot) -> Result<FileText, EngineError> {
        let revision = request.revision.as_str();
        let spec = if revision == "index" {
            ":0"
        } else {
            check_commit(revision.strip_suffix('^').unwrap_or(revision))?;
            revision
        };
        self.git_text(&request.worktree, &request.path, spec)
    }

    pub fn git_history(&self, worktree: &str) -> Result<Vec<GitCommit>, EngineError> {
        let root = self.root(worktree)?;
        let bytes = root.bounded_output(&[
            "log",
            "--no-show-signature",
            "--no-notes",
            "-n",
            "40",
            "-z",
            "--format=%H%x00%an%x00%at%x00%s",
            "HEAD",
            "--",
        ])?;
        let text = String::from_utf8_lossy(&bytes);
        let mut fields = text.split_terminator('\0');
        let mut history = Vec::new();
        while let Some(commit) = fields.next() {
            check_commit(commit)?;
            let mut next = || {
                fields
                    .next()
                    .ok_or_else(|| failed("Incomplete commit data."))
            };
            history.push(GitCommit {
                commit: commit.into(),
                author: next()?.into(),
                time: next()?.parse().map_err(failed)?,
                summary: next()?.into(),
            });
        }
        Ok(history)
    }

    pub fn git_commit_files(&self, request: GitCommitFiles) -> Result<FileList, EngineError> {
        check_commit(&request.commit)?;
        let root = self.root(&request.worktree)?;
        let bytes = root.bounded_output(&[
            "show",
            "--no-show-signature",
            "--no-notes",
            "--format=",
            "--name-only",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--diff-merges=first-parent",
            "-z",
            &format!("{}^{{commit}}", request.commit),
            "--",
        ])?;
        let text =
            std::str::from_utf8(&bytes).map_err(|_| failed("A changed file name is not UTF-8."))?;
        let mut names = text.split_terminator('\0');
        let paths = names.by_ref().take(2000).map(str::to_owned).collect();
        Ok(FileList {
            paths,
            truncated: names.next().is_some(),
        })
    }

    pub fn git_patch(&self, request: GitPatch) -> Result<Patch, EngineError> {
        let root = self.root(&request.worktree)?;
        check_path(&request.path)?;
        let mut args = vec![
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
        ];
        if request.staged {
            args.push("--cached");
        }
        args.extend(["--", &request.path]);
        let bytes = root.bounded_output(&args)?;
        Ok(Patch {
            patch: String::from_utf8_lossy(&bytes).into_owned(),
        })
    }

    pub fn git_blame(&self, request: GitBlame) -> Result<Attribution, EngineError> {
        let root = self.root(&request.worktree)?;
        check_path(&request.path)?;
        let contents = match request.contents {
            Some(text) => text,
            None => {
                let disk = self.read_file(vvorkflow_protocol::ReadFile {
                    worktree: request.worktree,
                    path: request.path.clone(),
                })?;
                if disk.version != request.version {
                    return Err(error(
                        ErrorCode::Conflict,
                        "The editor revision changed.".into(),
                    ));
                }
                disk.text
            }
        };
        if request.line == 0 || contents.len() > TEXT_LIMIT || contents.contains('\0') {
            return Err(invalid("Invalid line or buffer."));
        }
        let branch = String::from_utf8(
            root.output(&["symbolic-ref", "--quiet", "--short", "HEAD"])
                .unwrap_or_default(),
        )
        .map_err(failed)?
        .trim()
        .to_owned();
        let branch = if branch.is_empty() {
            "(detached)".to_owned()
        } else {
            branch
        };
        let uncommitted = || Attribution {
            branch: branch.clone(),
            commit: String::new(),
            author: String::new(),
            time: 0,
            summary: String::new(),
            contains: vec![],
        };
        if request.line as usize > contents.lines().count() {
            return Ok(uncommitted());
        }
        let line = format!("{0},{0}", request.line);
        let mut child = root
            .command(&[
                "blame",
                "--no-textconv",
                "--porcelain",
                "-L",
                &line,
                "--contents",
                "-",
                "--",
                &request.path,
            ])?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(failed)?;
        let write = child.stdin.take().unwrap().write_all(contents.as_bytes());
        let output = child.wait_with_output().map_err(failed)?;
        if !output.status.success() {
            // A new file, including the first file of an unborn branch, has no history.
            if !root
                .command(&["cat-file", "-e", &format!("HEAD:{}", request.path)])?
                .output()
                .map_err(failed)?
                .status
                .success()
            {
                return Ok(uncommitted());
            }
            return Err(failed(String::from_utf8_lossy(&output.stderr).trim()));
        }
        write.map_err(failed)?;
        let text = String::from_utf8_lossy(&output.stdout);
        let hash = text
            .split_whitespace()
            .next()
            .ok_or_else(|| failed("Git returned no commit."))?;
        if !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(failed("Invalid blame output."));
        }
        let field = |name: &str| {
            text.lines()
                .find_map(|s| s.strip_prefix(name))
                .unwrap_or_default()
                .to_owned()
        };
        if hash.bytes().all(|c| c == b'0') {
            return Ok(uncommitted());
        }
        Ok(Attribution {
            author: field("author "),
            time: field("author-time ").parse().map_err(failed)?,
            summary: field("summary "),
            commit: hash.into(),
            branch,
            contains: root.branches(Some(hash))?,
        })
    }
}
