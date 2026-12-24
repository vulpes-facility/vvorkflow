//! Translate harness lifetimes to opaque, run-local IDs. No prompt,
//! question, approval response or tool argument crosses the mailbox.
use super::*;
use holds::{Action, Kind};

fn id(domain: &str, fields: &[&Value]) -> String {
    let bytes = serde_json::to_vec(fields).expect("JSON fields");
    format!("{domain}-{:x}", Sha256::digest(bytes))
}

fn enter(id: String, kind: Kind) -> Action {
    Action::Enter { id, kind }
}
fn leave(id: String) -> Action {
    Action::Leave { id }
}

fn claude(event: &str, input: &Value) -> Vec<Action> {
    let question = || id("tool", &[&input["tool_use_id"]]);
    // Claude omits tool_use_id from PermissionRequest. Use the tool and
    // its input on both sides. Delayed notifications can arrive after
    // completion and must never open a hold.
    let permission = || id("permission", &[&input["tool_name"], &input["tool_input"]]);
    let elicitation = || {
        id(
            "elicitation",
            &[&input["mcp_server_name"], &input["elicitation_id"]],
        )
    };
    let interactive = matches!(
        input["tool_name"].as_str(),
        Some("AskUserQuestion" | "ExitPlanMode")
    );
    match event {
        "PreToolUse" if interactive => vec![enter(question(), Kind::Question)],
        "PermissionRequest" => vec![enter(permission(), Kind::Permission)],
        "PostToolUse" | "PostToolUseFailure" | "PermissionDenied" => {
            let mut actions = vec![leave(permission())];
            if interactive {
                actions.push(leave(question()));
            }
            actions
        }
        "Elicitation" => vec![enter(elicitation(), Kind::Elicitation)],
        "ElicitationResult" => vec![leave(elicitation())],
        "UserPromptSubmit" if !is_notice(input) => vec![Action::ClearAll],
        "SessionStart" | "Stop" => vec![Action::ClearAll],
        _ => vec![],
    }
}

fn agy(event: &str, input: &Value) -> Vec<Action> {
    let call = &input["toolCall"];
    let question = || id("ask", &[&call["id"]]);
    match event {
        "PreToolUse" if call["name"] == "ask_question" => vec![enter(question(), Kind::Question)],
        "PostToolUse" if call["name"] == "ask_question" => vec![leave(question())],
        "SessionStart" | "Stop" => vec![Action::ClearAll],
        _ => vec![],
    }
}

fn codex_holds(event: &str, input: &Value) -> Vec<Action> {
    let permission = || {
        id(
            "codex-permission",
            &[
                &input["turn_id"],
                &input["tool_name"],
                &input["tool_input"]["command"],
            ],
        )
    };
    match event {
        "PermissionRequest" => vec![enter(permission(), Kind::Permission)],
        "PostToolUse" => vec![leave(permission()), leave(holds::QUEUE.into())],
        // A queued notice starts a turn and its waiter, but cannot
        // answer a pending question or grant permission.
        "UserPromptSubmit" if !is_notice(input) => vec![Action::ClearAll],
        "SessionStart" | "Stop" | "Interrupt" => vec![Action::ClearAll],
        _ => vec![],
    }
}

fn is_notice(input: &Value) -> bool {
    input["prompt"].as_str().is_some_and(|s| s.trim() == NOTICE)
}

pub(super) async fn update(agent: Agent, native: Uuid, event: &str, input: &Value) {
    // Prompt tracking is optional. One shared deadline bounds every
    // connection and reply without blocking the harness on a stale engine.
    let _ = timeout(
        Duration::from_secs(1),
        send_updates(agent, native, event, input),
    )
    .await;
}

