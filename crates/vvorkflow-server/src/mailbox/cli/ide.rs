//! `vv ide`: the IDE actions of an agent (`crate::ide::commands`). The CLI
//! reads the path forms of the links of a terminal (absolute and relative
//! paths, file URLs, and a line and a column after the path), and sends each
//! command with the processes of its terminal to the local endpoint.
use super::*;
use crate::agent_tools::launch::{MAX_PROMPT_BYTES, check_prompt};
use crate::ide::commands::IdeCommand;
use std::io::Read;
use std::path::{Path, PathBuf};

pub(super) const HELP: &str = "ide      IDE actions in this workspace
    terminals                                   List the terminals of this workspace
    agents                                      List the agents, and what you may launch
    open <path> [--line N] [--col N] [--diff]   Open a file or its diff in a background tab
    launch <claude|codex|agy|shell> [options]   Launch a terminal that the owner allows";

pub(super) const NOTES: &str = "Only an agent in its own workspace terminal can use vv ide, and only in the open worktrees of its workspace.
open takes an absolute or relative path, a file URL, or path:line[:col]. --diff needs a worktree in Git.
launch options: --worktree <path> --profile <shell profile> --model <id> --effort <level>.
claude, codex and agy require --prompt <text> or --prompt - to read stdin. A shell takes no prompt.
Use 1 to 4096 UTF-8 bytes. Only tab and line feed are allowed controls. Windows batch files cannot take a line feed.
The owner sets what agents may launch in Settings. A launched terminal launches nothing.
The first prompt is a program argument. Use vv dm or rooms for later instructions. vv ide never types into a terminal.";

/// A positive number of a line or a column.
fn number(text: &str) -> Result<u32, String> {
    text.parse::<u32>()
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(|| format!("{text:?} is not a line or column number from 1."))
}

/// The bytes of `%XX` escapes in the path of a URL.
fn decoded(text: &str) -> Result<String, String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = text
                .get(index + 1..index + 3)
                .and_then(|hex| u8::from_str_radix(hex, 16).ok())
                .ok_or("The file URL has a bad % escape.")?;
            out.push(hex);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "The file URL is not UTF-8.".into())
}

/// A line and a column at the end of `text`: `:12`, `:12:4`, `(12)` or
/// `(12, 4)`, and the text before them.
fn place(text: &str) -> Option<(&str, u32, Option<u32>)> {
    if let Some(open) = text
        .strip_suffix(')')
        .and_then(|t| t.rfind('(').map(|i| (i, t)))
    {
        let (index, inner) = open;
        let mut parts = inner[index + 1..].split(',').map(str::trim);
        let line = number(parts.next()?).ok()?;
        let column = parts.next().map(number).transpose().ok()?;
        return (parts.next().is_none() && index > 0).then(|| (&text[..index], line, column));
    }
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (head, last) = text.rsplit_once(':')?;
    if !digits(last) {
        return None;
    }
    match head.rsplit_once(':') {
        Some((path, line)) if digits(line) && !path.is_empty() => {
            Some((path, number(line).ok()?, Some(number(last).ok()?)))
        }
        // `C:12` is a drive and a path, not a line.
        _ if head.len() > 1 || !head.bytes().all(|b| b.is_ascii_alphabetic()) => {
            Some((head, number(last).ok()?, None))
        }
        _ => None,
    }
}

/// The file of a file URL, and a line and a column in its fragment
/// (`#L12`, `#L12C4`) or after its path.
fn file_url(url: &str) -> Result<(String, Option<u32>, Option<u32>), String> {
    let rest = url.strip_prefix("file://").ok_or("Not a file URL.")?;
    let (rest, fragment) = rest.split_once('#').unwrap_or((rest, ""));
    // The program runs on this computer, so the host does not change the
    // path.
    let start = rest.find('/').ok_or("The file URL has no path.")?;
    let mut path = decoded(&rest[start..])?;
    let bytes = path.as_bytes();
    if bytes.len() > 2 && bytes[1].is_ascii_alphabetic() && bytes[2] == b':' {
        path.remove(0);
    }
    let fragment = fragment.trim_start_matches(['L', 'l']);
    if !fragment.is_empty() {
        let (line, column) = fragment
            .split_once(['C', 'c', ':', ','])
            .map_or((fragment, None), |(line, column)| (line, Some(column)));
        let column = column.map(number).transpose()?;
        return Ok((path, Some(number(line)?), column));
    }
    match place(&path) {
        Some((file, line, column)) => Ok((file.to_owned(), Some(line), column)),
        None => Ok((path, None, None)),
    }
}

