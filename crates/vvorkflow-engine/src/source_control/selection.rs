//! The client identifies lines. Only the engine constructs a patch for the index.
use super::*;
use std::collections::HashSet;

impl Root {
    pub(super) fn review_patch(
        &self,
        state: &GitState,
        path: &str,
        staged: bool,
    ) -> Result<Patch, EngineError> {
        self.check_git_path(path)?;
        let mut args = vec![
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--full-index",
            "--unified=3",
            "--output-indicator-new=+",
            "--output-indicator-old=-",
            "--output-indicator-context= ",
        ];
        if staged {
            args.push("--cached");
        }
        args.extend(["--", path]);
        let bytes = self.bounded_output(&args)?;
        let revision = files::version(&[state.revision.as_bytes(), &bytes].concat());
        Ok(Patch {
            revision,
            patch: String::from_utf8_lossy(&bytes).into_owned(),
        })
    }

    pub(super) fn apply_rows(
        &self,
        state: &GitState,
        path: &str,
        staged: bool,
        expected: &str,
        rows: Vec<u32>,
    ) -> Result<(), EngineError> {
        let review = self.review_patch(state, path, staged)?;
        if review.revision != expected {
            return Err(EngineError::conflict(
                "Changes have moved. Review the new patch.",
            ));
        }
        let modified = state
            .changes
            .iter()
            .any(|c| c.path == path && (if staged { &c.index } else { &c.working }) == "M");
        if !modified || review.patch.contains('\u{fffd}') {
            return Err(EngineError::invalid("Select a modified UTF-8 file."));
        }
        let patch = select(&review.patch, rows, staged)?;
        let mut cmd =
            self.command(&["apply", "--cached", "--whitespace=nowarn", "--unidiff-zero"])?;
        if staged {
            cmd.arg("--reverse");
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| EngineError::failed(error.to_string()))?;
        let write = child.stdin.take().unwrap().write_all(patch.as_bytes());
        if !child
            .wait()
            .map_err(|error| EngineError::failed(error.to_string()))?
            .success()
        {
            return Err(EngineError::failed(
                "Cannot apply this selection. Review the file or select the entire hunk.",
            ));
        }
        write.map_err(|error| EngineError::failed(error.to_string()))
    }
}

// A skipped deletion stays in the index as context. A skipped addition
// disappears. Reverse these roles to unstage. Recompute the destination
// ranges from the selected lines alone, including empty ranges at line 0.
fn select(patch: &str, rows: Vec<u32>, reverse: bool) -> Result<String, EngineError> {
    let bad = || EngineError::invalid("Select changed lines of a regular text file.");
    let mut selected: HashSet<_> = rows.into_iter().collect();
    let mut lines = patch.split_inclusive('\n').enumerate().peekable();
    let mut result = String::new();
    for prefix in ["diff --git ", "index ", "--- ", "+++ "] {
        let (_, line) = lines.next().ok_or_else(bad)?;
        if !line.starts_with(prefix)
            || (prefix == "index "
                && !matches!(line.split_whitespace().last(), Some("100644" | "100755")))
        {
            return Err(bad());
        }
        result.push_str(line);
    }
    let mut delta = 0i64;
    let mut changed = false;
    while let Some((_, header)) = lines.next() {
        let ranges = header.strip_prefix("@@ -").ok_or_else(bad)?;
        let source = ranges
            .split_whitespace()
            .nth(usize::from(reverse))
            .ok_or_else(bad)?;
        let (start, count) = source
            .trim_start_matches('+')
            .split_once(',')
            .unwrap_or((source.trim_start_matches('+'), "1"));
        let offset = start.parse::<i64>().map_err(|_| bad())? - i64::from(count != "0");
        let mut body = String::new();
        let (mut old, mut new) = (0i64, 0i64);
        let mut include = false;
        let mut keep = false;
        while let Some(&(row, line)) = lines.peek() {
            if line.starts_with("@@ ") {
                break;
            }
            lines.next();
            match line.as_bytes()[0] {
                b'\\' => {
                    if keep {
                        body.push_str(line);
                    }
                    continue;
                }
                b' ' => {
                    old += 1;
                    new += 1;
                    body.push_str(line);
                }
                sign @ (b'+' | b'-') => {
                    if selected.remove(&(row as u32)) {
                        include = true;
                        old += i64::from(sign == b'-');
                        new += i64::from(sign == b'+');
                        body.push_str(line);
                    } else if (sign == b'+') == reverse {
                        old += 1;
                        new += 1;
                        body.push(' ');
                        body.push_str(&line[1..]);
                    } else {
                        keep = false;
                        continue;
                    }
                }
                _ => return Err(bad()),
            }
            keep = true;
        }
        if !include {
            continue;
        }
        changed = true;
        let left = offset + if reverse { delta } else { 0 } + i64::from(old > 0);
        let right = offset + if reverse { 0 } else { delta } + i64::from(new > 0);
        delta += if reverse { old - new } else { new - old };
        result.push_str(&format!("@@ -{left},{old} +{right},{new} @@\n"));
        result.push_str(&body);
    }
    if !changed || !selected.is_empty() {
        return Err(bad());
    }
    Ok(result)
}
