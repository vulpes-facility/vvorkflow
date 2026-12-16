//! Simulate only the vendor CLI, with a private profile, no network and no
//! real agent account. The engine runs its regular plugin terminal command.
#![cfg(unix)]

use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    process::{Command, Stdio},
};

#[test]
fn one_terminal_rejects_invalid_selections_and_reports_each_failed_agent() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    for name in ["claude", "codex", "agy"] {
        let path = home.join(name);
        fs::write(
            &path,
            format!("#!/bin/sh\necho {name} >> \"$HOME/log\"\nexit 1\n"),
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let run = |input: &[u8]| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"))
            .args(["--mail-plugin", "setup/claude,codex"])
            .env("HOME", home)
            .env("CLAUDE_CONFIG_DIR", home.join(".claude"))
            .env("CODEX_HOME", home.join(".codex"))
            .env("PATH", home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(input).unwrap();
        child.wait_with_output().unwrap()
    };
    let cancel = run(b"1 3\n0\n1 1\n\n");
    assert!(cancel.status.success());
    assert!(String::from_utf8_lossy(&cancel.stdout).contains("cancelled"));
    assert!(!home.join("log").exists());

    let all = run(b"all\n");
    assert!(!all.status.success());
    assert_eq!(
        fs::read_to_string(home.join("log")).unwrap(),
        "claude\ncodex\n"
    );
    assert!(String::from_utf8_lossy(&all.stderr).contains("claude, codex"));
}

const CONFIG: &str = r#"[plugins."vwiki@vulpes"]
enabled = true
[plugins."vvorkflow-mail@vvorkflow"]
enabled = true # previous
"#;
const NEW: &str = r#"[plugins."vvorkflow-mail@vulpes"]
enabled = true
"#;

const CODEX: &str = r#"#!/bin/sh
set -eu
test -z "${VVORKFLOW_MAILBOX_KEY:-}"
test -z "${VVORKFLOW_CLI:-}"
test -z "${VVORKFLOW_AGENT_TOKEN:-}"
config="$CODEX_HOME/config.toml"
if test "$HOME" = "$REAL_USER"; then echo "$*" >> "$REAL_USER/log"; fi
case "$*" in
  "plugin marketplace list --json")
    if test -e "$CODEX_HOME/market"; then
      echo '{"marketplaces":[{"name":"vulpes","marketplaceSource":{"sourceType":"git","source":"https://github.com/vulpes-facility/claude-plugins.git"}}]}'
    elif test "$CASE" = collision; then
      echo '{"marketplaces":[{"name":"vulpes","marketplaceSource":{"sourceType":"git","source":"https://example.org/other.git"}}]}'
    else echo '{"marketplaces":[]}'; fi ;;
  "plugin marketplace add vulpes-facility/claude-plugins") : > "$CODEX_HOME/market" ;;
  "plugin list --marketplace vulpes --available --json")
    if test "$HOME" = "$REAL_USER" && test "$CASE" = stale; then
      echo '{"installed":[],"available":[]}'
      exit 0
    fi
    echo '{"installed":[],"available":[{"name":"vvorkflow-mail","marketplaceName":"vulpes","pluginId":"vvorkflow-mail@vulpes","source":{"source":"git-subdir","url":"https://github.com/vulpes-facility/vvorkflow.git","path":"plugins/vvorkflow-mail"}}]}' ;;
  "plugin list --json")
    printf '{"installed":['
    sep=''
    if test -f "$config" && grep -q '@vvorkflow' "$config"; then
      active=false
      if grep -q 'true # previous' "$config"; then active=true; fi
      printf '{"pluginId":"vvorkflow-mail@vvorkflow","version":"1.0.0","enabled":%s}' "$active"
      sep=,
    fi
    if test -f "$config" && grep -q 'vvorkflow-mail@vulpes' "$config"; then
      printf '%s{"pluginId":"vvorkflow-mail@vulpes","version":"%s","enabled":true}' "$sep" "$CANDIDATE"
    fi
    echo ']}' ;;
  "plugin add vvorkflow-mail@vulpes")
    if test "$HOME" = "$REAL_USER"; then
      grep -q 'false # previous' "$config" || exit 91
      test "$CASE" != fail || exit 92
    fi
    printf '[plugins."vvorkflow-mail@vulpes"]\nenabled = true\n' >> "$config"
    if test "$HOME" = "$REAL_USER" && test "$CASE" = partial; then exit 93; fi
    root="$CODEX_HOME/plugins/cache/vulpes/vvorkflow-mail/$CANDIDATE"
    mkdir -p "$root/.codex-plugin" "$root/skills/vvorkflow-mail"
    echo skill > "$root/skills/vvorkflow-mail/SKILL.md"
    printf '{"name":"vvorkflow-mail","version":"%s"}' "$CANDIDATE" > "$root/.codex-plugin/plugin.json" ;;
  "plugin remove vvorkflow-mail@vulpes"|"plugin remove vvorkflow-mail@vvorkflow")
    awk -v id="$3" 'index($0,id) { getline;next } {print}' "$config" > "$config.new"
    mv "$config.new" "$config" ;;
  *) exit 100 ;;
