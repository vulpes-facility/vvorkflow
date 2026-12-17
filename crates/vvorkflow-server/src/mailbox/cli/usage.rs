//! Optional Claude Code status line adapter. No settings or status line
//! command is read, modified or executed by the engine.
use super::*;
use crate::agent_tools::usage::ClaudeReport;
use std::io::Read;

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
    if bytes.len() > LIMIT {
        return Ok(());
    }
    let Ok(report) = serde_json::from_slice::<ClaudeReport>(&bytes) else {
        return Ok(());
    };
    if !passthrough {
        println!("{}", report.summary());
    }
    let _ = timeout(Duration::from_millis(750), async {
        let key = env_id("VVORKFLOW_MAILBOX_KEY")?;
        let session = std::env::var("VVORKFLOW_SESSION").map_err(error)?;
        let endpoint = Endpoint::of_user()?;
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
