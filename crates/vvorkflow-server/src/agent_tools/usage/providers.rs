use super::*;
use crate::agent_tools::{background, codex::Server, program};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use tokio::io::AsyncReadExt;

pub(super) async fn read(agent: Agent) -> Option<AgentUsage> {
    match agent {
        Agent::Codex => codex(&program("codex")?).await,
        Agent::Agy => antigravity(&program("agy")?).await,
        Agent::Claude => None,
    }
}

async fn codex(path: &Path) -> Option<AgentUsage> {
    let mut server = Server::open(path, false).await.ok()?;
    let limits = server
        .request(
            "account/rateLimits/read",
            json!({"excludeResetCreditDetails":true}),
        )
        .await
        .ok()?;
    let tokens = timeout(
        Duration::from_secs(2),
        server.request("account/usage/read", json!({})),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .and_then(|v| v["summary"]["lifetimeTokens"].as_u64())
    .filter(|&n| n <= MAX_SAFE_INTEGER);
    server.close().await;
    codex_limits(&limits, tokens)
}

fn label(value: &str) -> Option<String> {
    valid_label(value).then(|| value.to_owned())
}

pub(super) fn valid_label(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .chars()
            .all(|ch| ch.is_alphanumeric() || " ._-+/()".contains(ch))
}

fn period(minutes: Option<u64>, fallback: &str) -> String {
    match minutes {
        Some(10_080) => "Weekly".into(),
        Some(1440) => "Daily".into(),
        Some(n @ 1..=525_600) if n % 1440 == 0 => format!("{} days", n / 1440),
        Some(n @ 1..=525_600) if n % 60 == 0 => format!("{}h", n / 60),
        Some(n @ 1..=525_600) => format!("{n} min"),
        _ => fallback.into(),
    }
}

fn codex_limits(value: &Value, lifetime_tokens: Option<u64>) -> Option<AgentUsage> {
    fn bucket(name: &str, source: &Value, windows: &mut Vec<Allowance>) {
        let group = source["limitName"]
            .as_str()
            .and_then(label)
            .or_else(|| if name == "codex" { None } else { label(name) });
        for (key, fallback) in [("primary", "Primary"), ("secondary", "Secondary")] {
            let limit = &source[key];
            let Some(remaining_bps) = limit["usedPercent"]
                .as_f64()
                .and_then(|used| remaining((100.0 - used) / 100.0))
            else {
                continue;
            };
            windows.push(Allowance {
                group: group.clone(),
                period: period(limit["windowDurationMins"].as_u64(), fallback),
                remaining_bps,
                resets_at: limit["resetsAt"].as_u64().and_then(epoch),
            });
        }
    }
    let mut windows = Vec::new();
    if let Some(groups) = value["rateLimitsByLimitId"].as_object() {
        for (name, source) in groups.iter().take(16) {
            bucket(name, source, &mut windows);
        }
    }
    if windows.is_empty() {
        bucket("codex", &value["rateLimits"], &mut windows);
    }
    available(
        Agent::Codex,
        windows,
        UsageDetails {
            lifetime_tokens,
            ..Default::default()
        },
    )
}

async fn antigravity(path: &Path) -> Option<AgentUsage> {
    let mut child = background(path)
        .args(["usage", "--json"])
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()?
        .take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .await
        .ok()?;
    if bytes.len() > 1024 * 1024 || !child.wait().await.ok()?.success() {
        return None;
    }
    agy_limits(&serde_json::from_slice(&bytes).ok()?)
}

fn agy_limits(value: &Value) -> Option<AgentUsage> {
    // The outer usage object describes the quota command itself.
    let groups = value["command"]["data"]["groups"].as_array()?;
    let mut windows = Vec::new();
    for group in groups.iter().take(16) {
        let Some(name) = group["name"].as_str().and_then(label) else {
            continue;
        };
        let Some(buckets) = group["buckets"].as_array() else {
            continue;
        };
        for bucket in buckets.iter().take(8) {
            let Some(remaining_bps) = bucket["remaining_fraction"].as_f64().and_then(remaining)
            else {
                continue;
            };
            let Some(period) = bucket["window"].as_str().and_then(label) else {
                continue;
            };
            let resets_at = bucket["reset_time"]
                .as_str()
                .and_then(|s| OffsetDateTime::parse(s, &Rfc3339).ok())
                .and_then(|t| u64::try_from(t.unix_timestamp()).ok())
                .and_then(epoch);
            windows.push(Allowance {
                group: Some(name.clone()),
                period: match period.as_str() {
                    "weekly" => "Weekly".into(),
                    "daily" => "Daily".into(),
                    _ => period,
                },
                remaining_bps,
                resets_at,
            });
        }
    }
    available(Agent::Agy, windows, UsageDetails::default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_prefers_metered_limits_and_keeps_zero_distinct_from_missing() {
        let legacy =
            json!({"primary":{"usedPercent":30, "windowDurationMins":300, "resetsAt":12345}});
        let result = codex_limits(&json!({"rateLimits":legacy}), None).unwrap();
        assert_eq!(result.windows[0].remaining_bps, 7000);
        assert_eq!(result.windows[0].resets_at, Some(12345));
        let report = codex_limits(&json!({
            "accountId":"private-account", "rateLimits": legacy,
            "rateLimitsByLimitId":{
                "codex":{"primary":{"usedPercent":100,"windowDurationMins":300},"secondary":{"usedPercent":5.25,"windowDurationMins":10080,"resetsAt":-1}},
                "extra":{"limitName":"More","primary":{"usedPercent":0,"windowDurationMins":60}},
                "invalid":{"primary":{"usedPercent":101},"secondary":{}}
            }
        }),Some(135)).unwrap();
        assert_eq!(report.windows.len(), 3);
        assert_eq!(report.windows[0].remaining_bps, 0);
        assert_eq!(report.windows[1].remaining_bps, 9475);
        assert_eq!(report.windows[1].period, "Weekly");
        assert_eq!(report.windows[1].resets_at, None);
        assert_eq!(report.windows[2].remaining_bps, 10000);
        assert_eq!(report.windows[2].group.as_deref(), Some("More"));
        assert!(!json!(report).to_string().contains("private-account"));
        assert_eq!(report.details.unwrap().lifetime_tokens, Some(135));
        assert!(
            codex_limits(&json!({"rateLimits":{"primary":{"usedPercent":"0"}}}), None).is_none()
        );
    }

    #[test]
    fn agy_uses_its_account_buckets_and_ignores_token_counts_for_the_usage_command() {
        let result = agy_limits(&json!({
            "usage":{"input_tokens":0,"total_tokens":0},
            "command":{"data":{"groups":[
                {"name":"Gemini Models","buckets":[{"window":"weekly","remaining_fraction":0.5,"reset_time":"2027-01-01T01:00:00+01:00"}]},
                {"name":"Claude and GPT models","buckets":[{"window":"5h","remaining_fraction":0.0}, {"window":"weekly","remaining_fraction":1.5}]},
                {"name":"Other","buckets":[{"window":"5h"}]}
            ]}}
        })).unwrap();
        assert_eq!(result.windows.len(), 2);
        assert_eq!(result.windows[0].remaining_bps, 5000);
        assert_eq!(result.windows[0].resets_at, Some(1798761600));
        assert_eq!(result.windows[1].remaining_bps, 0);
        assert_eq!(result.windows[1].resets_at, None);
        assert!(result.details.is_none());
        assert!(agy_limits(&json!({"usage":{"input_tokens":42}})).is_none());
    }

    #[tokio::test]
    #[ignore = "reads live account quotas from the installed Codex and Antigravity CLIs"]
    async fn installed_providers_report_quota_without_a_turn() {
        let usage = Usage::default();
        for agent in [Agent::Codex, Agent::Agy] {
            let (_, report) = usage.read(agent, false).await;
            assert!(!report.windows.is_empty(), "No allowance from {agent:?}");
            assert!(report.updated_at.is_some() && !report.stale);
            assert!(report.windows.iter().any(|w| w.resets_at.is_some()));
        }
    }
}
