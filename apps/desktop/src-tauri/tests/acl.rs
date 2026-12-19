//! The commands of the app core and their permissions agree: each command
//! that `generate_handler!` registers has a permission in the app manifest of
//! `build.rs`, and the capability of its web UI allows it; each permission
//! and each allowed command is a registered command. A command that misses
//! one of them fails only at run time, with a denied call.

use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

fn source(path: &str) -> String {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(path);
    std::fs::read_to_string(&file).unwrap_or_else(|error| panic!("{}: {error}", file.display()))
}

/// The text between `start` and the next `end` after it.
fn between<'a>(text: &'a str, start: &str, end: &str) -> &'a str {
    let from = text.find(start).unwrap_or_else(|| panic!("no {start}")) + start.len();
    let to = text[from..]
        .find(end)
        .unwrap_or_else(|| panic!("no {end} after {start}"));
    &text[from..from + to]
}

/// The commands that `generate_handler!` registers in a source file, by
/// name, also those that only one system builds.
fn handlers(path: &str) -> BTreeSet<String> {
    let text = source(path);
    let start = text
        .find("generate_handler![")
        .unwrap_or_else(|| panic!("{path} registers no command"))
        + "generate_handler![".len();
    // The list ends at its bracket, after the brackets of its attributes.
    let mut depth = 1;
    let end = text[start..]
        .char_indices()
        .find(|&(_, char)| {
            match char {
                '[' => depth += 1,
                ']' => depth -= 1,
                _ => {}
            }
            depth == 0
        })
        .map(|(index, _)| start + index)
        .unwrap_or_else(|| panic!("{path}: the list of commands has no end"));
    text[start..end]
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with("#[") && !line.starts_with("//"))
        .map(|line| {
            let name = line.trim_end_matches(',').trim();
            name.rsplit("::").next().unwrap_or(name).to_owned()
        })
        .collect()
}

/// The commands of the app manifest in `build.rs`.
fn manifest() -> BTreeSet<String> {
    let text = source("build.rs");
    between(&text, ".commands(&[", "])")
        .split(',')
        .map(|item| item.trim().trim_matches('"').to_owned())
        .filter(|item| !item.is_empty())
        .collect()
}

/// The commands of the app that a capability file allows: each permission
/// `allow-<command>`, which has no plugin prefix.
fn allowed(path: &str) -> BTreeSet<String> {
    let capability: serde_json::Value =
        serde_json::from_str(&source(path)).unwrap_or_else(|error| panic!("{path}: {error}"));
    capability["permissions"]
        .as_array()
        .unwrap_or_else(|| panic!("{path} has no permissions"))
        .iter()
        .filter_map(|permission| {
            permission
                .as_str()
                .or_else(|| permission["identifier"].as_str())
        })
        .filter(|permission| !permission.contains(':'))
        .map(|permission| {
            permission
                .strip_prefix("allow-")
                .unwrap_or_else(|| panic!("{path}: {permission} is not an allow permission"))
                .replace('-', "_")
        })
        .collect()
}

fn missing(from: &BTreeSet<String>, to: &BTreeSet<String>) -> Vec<String> {
    from.difference(to).cloned().collect()
}

#[test]
fn each_command_has_a_permission_and_each_permission_a_command() {
    let desktop = handlers("src/desktop.rs");
    let android = handlers("src/android.rs");
    let registered: BTreeSet<String> = desktop.union(&android).cloned().collect();
    let manifest = manifest();
    assert_eq!(
        missing(&registered, &manifest),
        Vec::<String>::new(),
        "registered commands without a permission in build.rs"
    );
    assert_eq!(
        missing(&manifest, &registered),
        Vec::<String>::new(),
        "permissions in build.rs without a registered command"
    );
    for (capability, commands) in [
        ("capabilities/default.json", &desktop),
        ("capabilities/android.json", &android),
    ] {
        let allowed = allowed(capability);
        assert_eq!(
            missing(commands, &allowed),
            Vec::<String>::new(),
            "commands that {capability} does not allow"
        );
        assert_eq!(
            missing(&allowed, commands),
            Vec::<String>::new(),
            "{capability} allows commands that its app does not register"
        );
    }
    // A new capability file needs its place in this check.
    let files: BTreeSet<String> =
        std::fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
    assert_eq!(
        files,
        BTreeSet::from(["android.json".to_owned(), "default.json".to_owned()])
    );
}
