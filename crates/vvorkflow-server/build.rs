//! Gives the crate the version of the release of vvorkflow, which names the
//! endpoint of the engine (`docs/architecture.md`, "Engine versions").
//!
//! release-please writes the version of each release to the configuration of
//! Tauri, so the engine process and the app core, which both build this
//! crate, read the same version. Outside the repository, the version of this
//! crate takes its place.

use std::path::Path;

mod build_label;

/// Cargo can reuse a build after a commit that changed no Rust files.
/// Watch the worktree HEAD, its branch and the shared tag references.
fn describe(root: &Path) -> Option<String> {
    if !root.join(".git").exists() {
        return None;
    }
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .current_dir(root)
            .args(args)
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        Some(String::from_utf8(output.stdout).ok()?.trim().to_owned())
    };
    let branch = git(&["symbolic-ref", "-q", "HEAD"]);
    for name in ["HEAD", "refs/tags", "packed-refs", "shallow"]
        .into_iter()
        .chain(branch.as_deref())
    {
        let path = git(&["rev-parse", "--git-path", name])?;
        let path = root.join(path);
        if path.exists() {
            println!("cargo:rerun-if-changed={}", path.display());
        } else if Some(name) == branch.as_deref() {
            // The next commit can create a loose ref for a packed branch.
            println!(
                "cargo:rerun-if-changed={}",
                root.join(git(&["rev-parse", "--git-path", "refs/heads"])?)
                    .display()
            );
        }
    }
    git(&[
        "describe",
        "--long",
        "--tags",
        "--abbrev=7",
        "--match",
        "v[0-9]*.[0-9]*.[0-9]*",
        "--exclude",
        "v*-*",
        "--exclude",
        "v*+*",
    ])
}

fn main() {
    let config =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../apps/desktop/src-tauri/tauri.conf.json");
    println!("cargo:rerun-if-changed={}", config.display());
    let version = std::fs::read_to_string(&config)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|config| config["version"].as_str().map(str::to_owned))
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_owned());
    semver::Version::parse(&version).expect("The engine release must be a semantic version");
    // The version is part of a file name in the folder of the endpoint.
    assert!(
        !version.is_empty()
            && version.len() <= 20
            && version
                .chars()
                .all(|char| char.is_ascii_alphanumeric() || matches!(char, '.' | '-' | '+')),
        "the version {version:?} is not a plain name"
    );
    println!("cargo:rustc-env=VVORKFLOW_ENGINE_VERSION={version}");
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    println!("cargo:rerun-if-env-changed=VVORKFLOW_RELEASE_TAG");
    let tag = std::env::var("VVORKFLOW_RELEASE_TAG").ok();
    let label = build_label::for_build(&version, tag.as_deref(), || describe(&root));
    println!("cargo:rustc-env=VVORKFLOW_BUILD_LABEL={label}");
    if std::env::var_os("CARGO_FEATURE_HOST").is_some() {
        println!("cargo:rerun-if-changed=mail");
        let read = |name: &str| -> serde_json::Value {
            serde_json::from_slice(&std::fs::read(format!("mail/{name}.json")).unwrap()).unwrap()
        };
        let release = read("compatibility");
        let plugin = release["version"].as_str().unwrap();
        let parsed = semver::Version::parse(plugin).unwrap();
        assert!(parsed.pre.is_empty() && parsed.build.is_empty());
        for agent in ["claude", "codex", "antigravity"] {
            let manifest = read(agent);
            assert_eq!(manifest["name"], "vpager");
            assert_eq!(manifest["version"], plugin);
        }
        println!("cargo:rustc-env=VVORKFLOW_MAIL_VERSION={plugin}");
    }
}