/// The absolute path, the line and the column of the `open` target `text`
/// for a caller in `folder`.
fn target(text: &str, folder: &Path) -> Result<(PathBuf, Option<u32>, Option<u32>), String> {
    let (path, line, column) = if text.starts_with("file://") {
        file_url(text)?
    } else if folder.join(text).exists() {
        (text.to_owned(), None, None)
    } else {
        match place(text) {
            Some((path, line, column)) => (path.to_owned(), Some(line), column),
            None => (text.to_owned(), None, None),
        }
    };
    if path.is_empty() || path == "/" {
        return Err("Name a file to open.".into());
    }
    // The separators of the system, also for the path of a file URL.
    Ok((folder.join(path).components().collect(), line, column))
}

pub(super) fn parse(args: &[&str], folder: &Path) -> Result<IdeCommand, String> {
    parse_with_input(args, folder, std::io::stdin())
}

fn parse_with_input(args: &[&str], folder: &Path, stdin: impl Read) -> Result<IdeCommand, String> {
    let usage = || format!("vv {HELP}");
    match args {
        ["terminals"] => Ok(IdeCommand::Terminals),
        ["agents"] => Ok(IdeCommand::Agents),
        ["open", path, flags @ ..] => {
            let (path, mut line, mut column) = target(path, folder)?;
            let mut diff = false;
            let mut flags = flags.iter();
            while let Some(flag) = flags.next() {
                match *flag {
                    "--diff" if !diff => diff = true,
                    "--line" => line = Some(number(flags.next().ok_or_else(usage)?)?),
                    "--col" => column = Some(number(flags.next().ok_or_else(usage)?)?),
                    _ => return Err(usage()),
                }
            }
            let path = path.to_str().ok_or("The path is not UTF-8.")?.to_owned();
            Ok(IdeCommand::Open {
                path,
                line,
                column,
                diff,
            })
        }
        ["launch", profile, flags @ ..] => {
            if !matches!(*profile, "claude" | "codex" | "agy" | "shell") {
                return Err(usage());
            }
            let (mut worktree, mut shell, mut model, mut effort) = (None, None, None, None);
            let mut prompt = None;
            for pair in flags.chunks(2) {
                let slot = match pair {
                    ["--worktree", _] => &mut worktree,
                    ["--profile", _] => &mut shell,
                    ["--model", _] => &mut model,
                    ["--effort", _] => &mut effort,
                    ["--prompt", _] => &mut prompt,
                    ["--prompt"] => {
                        return Err("Use --prompt <text> or --prompt - to read stdin.".into());
                    }
                    _ => return Err(usage()),
                };
                if slot.replace(pair[1].to_owned()).is_some() {
                    return Err(usage());
                }
            }
            // Reject shell prompts and duplicate flags before waiting for input.
            if *profile != "shell" && prompt.as_deref() == Some("-") {
                let mut bytes = Vec::new();
                stdin
                    .take((MAX_PROMPT_BYTES + 1) as u64)
                    .read_to_end(&mut bytes)
                    .map_err(|error| format!("Could not read the first prompt: {error}"))?;
                if bytes.len() > MAX_PROMPT_BYTES {
                    return Err("The first prompt exceeds 4096 UTF-8 bytes.".into());
                }
                prompt =
                    Some(String::from_utf8(bytes).map_err(|_| "The first prompt is not UTF-8.")?);
            }
            check_prompt(profile, prompt.as_deref())?;
            let worktree = worktree
                .map(|path| folder.join(path).to_str().map(str::to_owned))
                .map(|path| path.ok_or("The worktree path is not UTF-8."))
                .transpose()?;
            Ok(IdeCommand::Launch {
                profile: (*profile).to_owned(),
                worktree,
                shell,
                model,
                effort,
                prompt,
            })
        }
        _ => Err(usage()),
    }
}

