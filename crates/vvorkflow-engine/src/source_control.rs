//! Explicit Git operations on the worktree and git directory captured at open.
use crate::{Engine, Root, TEXT_LIMIT, files, git, same_folder};
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
};
use vvorkflow_protocol::{
    Attribution, EngineError, FileList, FileText, GitAction, GitBlame, GitChange, GitCommit,
    GitCommitFiles, GitHistory, GitPatch, GitSnapshot, GitState, GitUpdate, Patch,
};

mod selection;

fn check_commit(id: &str) -> Result<(), EngineError> {
    if !matches!(id.len(), 40 | 64) || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(EngineError::invalid("Choose a full commit ID."));
    }
    Ok(())
}

impl Root {
    fn command(&self, args: &[&str]) -> Result<Command, EngineError> {
        let dir = self
            .git_dir
            .as_ref()
            .ok_or_else(|| EngineError::failed("This folder has no Git repository."))?;
        if !same_folder(&self.dir, self.path.as_path()) {
            return Err(EngineError::denied("The open worktree moved."));
        }
        let mut cmd = git::in_worktree(dir, self.path.as_path());
        cmd.arg("--literal-pathspecs").args(args);
        Ok(cmd)
    }

    fn output(&self, args: &[&str]) -> Result<Vec<u8>, EngineError> {
        let output = self
            .command(args)?
            .output()
            .map_err(|error| EngineError::failed(error.to_string()))?;
        if !output.status.success() {
            return Err(EngineError::failed(
                String::from_utf8_lossy(&output.stderr).trim(),
            ));
        }
        Ok(output.stdout)
    }

    fn bounded_output(&self, args: &[&str]) -> Result<Vec<u8>, EngineError> {
        let mut child = self
            .command(args)?
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| EngineError::failed(error.to_string()))?;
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
        let status = child
            .wait()
            .map_err(|error| EngineError::failed(error.to_string()))?;
        read.map_err(|error| EngineError::failed(error.to_string()))?;
        if bytes.len() > TEXT_LIMIT {
            return Err(EngineError::too_large("This Git result exceeds 4 MiB."));
        }
        if !status.success() {
            return Err(EngineError::failed("Git could not read this revision."));
        }
        Ok(bytes)
    }

    fn branches_containing(&self, commit: &str) -> Result<Vec<String>, EngineError> {
        Ok(String::from_utf8(self.output(&[
            "for-each-ref",
            "--format=%(refname:lstrip=2)",
            "--contains",
            commit,
            "refs/heads/",
        ])?)
        .map_err(|error| EngineError::failed(error.to_string()))?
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
            revision: String::new(),
            branch: String::new(),
            head: String::new(),
            changes: Vec::new(),
        };
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| EngineError::failed("A changed file name is not UTF-8."))?;
        // The revision covers only the records that the client can see.
        let mut shown = Vec::new();
        for record in text.split('\0') {
            if record.starts_with("# ") {
                shown.push(record);
            }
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
                        .ok_or_else(|| EngineError::failed("Invalid Git conflict."))?,
                )
            } else if let Some(rest) = record.strip_prefix("1 ") {
                let mut fields = rest.splitn(8, ' ');
                let xy = fields.next().unwrap_or_default();
                let path = fields
                    .nth(6)
                    .ok_or_else(|| EngineError::failed("Invalid Git status."))?;
                (
                    xy.get(..1).unwrap_or("").trim_matches('.'),
                    xy.get(1..2).unwrap_or("").trim_matches('.'),
                    path,
                )
            } else {
                continue;
            };
            if !self.shows_git_path(path) {
                continue;
            }
            shown.push(record);
            state.changes.push(GitChange {
                path: path.to_owned(),
                index: index.into(),
                working: working.into(),
            })
        }
        state.revision = files::version(shown.join("\0").as_bytes());
        Ok(state)
    }
}

/// The worktrees whose change of Git runs, each by its path.
#[derive(Default)]
pub(crate) struct Commits(std::sync::Mutex<std::collections::BTreeSet<String>>);

/// The mark of a change of Git in one worktree, which goes when it drops.
struct Running<'a> {
    commits: &'a Commits,
    worktree: String,
}

impl Commits {
    /// Marks a change of Git in `worktree`, or refuses it while a commit of
    /// the worktree runs (`failedPrecondition`): the commit waits for a hook
    /// of Git or for the signing of the commit, and Git holds the index.
    fn start(&self, worktree: &str) -> Result<Running<'_>, EngineError> {
        let mut running = self.0.lock().unwrap_or_else(|p| p.into_inner());
        if !running.insert(worktree.to_owned()) {
            return Err(EngineError::failed(
                "A commit of this worktree still runs: it waits for a Git hook or for the signing of the commit.",
            ));
        }
        Ok(Running {
            commits: self,
            worktree: worktree.to_owned(),
        })
    }
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        let mut running = self.commits.0.lock().unwrap_or_else(|p| p.into_inner());
        running.remove(&self.worktree);
    }
}