esac
"#;

#[test]
fn codex_switches_only_after_a_verified_install_and_restores_after_failure() {
    let packaged: serde_json::Value = serde_json::from_str(include_str!(
        "../../../plugins/vvorkflow-mail/.codex-plugin/plugin.json"
    ))
    .unwrap();
    for case in [
        "collision",
        "old",
        "fail",
        "partial",
        "ok",
        "configured",
        "stale",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let codex = home.join(".codex");
        let old = codex.join("plugins/cache/vvorkflow/vvorkflow-mail/1.0.0");
        fs::create_dir_all(old.join(".codex-plugin")).unwrap();
        fs::create_dir_all(old.join("skills/vvorkflow-mail")).unwrap();
        fs::write(
            old.join(".codex-plugin/plugin.json"),
            r#"{"name":"vvorkflow-mail","version":"1.0.0"}"#,
        )
        .unwrap();
        fs::write(old.join("skills/vvorkflow-mail/SKILL.md"), "original").unwrap();
        let config = codex.join("config.toml");
        fs::write(&config, CONFIG).unwrap();
        if matches!(case, "configured" | "stale") {
            fs::write(codex.join("market"), "").unwrap();
        }
        let program = home.join("codex");
        fs::write(&program, CODEX).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        let version = if case == "old" {
            "1.0.1"
        } else {
            packaged["version"].as_str().unwrap()
        };
        let result = Command::new(env!("CARGO_BIN_EXE_vvorkflow-server"))
            .args(["--mail-plugin", "codex"])
            .env(
                "PATH",
                std::env::join_paths([
                    home,
                    std::path::Path::new("/usr/bin"),
                    std::path::Path::new("/bin"),
                ])
                .unwrap(),
            )
            .env("REAL_USER", home)
            .env("HOME", home)
            .env("CLAUDE_CONFIG_DIR", home.join(".claude"))
            .env("CODEX_HOME", codex)
            .env("VVORKFLOW_CLI", "do-not-forward")
            .env("VVORKFLOW_MAILBOX_KEY", "do-not-forward")
            .env("VVORKFLOW_AGENT_TOKEN", "do-not-forward")
            .env("CASE", case)
            .env("CANDIDATE", version)
            .output()
            .unwrap();
        let status = String::from_utf8_lossy(&result.stderr);
        let log = fs::read_to_string(home.join("log")).unwrap();
        let after = fs::read_to_string(&config).unwrap();
        // A marketplace upgrade also reinstalls vwiki and any other plugins.
        assert!(!log.contains("plugin marketplace upgrade"), "{case}: {log}");
        let success = matches!(case, "ok" | "configured");
        assert_eq!(result.status.success(), success, "{case}: {status} / {log}");
        if success {
            let prefix = CONFIG.split("[plugins.\"vvorkflow-mail").next().unwrap();
            assert_eq!(after, format!("{prefix}{NEW}"));
            assert!(log.contains("plugin remove vvorkflow-mail@vvorkflow"));
        } else {
            assert_eq!(after, CONFIG, "{case}: {status} / {log}");
            assert!(!log.contains("plugin remove vvorkflow-mail@vvorkflow"));
            if matches!(case, "fail" | "partial") {
                assert!(status.contains("Restored"), "{case}: {status} / {log}");
                assert_eq!(
                    log.contains("plugin remove vvorkflow-mail@vulpes"),
                    case == "partial"
                );
            } else {
                assert!(!log.contains("plugin marketplace add"));
                assert!(!log.contains("plugin add"));
                assert!(
                    status.contains(match case {
                        "old" => "at least",
                        "stale" => "local vulpes catalog",
                        _ => "different marketplace",
                    }),
                    "{case}: {status}"
                );
            }
        }
    }
}
