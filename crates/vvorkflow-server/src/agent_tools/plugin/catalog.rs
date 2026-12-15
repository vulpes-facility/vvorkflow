//! Only the organization marketplace can select the plugin repository.
//! A similarly named catalog, a checkout, or another ref is not equivalent.
use super::{FOLDER, NAME, ORG_ID, json};
use serde_json::Value;
use std::path::Path;

pub(super) const MARKET: &str = "vulpes";
pub(super) const REPO: &str = "vulpes-facility/claude-plugins";
pub(super) const URL: &str = "https://github.com/vulpes-facility/claude-plugins.git";
pub(super) const AGY_SOURCE: &str =
    "https://github.com/vulpes-facility/vvorkflow/tree/main/plugins/vvorkflow-mail";
const PLUGIN: &str = "https://github.com/vulpes-facility/vvorkflow.git";
const UNPUBLISHED: &str = "The organization marketplace does not have one verified vvorkflow-mail entry yet. Keep your existing plugin.";
const OTHER: &str = "A different marketplace already uses the name vulpes. Check the source in your agent. No marketplace was replaced.";

fn list(value: &Value) -> Result<&[Value], String> {
    value
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| "Unable to verify the agent's marketplace list.".into())
}

/// Only a confirmed absence permits adding a new marketplace.
pub(super) fn registered(command: &str, report: &Value) -> Result<bool, String> {
    let entries = if command == "codex" {
        &report["marketplaces"]
    } else {
        report
    };
    let entries = list(entries)?;
    if entries.iter().any(|m| m["name"].as_str().is_none()) {
        return Err(OTHER.into());
    }
    let mut matches = entries.iter().filter(|m| m["name"] == MARKET);
    let Some(entry) = matches.next() else {
        return Ok(false);
    };
    let allowed = if command == "codex" {
        let source = &entry["marketplaceSource"];
        source["sourceType"] == "git" && source["source"] == URL
    } else {
        (entry["source"] == "github" && entry["repo"] == REPO)
            || (entry["source"] == "git" && entry["url"] == URL)
    };
    if !allowed || matches.next().is_some() {
        return Err(OTHER.into());
    }
    Ok(true)
}

fn verify<'a>(mut entries: impl Iterator<Item = &'a Value>) -> Result<(), String> {
    let item = entries.next().ok_or(UNPUBLISHED)?;
    let expected = serde_json::json!({"source":"git-subdir", "url":PLUGIN, "path":FOLDER});
    if item["source"] != expected || entries.next().is_some() {
        return Err(UNPUBLISHED.into());
    }
    Ok(())
}

/// Native plugin listings may omit the version until after installation.
pub(super) fn listed(report: &Value) -> Result<(), String> {
    let entries = list(&report["available"])?
        .iter()
        .chain(list(&report["installed"])?)
        .filter(|p| p["pluginId"] == ORG_ID || p["name"] == NAME);
    if entries
        .clone()
        .any(|p| p["marketplaceName"] != MARKET || p["pluginId"] != ORG_ID || p["name"] != NAME)
    {
        return Err(UNPUBLISHED.into());
    }
    verify(entries)
}

/// Antigravity accepts the plugin URL directly. Check that the organization
/// actually publishes it before passing the fixed URL to the CLI.
pub(super) fn manifest(root: &Path) -> Result<(), String> {
    let catalog = json(&root.join(".claude-plugin/marketplace.json")).ok_or(UNPUBLISHED)?;
    if catalog["name"] != MARKET {
        return Err(UNPUBLISHED.into());
    }
    verify(
        list(&catalog["plugins"])?
            .iter()
            .filter(|p| p["name"] == NAME),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn distinguish_missing_org_catalog_from_a_private_catalog_with_the_same_name() {
        let actual = json!({"name": MARKET,"marketplaceSource":{"sourceType":"git","source": URL}});
        let other = json!({"name": MARKET,"marketplaceSource":{"sourceType":"git","source":"https://github.com/other/claude-plugins.git"}});
        assert_eq!(registered("codex", &json!({"marketplaces":[]})), Ok(false));
        assert_eq!(
            registered("codex", &json!({"marketplaces":[actual]})),
            Ok(true)
        );
        for report in [
            json!(null),
            json!({"marketplaces":[other]}),
            json!({"marketplaces":[actual,actual]}),
        ] {
            assert!(registered("codex", &report).is_err());
        }
        assert!(
            registered(
                "claude",
                &json!([{"name":MARKET,"source":"github","repo":REPO}])
            )
            .unwrap()
        );
        assert!(
            registered(
                "claude",
                &json!([{"name":MARKET,"source":"directory","repo":REPO}])
            )
            .is_err()
        );
    }

    #[test]
    fn require_one_organization_source_at_the_packaged_path() {
        let good = json!({"pluginId":ORG_ID,"marketplaceName":MARKET,"name":NAME,
            "source":{"source":"git-subdir","url":PLUGIN,"path":FOLDER}});
        let report = |items: Value| json!({"available":items,"installed":[]});
        assert!(listed(&report(json!([good]))).is_ok());
        assert!(listed(&json!({"available":[],"installed":[good]})).is_ok());
        assert!(listed(&report(json!([]))).is_err());
        assert!(listed(&json!({"available":[good],"installed":[good]})).is_err());
        for (key, value) in [
            ("url", "https://example.org/repo.git"),
            ("ref", "test"),
            ("path", "plugins/other"),
            ("source", "local"),
        ] {
            let mut wrong = good.clone();
            wrong["source"][key] = json!(value);
            assert!(listed(&report(json!([wrong]))).is_err());
        }
    }
}
