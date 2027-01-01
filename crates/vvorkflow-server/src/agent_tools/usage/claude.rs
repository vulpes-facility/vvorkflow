//! Pick numeric status-line fields before transmitting anything to the
//! local engine. A full status line may include paths or other private data.
use super::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct ClaudeReport {
    rate_limits: Option<Limits>,
    context_window: Option<Context>,
    cost: Option<Cost>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
struct Limits {
    five_hour: Option<Limit>,
    seven_day: Option<Limit>,
    spend_limit: Option<Limit>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Limit {
    used_percentage: Option<f64>,
    resets_at: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Context {
    total_input_tokens: Option<u64>,
    total_output_tokens: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Cost {
    total_cost_usd: Option<f64>,
}

impl ClaudeReport {
    pub(crate) fn summary(&self) -> String {
        self.snapshot()
            .map(|report| {
                report
                    .windows
                    .iter()
                    .map(|w| format!("{} {}% left", w.period, f64::from(w.remaining_bps) / 100.0))
                    .collect::<Vec<_>>()
                    .join("  ")
            })
            .unwrap_or_default()
    }

    pub(super) fn snapshot(&self) -> Option<AgentUsage> {
        let limits = self.rate_limits.as_ref();
        let mut windows = Vec::new();
        for (period, window) in [
            ("5h", limits.and_then(|l| l.five_hour.as_ref())),
            ("Weekly", limits.and_then(|l| l.seven_day.as_ref())),
            ("Spend limit", limits.and_then(|l| l.spend_limit.as_ref())),
        ] {
            let Some(window) = window else { continue };
            let Some(remaining_bps) = window
                .used_percentage
                .and_then(|u| remaining((100.0 - u) / 100.0))
            else {
                continue;
            };
            windows.push(Allowance {
                group: None,
                period: period.into(),
                remaining_bps,
                resets_at: window.resets_at.and_then(epoch),
            });
        }
        let mut details = UsageDetails::default();
        if let Some(context) = &self.context_window {
            details.session_input_tokens = context
                .total_input_tokens
                .filter(|&n| n <= MAX_SAFE_INTEGER);
            details.session_output_tokens = context
                .total_output_tokens
                .filter(|&n| n <= MAX_SAFE_INTEGER);
        }
        details.session_cost_micros_usd = self
            .cost
            .as_ref()
            .and_then(|cost| cost.total_cost_usd)
            .map(|usd| (usd * 1_000_000.0).round())
            .filter(|micros| (0.0..=MAX_SAFE_INTEGER as f64).contains(micros))
            .map(|micros| micros as u64);
        available(Agent::Claude, windows, details)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn status_reports_send_only_numbers_and_repeated_values_coalesce() {
        let usage = Usage::default();
        let mut rx = usage.claude.value.subscribe();
        let status = json!({
            "workspace":{"current_dir":"/private/project"},"session_id":"private",
            "rate_limits":{"five_hour":{"used_percentage":23.5, "resets_at":123},"seven_day":{"used_percentage":100}},
            "context_window":{"total_input_tokens":245,"total_output_tokens":120},
            "cost":{"total_cost_usd":0.0421}
        });
        let parse = || serde_json::from_value::<ClaudeReport>(status.clone()).unwrap();
        assert_eq!(parse().summary(), "5h 76.5% left  Weekly 0% left");
        assert!(!json!(parse()).to_string().contains("private"));
        assert!(
            usage
                .read(Agent::Claude, false)
                .await
                .1
                .updated_at
                .is_none()
        );
        usage.report(parse()).await;
        assert!(rx.has_changed().unwrap());
        rx.borrow_and_update();
        usage.report(parse()).await;
        assert!(!rx.has_changed().unwrap());
        let result = usage.read(Agent::Claude, false).await.1;
        assert_eq!(result.windows[1].remaining_bps, 0);
        assert_eq!(
            result.details.unwrap().session_cost_micros_usd,
            Some(42_100)
        );
    }

    #[tokio::test]
    async fn a_new_session_without_limits_does_not_reset_another_sessions_balance() {
        let usage = Usage::default();
        let partial = || {
            serde_json::from_value::<ClaudeReport>(json!({
                "cost":{"total_cost_usd":0},
                "context_window":{"total_input_tokens":0}
            }))
            .unwrap()
        };
        let full = |used| {
            serde_json::from_value::<ClaudeReport>(json!({
                "rate_limits":{"five_hour":{"used_percentage":used}},
                "cost":{"total_cost_usd":1}
            }))
            .unwrap()
        };
        usage.report(partial()).await;
        assert!(usage.read(Agent::Claude, false).await.1.windows.is_empty());
        usage.report(full(75)).await;
        usage
            .claude
            .value
            .send_modify(|(_, last)| last.as_mut().unwrap().updated_at = Some(123));
        let rx = usage.claude.value.subscribe();
        let before = usage.read(Agent::Claude, false).await.1;
        usage.report(partial()).await;
        assert!(!rx.has_changed().unwrap());
        assert_eq!(usage.read(Agent::Claude, false).await.1, before);
        usage.report(full(100)).await;
        assert!(rx.has_changed().unwrap());
        assert_eq!(
            usage.read(Agent::Claude, false).await.1.windows[0].remaining_bps,
            0
        );
    }

    #[test]
    fn no_inferred_allowance_from_tokens_or_incomplete_data() {
        let report = serde_json::from_value::<ClaudeReport>(json!({"context_window":{"total_input_tokens":123},"rate_limits":{"five_hour":{"resets_at":1234}}})).unwrap().snapshot().unwrap();
        assert!(report.windows.is_empty());
        assert_eq!(report.details.unwrap().session_input_tokens, Some(123));
        assert!(ClaudeReport::default().snapshot().is_none());
    }
}
