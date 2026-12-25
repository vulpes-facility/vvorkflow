//! The Desktop Entry Specification, sections 4 and 7. Decode the string
//! value first, then undo argument quoting and expand field codes once.
//! The resulting words go directly to the executable, without a shell.

use std::path::Path;

pub(super) fn value(raw: &str) -> Option<String> {
    let mut chars = raw.chars();
    let mut text = String::new();
    while let Some(c) = chars.next() {
        text.push(match c {
            '\0' => return None,
            '\\' => match chars.next()? {
                's' => ' ',
                'n' => '\n',
                't' => '\t',
                'r' => '\r',
                '\\' => '\\',
                _ => return None,
            },
            _ => c,
        });
    }
    Some(text)
}

/// An argument must be quoted in full. Leave the rest of the line for the
/// next argument. A quoted empty argument is still an argument.
fn argument(text: &str) -> Option<(String, &str)> {
    let Some(quoted) = text.strip_prefix('"') else {
        let (word, rest) = text.split_once(' ').unwrap_or((text, ""));
        if word.contains([
            '\t', '\n', '\r', '"', '\'', '\\', '>', '<', '~', '|', '&', ';', '$', '*', '?', '#',
            '(', ')', '`',
        ]) {
            return None;
        }
        return Some((word.to_owned(), rest));
    };
    let mut chars = quoted.chars();
    let mut word = String::new();
    loop {
        word.push(match chars.next()? {
            '"' => {
                let rest = chars.as_str();
                return (rest.is_empty() || rest.starts_with(' ')).then_some((word, rest));
            }
            '\\' => match chars.next()? {
                c @ ('"' | '`' | '$' | '\\') => c,
                _ => return None,
            },
            '`' | '$' => return None,
            c => c,
        });
    }
}

pub(super) fn command(
    raw: &str,
    name: &str,
    icon: &str,
    file: &Path,
) -> Option<(String, Vec<String>)> {
    let text = value(raw)?;
    let (program, mut rest) = argument(text.trim_start_matches(' '))?;
    if program.is_empty()
        || program.contains('=')
        || (program.contains('/') && !Path::new(&program).is_absolute())
        || program.replace("%%", "").contains('%')
    {
        return None;
    }
    let mut arguments = Vec::new();
    let mut file_code = false;
    loop {
        rest = rest.trim_start_matches(' ');
        if rest.is_empty() {
            break;
        }
        let quoted = rest.starts_with('"');
        let (word, tail) = argument(rest)?;
        rest = tail;
        if !quoted && word == "%i" {
            if !icon.is_empty() {
                arguments.extend(["--icon".to_owned(), value(icon)?]);
            }
            continue;
        }
        let mut expanded = String::new();
        let mut chars = word.chars();
        while let Some(c) = chars.next() {
            if c != '%' {
                expanded.push(c);
                continue;
            }
            match chars.next()? {
                '%' => expanded.push('%'),
                _ if quoted => return None,
                'c' => expanded.push_str(name),
                'k' => expanded.push_str(file.to_str()?),
                // The terminal opens a working folder and receives no files.
                'F' | 'U' if word.len() != 2 => return None,
                'f' | 'F' | 'u' | 'U' if !file_code => file_code = true,
                'd' | 'D' | 'n' | 'N' | 'v' | 'm' => {}
                _ => return None,
            }
        }
        if !expanded.is_empty() || quoted {
            arguments.push(expanded);
        }
    }
    Some((program.replace("%%", "%"), arguments))
}
