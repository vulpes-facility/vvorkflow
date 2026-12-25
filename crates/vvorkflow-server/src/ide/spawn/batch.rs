//! An agent program can be a Windows batch file, such as the `.cmd` file
//! that npm installs. The standard library then starts
//! `cmd.exe /e:ON /v:OFF /d /c ""<file>" <arguments>"`, with each argument
//! escaped for `cmd.exe`, which runs a line of at most 8191 characters
//! (`docs/architecture/limits.md`, "Agent launches").
use std::path::Path;

/// The longest line that `cmd.exe` runs, in UTF-16 units.
const LINE_LIMIT: usize = 8191;

/// The start of the line, before the quoted path of the file.
const START: &str = "cmd.exe /e:ON /v:OFF /d /c \"";

pub(super) fn is_batch(path: &str) -> bool {
    Path::new(path).extension().is_some_and(|extension| {
        extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat")
    })
}

/// The length of `arg` as the standard library escapes it for a batch file
/// (`append_bat_arg` in `library/std/src/sys/args/windows.rs`). The argument
/// is in quotes when it is empty, ends with `\`, or has a control character
/// or an ASCII character other than a letter, a digit and `#$*+-./:?@\_`.
/// A `"` doubles, with the backslashes before it, and `%` becomes
/// `%%cd:~,%`, so that `cmd.exe` expands no variable.
fn escaped_len(arg: &str) -> usize {
    const UNQUOTED: &str = r"#$*+-./:?@\_";
    let quoted = arg.is_empty()
        || arg.ends_with('\\')
        || arg.chars().any(|c| {
            c.is_control() || (c.is_ascii() && !c.is_ascii_alphanumeric() && !UNQUOTED.contains(c))
        });
    let mut length = 0;
    let mut backslashes = 0;
    for c in arg.chars() {
        if c == '\\' {
            backslashes += 1;
        } else {
            match c {
                '"' => length += backslashes + 1,
                '%' => length += "%%cd:~,".len(),
                _ => {}
            }
            backslashes = 0;
        }
        length += c.len_utf16();
    }
    if quoted {
        length += 2 + backslashes;
    }
    length
}

/// The length of the line of `cmd.exe` for the file `path` with `args`.
fn line_len(path: &str, args: &[String]) -> usize {
    let words: usize = args.iter().map(|arg| 1 + escaped_len(arg)).sum();
    START.len() + path.encode_utf16().count() + 2 + words + 1
}

/// Refuses, before a session or a record exists, the arguments that the
/// standard library or `cmd.exe` would not pass to the batch file `path`.
/// The message names no argument, so it never shows the first prompt.
pub(super) fn check(path: &str, args: &[String]) -> Result<(), String> {
    if args.iter().any(|arg| arg.contains(['\r', '\n'])) {
        return Err("Windows batch files cannot receive a line feed in a prompt. Use a single line or select a native program in Settings > Agents.".into());
    }
    let length = line_len(path, args);
    if length > LINE_LIMIT {
        // The name of the file, also for a path of Windows on another system.
        let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
        return Err(format!(
            "{name} is a Windows batch file, and cmd.exe runs a command line of at most {LINE_LIMIT} characters, but this launch needs {length}. Use a shorter first prompt, or select the native program of the agent, such as its .exe file, in Settings > Agents."
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_argument_has_the_length_of_its_escaped_form() {
        for (arg, escaped) in [
            ("abc", "abc"),
            ("", r#""""#),
            ("a b", r#""a b""#),
            ("50%", r#""50%%cd:~,%""#),
            (r#"a"b"#, r#""a""b""#),
            (r#"\""#, r#""\\""""#),
            (r"a\", r#""a\\""#),
            (r"C:\a\b", r"C:\a\b"),
            ("한글", "한글"),
            ("😀", "😀"),
            ("a\tb", "\"a\tb\""),
        ] {
            assert_eq!(escaped_len(arg), escaped.encode_utf16().count(), "{arg:?}");
        }
    }

    #[test]
    fn a_line_over_the_limit_of_cmd_is_refused_and_names_no_argument() {
        let path = r"C:\Users\me\AppData\Roaming\npm\codex.cmd";
        let fixed = START.len() + path.len() + 2 + " --".len() + " ".len() + 1;
        let fits = vec!["--".to_owned(), "a".repeat(LINE_LIMIT - fixed)];
        assert_eq!(line_len(path, &fits), LINE_LIMIT);
        assert!(check(path, &fits).is_ok());
        let long = vec!["--".to_owned(), "a".repeat(LINE_LIMIT - fixed + 1)];
        let error = check(path, &long).unwrap_err();
        assert!(error.starts_with("codex.cmd is a Windows batch file") && !error.contains("aaa"));
        // 1024 signs of percent are 1024 bytes and 8192 characters of a line.
        let percent = vec!["%".repeat(1024)];
        assert!(check(path, &percent).is_err());
        assert!(check(path, &["one\ntwo".to_owned()]).is_err());
        assert!(is_batch("x.CMD") && is_batch("x.bat") && !is_batch("x.exe") && !is_batch("cmd"));
    }

    /// `cmd.exe` runs the longest line that the check allows, and not one
    /// character more, through the standard library.
    #[cfg(windows)]
    #[test]
    fn cmd_runs_exactly_the_lines_that_the_check_allows() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("t.cmd");
        std::fs::write(&script, "@echo ran>\"%~dp0ran.txt\"\r\n").unwrap();
        let path = script.to_str().unwrap();
        let unit = "a \"b\" 50% \\\"q\\ 한글 ! & | ^ x\\\\\"\t";
        for (extra, runs) in [(0, true), (1, false)] {
            let mut prompt = String::new();
            let args = |prompt: &str| vec!["--".to_owned(), format!("{prompt}\\")];
            while line_len(path, &args(&(prompt.clone() + unit))) <= LINE_LIMIT {
                prompt.push_str(unit);
            }
            while line_len(path, &args(&prompt)) < LINE_LIMIT + extra {
                prompt.push('z');
            }
            let args = args(&prompt);
            assert_eq!(line_len(path, &args), LINE_LIMIT + extra);
            assert_eq!(check(path, &args).is_ok(), runs);
            let _ = std::fs::remove_file(dir.path().join("ran.txt"));
            let status = vvorkflow_engine::process::helper(path)
                .args(&args)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .unwrap();
            assert_eq!(dir.path().join("ran.txt").exists(), runs);
            assert_eq!(status.success(), runs);
        }
    }
}
