#![cfg(feature = "host")]

#[path = "../build_label.rs"]
mod build_label;

use build_label::{for_build, label};

#[test]
fn a_release_job_uses_the_tag_without_calling_git() {
    assert_eq!(
        for_build("1.2.3", Some("v1.2.3"), || panic!("unexpected Git lookup")),
        "1.2.3"
    );
    assert_eq!(for_build("1.2.3", None, || None), "1.2.3-dev");
}

#[test]
#[should_panic(expected = "The release tag must match the configured version")]
fn a_wrong_release_tag_stops_the_build() {
    for_build("1.2.3", Some("v1.2.4"), || None);
}

#[test]
fn the_next_minor_counts_commits_since_the_release_tag() {
    assert_eq!(
        label("0.17.0", Some("v0.17.0-12-ga1b2c3d")),
        "0.18.0-dev.12+a1b2c3d"
    );
    assert_eq!(
        label("1.3.9", Some("v1.3.8-1-g12345678")),
        "1.4.0-dev.1+12345678"
    );
}

#[test]
fn a_release_matches_its_tag_and_a_source_archive_has_no_commit() {
    assert_eq!(label("1.2.3", Some("v1.2.3-0-g123abcd")), "1.2.3");
    for description in [
        None,
        Some("v1.2.4-0-g123abcd"),
        Some("v1.2.3-1-ginvalid"),
        Some("bad tag"),
    ] {
        assert_eq!(label("1.2.3", description), "1.2.3-dev");
    }
}

#[test]
fn the_command_displays_the_label_but_the_endpoint_uses_the_configured_release() {
    let version = include_str!("../../../apps/desktop/src-tauri/tauri.conf.json");
    let config: serde_json::Value = serde_json::from_str(version).unwrap();
    let release = config["version"].as_str().unwrap();
    assert_eq!(vvorkflow_server::ENGINE_VERSION, release);
    let endpoint = vvorkflow_server::Endpoint::in_folder(std::path::PathBuf::new());
    let suffix = if cfg!(debug_assertions) {
        format!("-d{}", vvorkflow_protocol::PROTOCOL_VERSION)
    } else {
        String::new()
    };
    assert_eq!(endpoint.name(), format!("engine-{release}{suffix}"));
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"))
        .arg("--version")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap().trim(),
        format!("vvorkflow-server {}", vvorkflow_server::BUILD_LABEL)
    );
}