async fn send_updates(
    agent: Agent,
    native: Uuid,
    event: &str,
    input: &Value,
) -> Result<(), String> {
    let actions = match agent {
        Agent::Claude => claude(event, input),
        Agent::Agy => agy(event, input),
        Agent::Codex => codex_holds(event, input),
    };
    if actions.is_empty() {
        return Ok(());
    }
    let key = registration::key(agent, native)?;
    let endpoint = discovery::endpoint()?;
    for action in actions {
        let mut ws = request(
            &endpoint,
            Request::Hold {
                agent,
                native,
                key,
                action,
            },
        )
        .await?;
        if !matches!(read(&mut ws).await?, Response::Data(_)) {
            return Err("Could not update the mail hold.".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paired(start: Vec<Action>, end: Vec<Action>) {
        let [Action::Enter { id, .. }] = start.as_slice() else {
            panic!("expected one hold")
        };
        assert!(
            end.iter()
                .any(|a| matches!(a,Action::Leave{id:other} if other==id))
        );
    }

    #[test]
    fn codex_pairs_permission_by_turn_and_command_without_the_description() {
        let mut input =
            json!({"turn_id":"a","tool_name":"Bash","tool_input":{"command":"private"}});
        let start = codex_holds("PermissionRequest", &input);
        assert!(!serde_json::to_string(&start).unwrap().contains("private"));
        input["tool_input"]["description"] = json!("optional");
        let end = codex_holds("PostToolUse", &input);
        assert!(matches!(end.last(),Some(Action::Leave{id}) if id==holds::QUEUE));
        paired(start, end);
        input["turn_id"] = json!("b");
        let other = codex_holds("PermissionRequest", &input);
        input["turn_id"] = json!("a");
        assert_ne!(
            serde_json::to_value(other).unwrap(),
            serde_json::to_value(codex_holds("PermissionRequest", &input)).unwrap()
        );
        assert!(
            codex_holds(
                "UserPromptSubmit",
                &json!({"prompt":format!(" {NOTICE}\n")})
            )
            .is_empty()
        );
        for event in ["SessionStart", "UserPromptSubmit", "Stop", "Interrupt"] {
            assert!(matches!(
                codex_holds(event, &input).as_slice(),
                [Action::ClearAll]
            ));
        }
    }

    #[test]
    fn claude_routes_prompts_without_exporting_the_tool_input() {
        for name in ["AskUserQuestion", "ExitPlanMode"] {
            let input =
                json!({"tool_name":name,"tool_use_id":"01","tool_input":{"question":"private"}});
            for end in ["PostToolUse", "PostToolUseFailure", "PermissionDenied"] {
                paired(claude("PreToolUse", &input), claude(end, &input));
                let mut permission = input.clone();
                permission.as_object_mut().unwrap().remove("tool_use_id");
                let start = claude("PermissionRequest", &permission);
                assert!(!serde_json::to_string(&start).unwrap().contains("private"));
                paired(start, claude(end, &input));
            }
        }
        let input = json!({"mcp_server_name":"files","elicitation_id":"prompt"});
        paired(
            claude("Elicitation", &input),
            claude("ElicitationResult", &input),
        );
        assert!(claude("UserPromptSubmit", &json!({"prompt":NOTICE})).is_empty());
        for event in ["Stop", "UserPromptSubmit", "SessionStart"] {
            assert!(matches!(
                claude(event, &json!({"prompt":"yes"})).as_slice(),
                [Action::ClearAll]
            ));
        }
    }

    #[test]
    fn a_late_notification_cannot_restore_a_completed_hold() {
        for (end, kind) in [
            ("PostToolUse", "permission_prompt"),
            ("ElicitationResult", "elicitation_dialog"),
            ("ElicitationResult", "elicitation_url_dialog"),
        ] {
            assert!(matches!(
                claude(end, &json!({})).as_slice(),
                [Action::Leave { .. }]
            ));
            assert!(claude("Notification", &json!({"notification_type":kind})).is_empty());
        }
    }

    #[test]
    fn agy_pairs_the_call_id_and_clears_on_every_stop() {
        let input = json!({"toolCall":{"name":"ask_question","id":"01"}});
        paired(agy("PreToolUse", &input), agy("PostToolUse", &input));
        assert!(agy("PreToolUse", &json!({"toolCall":{"name":"run_command"}})).is_empty());
        assert!(agy("PreInvocation", &input).is_empty());
        for reason in ["NO_TOOL_CALL", "ERROR", "USER_CANCELED"] {
            assert!(matches!(
                agy("Stop", &json!({"terminationReason":reason})).as_slice(),
                [Action::ClearAll]
            ));
        }
    }
}
