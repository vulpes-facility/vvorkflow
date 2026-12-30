//! Local Explorer choices. The engine never reads these to grant access.
//! Apply each action to the latest rows under the settings file lock.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use vvorkflow_protocol::EngineError;

const MAX_VIEWS: usize = 128;
const MAX_ROWS: usize = 16_384;
const MAX_MISSING: usize = 64;

#[derive(Clone, PartialEq, Debug, Deserialize, Serialize)]
pub(crate) struct View {
    pub engine: String,
    pub workspace: String,
    repository: String,
    rows: Vec<Row>,
}

#[derive(Clone, PartialEq, Debug, Deserialize, Serialize)]
struct Row {
    path: String,
    hidden: bool,
    // Keep an absent checkout at its old position through a short outage.
    #[serde(skip_serializing_if = "Option::is_none")]
    missing: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    engine: String,
    workspace: String,
    repository: String,
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Sync {
        paths: Vec<String>,
    },
    Visibility {
        path: String,
        hidden: bool,
    },
    Move {
        path: String,
        target: String,
        edge: Edge,
        neighbors: Vec<String>,
    },
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Edge {
    Before,
    After,
}

impl View {
    fn sync(&mut self, paths: Vec<String>) {
        let mut new: HashSet<_> = paths.iter().map(String::as_str).collect();
        let mut age = self
            .rows
            .iter()
            .filter_map(|row| row.missing)
            .max()
            .unwrap_or_default();
        for row in &mut self.rows {
            if new.remove(row.path.as_str()) {
                row.missing = None;
            } else if row.missing.is_none() {
                age = age.saturating_add(1);
                row.missing = Some(age);
            }
        }
        let mut missing: Vec<_> = self.rows.iter().filter_map(|row| row.missing).collect();
        if missing.len() > MAX_MISSING {
            missing.sort_unstable();
            let oldest = missing[missing.len() - MAX_MISSING];
            self.rows
                .retain(|row| row.missing.is_none_or(|when| when >= oldest));
        }
        // The order of enumeration can change. Only append new paths.
        for path in &paths {
            if new.remove(path.as_str()) {
                self.rows.push(Row {
                    path: path.clone(),
                    hidden: false,
                    missing: None,
                });
            }
        }
    }

    fn place(&mut self, path: &str, target: &str, edge: Edge, neighbors: &[String]) {
        let Some(index) = self
            .rows
            .iter()
            .position(|row| row.path == path && row.missing.is_none())
        else {
            return;
        };
        if path == target {
            return;
        }
        let row = self.rows.remove(index);
        // A replacement of most checkouts still needs only one pass.
        let live: HashMap<_, _> = self
            .rows
            .iter()
            .enumerate()
            .filter(|(_, row)| row.missing.is_none())
            .map(|(i, row)| (row.path.as_str(), i))
            .collect();
        let position = |anchor: &str, side: Edge| {
            live.get(anchor)
                .map(|i| i + usize::from(matches!(side, Edge::After)))
        };
        // A different window can refresh the project during a drag. Keep
        // the insertion gap that the user saw, with the nearest live row.
        let at = position(target, edge).or_else(|| {
            let gap = neighbors.iter().position(|p| p == target)?
                + usize::from(matches!(edge, Edge::After));
            let (left, right) = neighbors.split_at(gap);
            for i in 0..left.len().max(right.len()) {
                let after = || right.get(i).and_then(|p| position(p, Edge::Before));
                let before = || {
                    left.iter()
                        .rev()
                        .nth(i)
                        .and_then(|p| position(p, Edge::After))
                };
                let here = match edge {
                    Edge::Before => after().or_else(before),
                    Edge::After => before().or_else(after),
                };
                if here.is_some() {
                    return here;
                }
            }
            None
        });
        self.rows.insert(at.unwrap_or(index), row);
    }
}

pub(super) fn apply(views: &mut Vec<View>, value: serde_json::Value) -> Result<(), EngineError> {
    let changes: Vec<Change> = serde_json::from_value(value)
        .map_err(|e| EngineError::invalid(format!("Invalid Explorer change. {e}")))?;
    for Change {
        engine,
        workspace,
        repository,
        action,
    } in changes
    {
        let known = views.iter().position(|view| {
            view.engine == engine && view.workspace == workspace && view.repository == repository
        });
        let mut view = match known {
            Some(index) => views.remove(index),
            None if matches!(action, Action::Sync { .. }) => View {
                engine,
                workspace,
                repository,
                rows: Vec::new(),
            },
            // A late action on a forgotten workspace cannot recreate it.
            None => continue,
        };
        let original = view.rows.clone();
        match action {
            Action::Sync { paths } => view.sync(paths),
            Action::Visibility { path, hidden } => {
                if let Some(row) = view
                    .rows
                    .iter_mut()
                    .find(|row| row.path == path && row.missing.is_none())
                {
                    row.hidden = hidden;
                }
            }
            Action::Move {
                path,
                target,
                edge,
                neighbors,
            } => view.place(&path, &target, edge, &neighbors),
        }
        if view.rows == original {
            if let Some(index) = known {
                views.insert(index, view)
            }
        } else {
            views.push(view);
        }
    }
    bound(views);
    Ok(())
}

/// A settings file can also come from a version that used other limits.
pub(super) fn bound(views: &mut Vec<View>) {
    let mut rows = views.iter().map(|v| v.rows.len()).sum::<usize>();
    let mut discard = 0;
    while views.len() - discard > MAX_VIEWS || rows > MAX_ROWS {
        rows -= views[discard].rows.len();
        discard += 1;
    }
    views.drain(..discard);
}

#[cfg(test)]
mod tests;
