//! What the tray shows and does for the local engines, with no Tauri and no
//! engine (`docs/architecture/workbench.md`, "Tray"), so that each rule has a
//! test.

/// A local engine, as the tray shows it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Engine {
    /// The release, or none for an engine from before the names with a
    /// version.
    pub version: Option<String>,
    /// Whether it takes new connections, when its status tells.
    pub primary: Option<bool>,
    /// Its terminal sessions, when its status tells.
    pub sessions: Option<usize>,
}

/// The tray of the running engines: its tooltip and the rows of its menu.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Menu {
    pub tooltip: String,
    /// The first row, which opens a window.
    pub open: &'static str,
    /// A row for each engine, which only tells.
    pub engines: Vec<String>,
    /// The row that stops the engines, after a question when they have
    /// sessions.
    pub stop: &'static str,
}

/// The tray for `engines` while `windows` windows are open, or none: the
/// tray shows only while a local engine runs.
pub fn menu(app: &str, engines: &[Engine], windows: usize) -> Option<Menu> {
    let several = engines.len() > 1;
    let rows: Vec<String> = engines.iter().map(|engine| row(engine, several)).collect();
    let tooltip = match rows.as_slice() {
        [] => return None,
        [one] => format!("{app} · {one}"),
        _ => {
            let mut text = format!("{app} · {}", counted(engines.len(), "engine"));
            if let Some(sessions) = engines.iter().map(|engine| engine.sessions).sum() {
                text += &format!(" · {}", counted(sessions, "session"));
            }
            text
        }
    };
    Some(Menu {
        tooltip,
        open: if windows > 0 {
            "New window"
        } else {
            "Open window"
        },
        engines: rows,
        stop: if several {
            "Stop all engines…"
        } else {
            "Stop engine…"
        },
    })
}

fn row(engine: &Engine, several: bool) -> String {
    let mut text = match &engine.version {
        Some(version) => format!("Engine v{version}"),
        None => "Engine of an earlier release".to_owned(),
    };
    if several && let Some(primary) = engine.primary {
        text += if primary { " (primary)" } else { " (earlier)" };
    }
    if let Some(sessions) = engine.sessions {
        text += &format!(" · {}", counted(sessions, "session"));
    }
    text
}

fn counted(count: usize, noun: &str) -> String {
    if count == 1 {
        format!("1 {noun}")
    } else {
        format!("{count} {noun}s")
    }
}

/// The question before a stop that ends sessions.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Question {
    pub title: &'static str,
    pub message: String,
    /// The label of the button that stops.
    pub confirm: &'static str,
}

/// The question before the stop of engines with `sessions` each, or none
/// when they have no session: then the stop asks nothing, and ends nothing.
pub fn question(sessions: &[usize]) -> Option<Question> {
    let total: usize = sessions.iter().sum();
    if total == 0 {
        return None;
    }
    let ended = counted(total, "terminal session");
    Some(if sessions.len() > 1 {
        Question {
            title: "Stop all engines",
            message: format!("The engines have {ended}. Stopping them ends each session."),
            confirm: "Stop all engines",
        }
    } else {
        Question {
            title: "Stop engine",
            message: format!("The engine has {ended}. Stopping it ends each session."),
            confirm: "Stop engine",
        }
    })
}

/// Whether the app stays when the system asks it to exit: only when the
/// last window closed (`code` none), not for Quit or a restart, while a
/// local engine runs, so that its tray stays.
pub fn stays(code: Option<i32>, running: bool, quitting: bool) -> bool {
    code.is_none() && running && !quitting
}

/// Whether the app that stayed for its tray ends: when no local engine runs
/// and no window is open.
pub fn ends(stayed: bool, running: bool, windows: usize) -> bool {
    stayed && !running && windows == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn engine(version: &str, primary: Option<bool>, sessions: Option<usize>) -> Engine {
        Engine {
            version: Some(version.into()),
            primary,
            sessions,
        }
    }

    #[test]
    fn no_running_engine_hides_the_tray() {
        assert_eq!(menu("vvorkflow", &[], 0), None);
        assert_eq!(menu("vvorkflow", &[], 2), None);
    }

    #[test]
    fn one_engine_shows_its_release_and_its_sessions() {
        let menu = menu("vvorkflow", &[engine("0.9.0", Some(true), Some(2))], 0).unwrap();
        assert_eq!(
            menu,
            Menu {
                tooltip: "vvorkflow · Engine v0.9.0 · 2 sessions".into(),
                open: "Open window",
                engines: vec!["Engine v0.9.0 · 2 sessions".into()],
                stop: "Stop engine…",
            }
        );
        let single = super::menu("vvorkflow", &[engine("0.9.0", Some(true), Some(1))], 1);
        assert_eq!(single.unwrap().engines, ["Engine v0.9.0 · 1 session"]);
    }

    #[test]
    fn an_open_window_makes_the_first_row_a_new_window() {
        let engines = [engine("0.9.0", Some(true), Some(0))];
        assert_eq!(menu("vvorkflow", &engines, 1).unwrap().open, "New window");
        assert_eq!(menu("vvorkflow", &engines, 0).unwrap().open, "Open window");
    }

    #[test]
    fn several_engines_tell_the_primary_and_stop_all() {
        let engines = [
            engine("0.9.0", Some(true), Some(1)),
            engine("0.8.0", Some(false), Some(2)),
            // An engine of a release before the status files.
            engine("0.7.0", None, None),
            Engine {
                version: None,
                primary: None,
                sessions: None,
            },
        ];
        let menu = menu("vvorkflow", &engines, 0).unwrap();
        assert_eq!(
            menu.engines,
            [
                "Engine v0.9.0 (primary) · 1 session",
                "Engine v0.8.0 (earlier) · 2 sessions",
                "Engine v0.7.0",
                "Engine of an earlier release",
            ]
        );
        assert_eq!(menu.stop, "Stop all engines…");
        // The sessions of an engine with no status are not known.
        assert_eq!(menu.tooltip, "vvorkflow · 4 engines");
        let known = super::menu("vvorkflow", &engines[..2], 0).unwrap();
        assert_eq!(known.tooltip, "vvorkflow · 2 engines · 3 sessions");
    }

    #[test]
    fn a_stop_asks_only_before_it_ends_sessions() {
        assert_eq!(question(&[0]), None);
        assert_eq!(question(&[0, 0]), None);
        assert_eq!(
            question(&[1]),
            Some(Question {
                title: "Stop engine",
                message: "The engine has 1 terminal session. Stopping it ends each session.".into(),
                confirm: "Stop engine",
            })
        );
        let all = question(&[2, 0, 1]).unwrap();
        assert_eq!(
            all.message,
            "The engines have 3 terminal sessions. Stopping them ends each session."
        );
        assert_eq!(all.confirm, "Stop all engines");
    }

    #[test]
    fn the_app_stays_for_its_tray_only_when_the_last_window_closes() {
        assert!(stays(None, true, false));
        // No engine runs: the app ends as before.
        assert!(!stays(None, false, false));
        // Quit and File > Exit.
        assert!(!stays(None, true, true));
        // An exit of the app itself, such as the restart of an update.
        assert!(!stays(Some(0), true, false));
        assert!(!stays(Some(tauri::RESTART_EXIT_CODE), true, false));
    }

    #[test]
    fn the_app_that_stayed_ends_when_its_engines_stop_with_no_window() {
        assert!(ends(true, false, 0));
        assert!(!ends(true, true, 0));
        assert!(!ends(true, false, 1));
        // An app that never stayed, such as at its start, does not end.
        assert!(!ends(false, false, 0));
    }
}