/// Runs a `vv ide` command and prints its JSON.
pub(super) async fn run(binding: Option<(Agent, Uuid)>, args: &[&str]) -> Result<(), String> {
    let folder = std::env::current_dir().map_err(error)?;
    let command = parse(args, &folder)?;
    let mut ws = hooks::call_ide(binding, command).await?;
    match read(&mut ws).await? {
        Response::Data(value) => {
            println!("{value}");
            Ok(())
        }
        _ => Err("Unexpected mailbox response.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_path_forms_of_a_terminal_link_name_a_file_and_a_place() {
        let folder = if cfg!(windows) {
            Path::new(r"C:\code")
        } else {
            Path::new("/code")
        };
        let open = |args: &[&str]| parse(args, folder).unwrap();
        let file = |path: &str, line, column| IdeCommand::Open {
            path: folder
                .join(path)
                .components()
                .collect::<PathBuf>()
                .to_str()
                .unwrap()
                .to_owned(),
            line,
            column,
            diff: false,
        };
        assert_eq!(open(&["open", "src/a.rs"]), file("src/a.rs", None, None));
        assert_eq!(
            open(&["open", "src/a.rs:12"]),
            file("src/a.rs", Some(12), None)
        );
        assert_eq!(
            open(&["open", "src/a.rs:12:4"]),
            file("src/a.rs", Some(12), Some(4))
        );
        assert_eq!(
            open(&["open", "src/a.rs(12, 4)"]),
            file("src/a.rs", Some(12), Some(4))
        );
        assert_eq!(
            open(&["open", "src/a.rs:12", "--line", "3", "--col", "2"]),
            file("src/a.rs", Some(3), Some(2))
        );
        let url = if cfg!(windows) {
            "file:///C:/code/my%20file.rs#L7C2"
        } else {
            "file:///code/my%20file.rs#L7C2"
        };
        assert_eq!(open(&["open", url]), file("my file.rs", Some(7), Some(2)));
        assert!(matches!(
            open(&["open", "a.rs", "--diff"]),
            IdeCommand::Open { diff: true, .. }
        ));
        for bad in [
            &["open", "a.rs", "--line", "0"][..],
            &["open", "a.rs", "--line"],
            &["open", "a.rs", "--diff", "--diff"],
            &["open", "file:///"],
            &["open", "file:///a%zz"],
        ] {
            assert!(parse(bad, folder).is_err(), "{bad:?}");
        }
        assert_eq!(place("C:12"), None);
        assert_eq!(place(r"C:\a.rs:3"), Some((r"C:\a.rs", 3, None)));
    }

    #[test]
    fn a_first_prompt_is_one_utf8_argument_or_a_bounded_read_of_stdin() {
        let folder = Path::new(".");
        let flags = ["launch", "claude", "--prompt", "-"];
        let prompt = "한글\t\"100%\" ! & | < > ^ ( )\nline two\n";
        let input = parse_with_input(&flags, folder, prompt.as_bytes()).unwrap();
        assert_eq!(
            input,
            parse(&["launch", "claude", "--prompt", prompt], folder).unwrap()
        );
        let IdeCommand::Launch { prompt: actual, .. } = input else {
            panic!()
        };
        assert_eq!(actual.as_deref(), Some(prompt));
        let limit = "é".repeat(MAX_PROMPT_BYTES / 2);
        assert!(parse_with_input(&flags, folder, limit.as_bytes()).is_ok());
        let mut long = std::io::Cursor::new(vec![b'a'; MAX_PROMPT_BYTES * 2]);
        assert!(
            parse_with_input(&flags, folder, &mut long)
                .unwrap_err()
                .contains("4096")
        );
        assert_eq!(long.position(), (MAX_PROMPT_BYTES + 1) as u64);
        for bytes in [b"".as_slice(), b"\xff", b"one\0two", b"\x1b", b"\r\n"] {
            assert!(parse_with_input(&flags, folder, bytes).is_err());
        }
    }

    #[test]
    fn a_bad_launch_does_not_wait_for_stdin() {
        let folder = Path::new(".");
        let mut data = std::io::Cursor::new(b"input");
        for command in [
            &["launch", "claude"][..],
            &["launch", "codex"],
            &["launch", "agy", "--prompt"],
            &["launch", "agy", "--prompt", "-", "--prompt", "again"],
            &["launch", "shell", "--prompt", "-"],
        ] {
            assert!(parse_with_input(command, folder, &mut data).is_err());
            assert_eq!(data.position(), 0);
        }
        assert!(parse(&["launch", "shell"], folder).is_ok());
    }

    #[test]
    fn a_launch_names_one_profile_and_each_option_once() {
        let folder = Path::new(if cfg!(windows) { r"C:\code" } else { "/code" });
        assert_eq!(
            parse(
                &[
                    "launch",
                    "codex",
                    "--model",
                    "gpt-5.5",
                    "--effort",
                    "high",
                    "--prompt",
                    "Read the guide"
                ],
                folder
            )
            .unwrap(),
            IdeCommand::Launch {
                profile: "codex".into(),
                worktree: None,
                shell: None,
                model: Some("gpt-5.5".into()),
                effort: Some("high".into()),
                prompt: Some("Read the guide".into()),
            }
        );
        assert!(parse(&["launch", "vim"], folder).is_err());
        assert!(parse(&["launch", "shell", "--profile"], folder).is_err());
        assert!(parse(&["launch", "shell", "--model", "a", "--model", "b"], folder).is_err());
        assert_eq!(
            parse(&["terminals"], folder).unwrap(),
            IdeCommand::Terminals
        );
        assert!(parse(&["close", "s1"], folder).is_err());
    }
}
