use super::{ExternalTerminal, Found};
use std::path::{Path, PathBuf};
use std::process::Command;

#[path = "exec.rs"]
mod exec;

pub(super) struct Launch {
    program: PathBuf,
    arguments: Vec<String>,
}
impl Launch {
    pub(super) fn command(&self, folder: &Path) -> Command {
        let mut command = vvorkflow_engine::process::visible(&self.program);
        command.args(&self.arguments).current_dir(folder);
        command
    }
}

/// Linux: the desktop files of the terminal emulators (category
/// `TerminalEmulator`) in the data folders of the XDG Base Directory
/// Specification. The default app is the one that `x-terminal-emulator`
/// leads to, where the system has that alternative.
pub(super) fn found() -> Vec<Found> {
    let data_dirs = std::env::var_os("XDG_DATA_DIRS")
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    let folders = dirs::data_dir()
        .into_iter()
        .chain(std::env::split_paths(&data_dirs))
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join("applications"));
    let real = |path: &Path| vvorkflow_engine::RealPath::resolve(path).ok();
    let default = in_path("x-terminal-emulator").and_then(|path| real(&path));
    let mut seen: Vec<String> = Vec::new();
    let mut found = Vec::new();
    for folder in folders {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        let mut files: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).collect();
        files.sort();
        for file in files {
            let Some(id) = file
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
            else {
                continue;
            };
            // A file of an earlier folder hides the file of the same name.
            if !id.ends_with(".desktop") || seen.contains(&id) {
                continue;
            }
            seen.push(id.clone());
            let Some(entry) = std::fs::read_to_string(&file)
                .ok()
                .and_then(|text| desktop_entry(&text, &file))
            else {
                continue;
            };
            let Some(program) = in_path(&entry.program) else {
                continue;
            };
            let is_default = default.is_some() && real(&program) == default;
            found.push(Found {
                terminal: ExternalTerminal {
                    id,
                    name: entry.name,
                    default: is_default,
                },
                launch: Launch {
                    program,
                    arguments: entry.arguments,
                },
            });
        }
    }
    found
}

/// The parts of a desktop file of a terminal emulator that start it.
#[derive(Debug, PartialEq, Eq)]
struct DesktopEntry {
    name: String,
    program: String,
    arguments: Vec<String>,
}

/// Reads the visible `TerminalEmulator` application from the main group.
/// No action group can replace its command.
fn desktop_entry(text: &str, file: &Path) -> Option<DesktopEntry> {
    let mut group = false;
    let mut name = None;
    let mut icon = "";
    let mut exec = None;
    let mut terminal = false;
    let mut application = false;
    let mut hidden = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            group = line == "[Desktop Entry]";
            continue;
        }
        if !group {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        match key.trim() {
            "Name" => name = Some(value.trim()),
            "Icon" => icon = value.trim(),
            "Exec" => exec = Some(value.trim()),
            "Type" => application = value.trim() == "Application",
            "Categories" => {
                terminal = value
                    .split(';')
                    .any(|category| category == "TerminalEmulator")
            }
            "NoDisplay" | "Hidden" => hidden |= value.trim() == "true",
            _ => {}
        }
    }
    if !(application && terminal) || hidden {
        return None;
    }
    let name = exec::value(name?)?;
    let (program, arguments) = exec::command(exec?, &name, icon, file)?;
    Some(DesktopEntry {
        name,
        program,
        arguments,
    })
}

/// An absolute executable path or the first match in an absolute folder
/// of `PATH`. The selected working folder cannot supply the executable.
fn in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    program_in(name, &path)
}

fn program_in(name: &str, path: &std::ffi::OsStr) -> Option<PathBuf> {
    let program = Path::new(name);
    if program.is_absolute() {
        return program.is_file().then(|| program.to_owned());
    }
    std::env::split_paths(path)
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join(name))
        .find(|candidate| candidate.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(exec: &str) -> Option<DesktopEntry> {
        desktop_entry(
            &format!(
                "[Desktop Entry]\nType=Application\nCategories=TerminalEmulator;\nName=My Console\nIcon=my-icon\nExec={exec}\n"
            ),
            Path::new("/opt/My Console/app.desktop"),
        )
    }

    #[test]
    fn the_desktop_entry_keeps_quoted_arguments_and_undoes_the_two_escape_layers() {
        let terminal =
            entry(r#""/opt/My Console/run" --title "a\sb" "" "a\\"b" "\\$value" "a\\\\b" %% %U"#)
                .unwrap();
        assert_eq!(terminal.program, "/opt/My Console/run");
        assert_eq!(
            terminal.arguments,
            ["--title", "a b", "", "a\"b", "$value", "a\\b", "%"]
        );
    }

    #[test]
    fn the_desktop_entry_expands_metadata_once_and_opens_no_files() {
        let terminal = entry("console %i --name=%c %d %F --literal=%%c %k").unwrap();
        assert_eq!(
            terminal.arguments,
            [
                "--icon",
                "my-icon",
                "--name=My Console",
                "--literal=%c",
                "/opt/My Console/app.desktop"
            ]
        );
    }

    #[test]
    fn a_malformed_command_is_never_run_in_part() {
        for exec in [
            r#""unfinished path"#,
            r#"console "unfinished"#,
            r#"console "one"two"#,
            r#"console "bad\\q""#,
            r#"console 'not shell quotes'"#,
            "console %X",
            "console %f %U",
            "console --files=%F",
            "bad=name --new",
            "console ;",
            "bin/console",
        ] {
            assert_eq!(entry(exec), None, "{exec}");
        }
    }

    #[test]
    fn only_absolute_search_folders_can_supply_the_program() {
        let folder = tempfile::tempdir().unwrap();
        let program = folder.path().join("Cargo.toml");
        std::fs::write(&program, "").unwrap();
        let search = std::env::join_paths([
            Path::new(""),
            Path::new("."),
            Path::new("bin"),
            folder.path(),
        ])
        .unwrap();
        assert_eq!(program_in("Cargo.toml", &search), Some(program.clone()));
        assert_eq!(
            program_in(program.to_str().unwrap(), std::ffi::OsStr::new("")),
            Some(program)
        );
    }

    #[test]
    fn a_desktop_file_of_a_terminal_emulator_gives_its_program_without_field_codes() {
        let file = Path::new("/usr/share/applications/console.desktop");
        let text = "[Desktop Entry]\nType=Application\nName=Console\nExec=kgx --new-window %U\nCategories=GNOME;GTK;System;TerminalEmulator;\n\n[Desktop Action new-window]\nName=New Window\nExec=kgx --tab\n";
        assert_eq!(
            desktop_entry(text, file),
            Some(DesktopEntry {
                name: "Console".to_owned(),
                program: "kgx".to_owned(),
                arguments: vec!["--new-window".to_owned()],
            })
        );
        let editor = "[Desktop Entry]\nType=Application\nName=Text\nExec=gedit %U\nCategories=Utility;TextEditor;\n";
        assert_eq!(desktop_entry(editor, file), None);
        let hidden = "[Desktop Entry]\nType=Application\nName=X\nExec=x\nCategories=TerminalEmulator;\nNoDisplay=true\n";
        assert_eq!(desktop_entry(hidden, file), None);
    }
}
