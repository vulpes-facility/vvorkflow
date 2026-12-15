use super::{ExternalTerminal, Found};
use std::path::{Path, PathBuf};
use std::process::Command;

pub(super) struct Launch {
    program: PathBuf,
    arguments: Vec<String>,
}
impl Launch {
    pub(super) fn command(&self, folder: &Path) -> Command {
        let mut command = Command::new(&self.program);
        command.args(&self.arguments).current_dir(folder);
        command
    }
}

/// Linux: the desktop files of the terminal emulators (category
/// `TerminalEmulator`) in the data folders of the XDG Base Directory
/// Specification. The default app is the one that `x-terminal-emulator`
/// leads to, where the system has that alternative.
pub(super) fn found() -> Vec<Found> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let data_home = std::env::var_os("XDG_DATA_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|home| home.join(".local/share")));
    let data_dirs = std::env::var("XDG_DATA_DIRS")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".to_owned());
    let folders = data_home
        .into_iter()
        .chain(data_dirs.split(':').map(PathBuf::from))
        .map(|folder| folder.join("applications"));
    let default = in_path("x-terminal-emulator").and_then(|path| std::fs::canonicalize(path).ok());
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
                .and_then(|text| desktop_entry(&text))
            else {
                continue;
            };
            let Some(program) = in_path(&entry.program).or_else(|| {
                Some(PathBuf::from(&entry.program))
                    .filter(|path| path.is_absolute() && path.is_file())
            }) else {
                continue;
            };
            let is_default = default.is_some() && std::fs::canonicalize(&program).ok() == default;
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

/// Reads the `[Desktop Entry]` group of a desktop file: an application in
/// the category `TerminalEmulator` that shows. The field codes of `Exec`,
/// such as `%U`, go away, because the app opens no file.
fn desktop_entry(text: &str) -> Option<DesktopEntry> {
    let mut group = false;
    let mut name = None;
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
            "Name" => name = Some(value.trim().to_owned()),
            "Exec" => exec = Some(value.trim().to_owned()),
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
    let mut words = exec?
        .split_whitespace()
        .filter(|word| !(word.len() == 2 && word.starts_with('%')))
        .map(|word| word.trim_matches('"').to_owned())
        .collect::<Vec<_>>()
        .into_iter();
    let program = words.next()?;
    Some(DesktopEntry {
        name: name?,
        program,
        arguments: words.collect(),
    })
}

/// The first file with this name in the folders of `PATH`.
fn in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|folder| folder.join(name))
        .find(|candidate| candidate.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_desktop_file_of_a_terminal_emulator_gives_its_program_without_field_codes() {
        let text = "[Desktop Entry]\nType=Application\nName=Console\nExec=kgx --new-window %U\nCategories=GNOME;GTK;System;TerminalEmulator;\n\n[Desktop Action new-window]\nName=New Window\nExec=kgx --tab\n";
        assert_eq!(
            desktop_entry(text),
            Some(DesktopEntry {
                name: "Console".to_owned(),
                program: "kgx".to_owned(),
                arguments: vec!["--new-window".to_owned()],
            })
        );
        let editor = "[Desktop Entry]\nType=Application\nName=Text\nExec=gedit %U\nCategories=Utility;TextEditor;\n";
        assert_eq!(desktop_entry(editor), None);
        let hidden = "[Desktop Entry]\nType=Application\nName=X\nExec=x\nCategories=TerminalEmulator;\nNoDisplay=true\n";
        assert_eq!(desktop_entry(hidden), None);
    }
}
