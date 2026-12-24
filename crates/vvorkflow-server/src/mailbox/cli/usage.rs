//! Optional Claude Code status line adapter. No settings or status line
//! command is read, modified or executed when processing a report.
use super::*;
use crate::agent_tools::usage::ClaudeReport;
use serde::Deserialize;
use std::io::Read;

// Keep model names and display fields out of the serialized report.
fn display(input: &serde_json::Value, limits: &str) -> String {
    let model = input
        .pointer("/model/display_name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty() && !s.chars().any(char::is_control))
        .unwrap_or("Claude Code");
    let mut fields = vec![model.chars().take(80).collect::<String>()];
    if let Some(used) = input
        .pointer("/context_window/used_percentage")
        .and_then(|v| v.as_f64())
        .filter(|n| (0.0..=100.0).contains(n))
    {
        fields.push(format!("Context {used}% used"));
    }
    if !limits.is_empty() {
        fields.push(limits.to_string());
    }
    fields.join("  ")
}

pub async fn status_line(args: Vec<OsString>) -> Result<(), String> {
    let passthrough = args == ["claude", "--passthrough"];
    if !passthrough && args != ["claude"] {
        return Err("Usage: vvorkflow-server usage claude [--passthrough]".into());
    }
    const LIMIT: usize = 1024 * 1024;
    let mut input = std::io::stdin().lock();
    let mut bytes = Vec::new();
    (&mut input)
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    if passthrough {
        // Keep an existing status command working even outside the IDE,
        // when data is oversized or malformed, or when the engine is gone.
        let mut out = std::io::stdout().lock();
        out.write_all(&bytes).map_err(error)?;
        if bytes.len() > LIMIT {
            std::io::copy(&mut input, &mut out).map_err(error)?;
        }
        out.flush().map_err(error)?;
    }
    drop(input);
    let parsed = (bytes.len() <= LIMIT)
        .then(|| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .flatten();
    let report = parsed
        .as_ref()
        .and_then(|v| ClaudeReport::deserialize(v).ok());
    if !passthrough {
        let limits = report
            .as_ref()
            .map(ClaudeReport::summary)
            .unwrap_or_default();
        println!(
            "{}",
            display(parsed.as_ref().unwrap_or(&serde_json::Value::Null), &limits)
        );
    }
    let Some(report) = report else { return Ok(()) };
    let _ = timeout(Duration::from_millis(750), async {
        let key = env_id("VVORKFLOW_MAILBOX_KEY")?;
        let session = std::env::var("VVORKFLOW_SESSION").map_err(error)?;
        let endpoint = discovery::endpoint()?;
        let connect = || {
            request(
                &endpoint,
                Request::ClaudeUsage {
                    key,
                    session: session.clone(),
                    report: report.clone(),
                },
            )
        };
        // Retry a failed local connection once within the original deadline.
        // Never retry an engine rejection or issue a provider request.
        let mut ws = match connect().await {
            Ok(ws) => ws,
            Err(_) => {
                tokio::time::sleep(Duration::from_millis(75)).await;
                connect().await?
            }
        };
        read(&mut ws).await
    })
    .await;
    Ok(())
}

#[test]
fn useful_display_even_without_a_workspace_or_limits() {
    use serde_json::json;
    assert_eq!(display(&json!({}), ""), "Claude Code");
    assert_eq!(
        display(
            &json!({"model":{"display_name":"Sonnet"},"context_window":{"used_percentage":0}}),
            "5h 60% left"
        ),
        "Sonnet  Context 0% used  5h 60% left"
    );
    assert_eq!(
        display(&json!({"model":{"display_name":"bad\nline"}}), ""),
        "Claude Code"
    );
}