impl Engine {
    pub fn git_state(&self, worktree: &str) -> Result<GitState, EngineError> {
        let _reach = crate::sharing::local();
        self.root(worktree)?.state()
    }

    /// Stages, unstages or commits. A stage or an unstage runs under the lock
    /// of the changes. A commit checks the state under it, and then runs
    /// outside it, because a hook of Git or the signing of the commit can
    /// wait for a long time: the other reads and writes go on, and each other
    /// change of Git in the worktree is refused with the reason until the
    /// commit ends.
    pub fn git_update(&self, edit: GitUpdate) -> Result<(), EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&edit.worktree)?;
        let running = self.commits.start(root.path.as_str())?;
        let changes = self.changes()?;
        let state = root.state()?;
        if let Some(rows) = edit.rows {
            let staged = match edit.action {
                GitAction::Stage => false,
                GitAction::Unstage => true,
                GitAction::Commit => {
                    return Err(EngineError::invalid("Cannot commit selected rows."));
                }
            };
            return root.apply_rows(&state, &edit.value, staged, &edit.expected, rows);
        }
        if state.revision != edit.expected {
            return Err(EngineError::conflict(
                "Git changed. Review the refreshed changes and try again.",
            ));
        }
        let value = edit.value.as_str();
        if value.trim().is_empty() || value.contains('\0') || value.len() > 32768 {
            return Err(EngineError::invalid("Invalid Git input."));
        }
        match edit.action {
            GitAction::Stage | GitAction::Unstage => {
                root.check_git_path(value)?;
                let change = state
                    .changes
                    .iter()
                    .find(|c| c.path == value)
                    .ok_or_else(|| EngineError::invalid("Choose a changed file."))?;
                if matches!(edit.action, GitAction::Stage) && !change.working.is_empty() {
                    root.output(&["add", "--", value])?;
                } else if matches!(edit.action, GitAction::Unstage) && !change.index.is_empty() {
                    if state.head.is_empty() {
                        root.output(&["rm", "--cached", "--", value])?;
                    } else {
                        root.output(&["restore", "--staged", "--", value])?;
                    }
                } else {
                    return Err(EngineError::invalid("The file is not in this change list."));
                }
            }
            GitAction::Commit => {
                if !state.changes.iter().any(|c| !c.index.is_empty())
                    || state.changes.iter().any(|c| c.working == "U")
                {
                    return Err(EngineError::invalid(
                        "Stage changes and resolve conflicts before committing.",
                    ));
                }
                drop(changes);
                root.output(&["commit", "-m", value])?;
                drop(running);
            }
        }
        Ok(())
    }

    pub fn git_snapshot(&self, request: GitSnapshot) -> Result<FileText, EngineError> {
        let _reach = crate::sharing::local();
        let revision = request.revision.as_str();
        let spec = if revision == "index" {
            ":0"
        } else {
            check_commit(revision.strip_suffix('^').unwrap_or(revision))?;
            revision
        };
        self.git_text(&request.worktree, &request.path, spec)
    }

    pub fn git_history(&self, request: GitHistory) -> Result<Vec<GitCommit>, EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        let mut args = vec![
            "log",
            "--no-show-signature",
            "--no-notes",
            "--no-patch",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "-n",
            "40",
            "-z",
            "--format=%H%x00%an%x00%at%x00%s%x00%P%x00%D%x00%B",
        ];
        let range;
        if let Some(path) = &request.path {
            root.check_git_path(path)?;
            if let Some(line) = request.line {
                let hash = request
                    .commit
                    .as_deref()
                    .ok_or_else(|| EngineError::invalid("Select a commit."))?;
                check_commit(hash)?;
                if line == 0 {
                    return Err(EngineError::invalid("Select a line."));
                }
                range = format!("{line},{line}:{path}");
                args.extend(["-L", &range, hash]);
            } else {
                args.extend(["HEAD", "--", path]);
            }
        } else if request.graph.unwrap_or_default() {
            args.extend(["--topo-order", "--branches", "--remotes", "HEAD", "--"]);
        } else {
            args.extend(["HEAD", "--"]);
        }
        let bytes = root.bounded_output(&args)?;
        let text = String::from_utf8_lossy(&bytes);
        let mut fields = text.split_terminator('\0');
        let mut history = Vec::new();
        while let Some(commit) = fields.next() {
            check_commit(commit)?;
            let mut next = || {
                fields
                    .next()
                    .ok_or_else(|| EngineError::failed("Incomplete commit data."))
            };
            history.push(GitCommit {
                commit: commit.into(),
                author: next()?.into(),
                time: next()?.parse().map_err(|error: std::num::ParseIntError| {
                    EngineError::failed(error.to_string())
                })?,
                summary: next()?.into(),
                parents: next()?.split_whitespace().map(str::to_owned).collect(),
                refs: next()?.into(),
                message: Some(next()?.trim_end().into()),
            });
        }
        Ok(history)
    }

    pub fn git_commit_files(&self, request: GitCommitFiles) -> Result<FileList, EngineError> {
        let _reach = crate::sharing::local();
        check_commit(&request.commit)?;
        let root = self.root(&request.worktree)?;
        let mut args = if let Some(base) = &request.base {
            check_commit(base)?;
            vec!["diff", base.as_str()]
        } else {
            vec![
                "show",
                "--no-show-signature",
                "--no-notes",
                "--format=",
                "--diff-merges=first-parent",
            ]
        };
        let target = format!("{}^{{commit}}", request.commit);
        args.extend([
            "--name-only",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "-z",
            &target,
            "--",
        ]);
        let bytes = root.bounded_output(&args)?;
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| EngineError::failed("A changed file name is not UTF-8."))?;
        let mut names = text.split_terminator('\0');
        let paths = names
            .by_ref()
            .filter(|name| root.shows_git_path(name))
            .take(2000)
            .map(str::to_owned)
            .collect();
        Ok(FileList {
            paths,
            truncated: names.any(|name| root.shows_git_path(name)),
        })
    }

    pub fn git_patch(&self, request: GitPatch) -> Result<Patch, EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        root.review_patch(&root.state()?, &request.path, request.staged)
    }

    pub fn git_blame(&self, request: GitBlame) -> Result<Attribution, EngineError> {
        let _reach = crate::sharing::local();
        let root = self.root(&request.worktree)?;
        root.check_git_path(&request.path)?;
        let contents = match request.contents {
            Some(text) => text,
            None => {
                let disk = self.read_file(vvorkflow_protocol::ReadFile {
                    worktree: request.worktree,
                    path: request.path.clone(),
                })?;
                if disk.version != request.version {
                    return Err(EngineError::conflict("The editor revision changed."));
                }
                disk.text
            }
        };
        if request.line == 0 || contents.len() > TEXT_LIMIT || contents.contains('\0') {
            return Err(EngineError::invalid("Invalid line or buffer."));
        }
        let branch = String::from_utf8(
            root.output(&["symbolic-ref", "--quiet", "--short", "HEAD"])
                .unwrap_or_default(),
        )
        .map_err(|error| EngineError::failed(error.to_string()))?
        .trim()
        .to_owned();
        let branch = if branch.is_empty() {
            "(detached)".to_owned()
        } else {
            branch
        };
        let uncommitted = || Attribution {
            original: 0,
            path: request.path.clone(),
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
                "-c",
                "core.quotePath=false",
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
            .map_err(|error| EngineError::failed(error.to_string()))?;
        let write = child.stdin.take().unwrap().write_all(contents.as_bytes());
        let output = child
            .wait_with_output()
            .map_err(|error| EngineError::failed(error.to_string()))?;
        if !output.status.success() {
            // A new file, including the first file of an unborn branch, has no history.
            if !root
                .command(&["cat-file", "-e", &format!("HEAD:{}", request.path)])?
                .output()
                .map_err(|error| EngineError::failed(error.to_string()))?
                .status
                .success()
            {
                return Ok(uncommitted());
            }
            return Err(EngineError::failed(
                String::from_utf8_lossy(&output.stderr).trim(),
            ));
        }
        write.map_err(|error| EngineError::failed(error.to_string()))?;
        let text = String::from_utf8_lossy(&output.stdout);
        let hash = text
            .split_whitespace()
            .next()
            .ok_or_else(|| EngineError::failed("Git returned no commit."))?;
        if !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(EngineError::failed("Invalid blame output."));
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
            original: text
                .split_whitespace()
                .nth(1)
                .ok_or_else(|| EngineError::failed("Missing line."))?
                .parse()
                .map_err(|error: std::num::ParseIntError| EngineError::failed(error.to_string()))?,
            path: field("filename "),
            author: field("author "),
            time: field("author-time ")
                .parse()
                .map_err(|error: std::num::ParseIntError| EngineError::failed(error.to_string()))?,
            summary: field("summary "),
            commit: hash.into(),
            branch,
            contains: root.branches_containing(hash)?,
        })
    }
}
