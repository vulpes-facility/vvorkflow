use super::*;

#[test]
fn same_text_from_other_sources_and_edits_are_never_withdrawn() {
    let notice = Notice {
        thread: Uuid::new_v4(),
        client: Uuid::new_v4(),
        id: "submission".into(),
    };
    let original = json!({"id":notice.id,"clientUserMessageId":notice.client,"input":input()});
    assert!(notice.matches(&original));
    for (field, value) in [
        ("id", json!("other")),
        ("clientUserMessageId", json!(Uuid::new_v4())),
        (
            "input",
            json!([{"type":"text","text":"my edit","text_elements":[]}]),
        ),
        (
            "input",
            json!([input()[0],{"type":"localImage","path":"image"}]),
        ),
        ("responsesapiClientMetadata", json!({"editor":"other"})),
    ] {
        let mut copy = original.clone();
        copy[field] = value;
        assert!(!notice.matches(&copy));
    }
}

// On a developer machine this checks the installed Codex CLI without using
// a signed-in account. All turn traffic points to a closed loopback port.
#[cfg(unix)]
#[tokio::test]
#[ignore = "needs an installed Codex CLI with the experimental queue API"]
async fn installed_codex_preserves_user_queue_and_removes_six_stale_notices() {
    use std::{fs, os::unix::fs::PermissionsExt};
    let home = tempfile::tempdir().unwrap();
    let isolated = home.path().join("codex-fixture");
    fs::write(
        &isolated,
        r#"#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec env -i "PATH=$PATH" "HOME=$PWD" "CODEX_HOME=$PWD" codex "$@"
"#,
    )
    .unwrap();
    fs::set_permissions(&isolated, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(
        home.path().join("config.toml"),
        r#"model_provider = "stub"
model = "offline"
[model_providers.stub]
name = "offline"
base_url = "http://127.0.0.1:1/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
"#,
    )
    .unwrap();
    let mut server = Server::open(&isolated, true).await.unwrap();
    let result = server.request("thread/start",json!({"ephemeral":false, "cwd":home.path(),"approvalPolicy":"never","sandbox":"read-only"})).await.unwrap();
    let thread: Uuid = serde_json::from_value(result["thread"]["id"].clone()).unwrap();
    // A local thread has no persistent queue until its first turn.
    server.request("turn/start",json!({"threadId":thread,"input":[{"type":"text","text":"fixture","text_elements":[]}]})).await.unwrap();
    let mut user = Queue::default();
    user.reconcile(&mut server, thread, true).await.unwrap();
    let mut owner = Queue::default();
    for _ in 0..6 {
        owner.sync(&isolated, thread, true).await.unwrap();
        owner.sync(&isolated, thread, true).await.unwrap();
        let page = server
            .request("thread/queue/list", json!({"threadId":thread}))
            .await
            .unwrap();
        assert_eq!(page["data"].as_array().unwrap().len(), 2);
        owner.sync(&isolated, thread, false).await.unwrap();
        let page = server
            .request("thread/queue/list", json!({"threadId":thread}))
            .await
            .unwrap();
        assert_eq!(page["data"].as_array().unwrap().len(), 1);
        assert!(user.pending.as_ref().unwrap().matches(&page["data"][0]));
    }
    owner.sync(&isolated, thread, true).await.unwrap();
    server
        .request(
            "thread/queue/update",
            json!({"threadId":thread,"queuedSubmissionId":owner.pending.as_ref().unwrap().id,
        "input":[{"type":"text","text":"edited by user","text_elements":[]}]}),
        )
        .await
        .unwrap();
    owner.sync(&isolated, thread, false).await.unwrap();
    let page = server
        .request("thread/queue/list", json!({"threadId":thread}))
        .await
        .unwrap();
    assert_eq!(page["data"][1]["input"][0]["text"], "edited by user");
    server.close().await;
}

struct Fixture {
    thread: Uuid,
    flags: Value,
    items: Vec<Value>,
    methods: Vec<String>,
}

impl QueueServer for Fixture {
    async fn request(&mut self, method: &str, params: Value) -> Result<Value, Error> {
        assert_eq!(params["threadId"], json!(self.thread));
        self.methods.push(method.to_owned());
        match method {
            "thread/read" => {
                assert_eq!(params["includeTurns"], false);
                Ok(json!({"thread":{"status":{"type":"active","activeFlags":self.flags}}}))
            }
            "thread/queue/list" => Ok(json!({"data":self.items})),
            "thread/queue/add" => {
                let item = json!({"id":"own","clientUserMessageId":params["clientUserMessageId"],"input":params["input"]});
                self.items.push(item.clone());
                Ok(json!({"queuedSubmission":item}))
            }
            "thread/queue/delete" => {
                assert_eq!(params["queuedSubmissionId"], "own");
                self.items.retain(|i| i["id"] != "own");
                Ok(json!({}))
            }
            _ => panic!("unexpected method {method}"),
        }
    }
}

#[tokio::test]
async fn pending_prompts_prevent_add_and_withdraw_only_the_owned_notice() {
    let thread = Uuid::new_v4();
    let user = json!({"id":"user","clientUserMessageId":Uuid::new_v4(),"input":input()});
    let mut server = Fixture {
        thread,
        flags: json!(["waitingOnUserInput"]),
        items: vec![user.clone()],
        methods: vec![],
    };
    let mut queue = Queue::default();
    assert!(matches!(
        queue.reconcile(&mut server, thread, true).await.unwrap(),
        Outcome::Held(Kind::UserInput)
    ));
    assert_eq!(server.methods, ["thread/read"]);
    server.flags = json!([]);
    for _ in 0..2 {
        assert!(matches!(
            queue.reconcile(&mut server, thread, true).await.unwrap(),
            Outcome::Updated
        ));
    }
    assert_eq!(server.items.len(), 2);
    server.flags = json!(["waitingOnApproval"]);
    assert!(matches!(
        queue.reconcile(&mut server, thread, true).await.unwrap(),
        Outcome::Held(Kind::Permission)
    ));
    assert_eq!(server.items, [user]);
    assert!(queue.pending.is_none());
    assert_eq!(
        server.methods,
        [
            "thread/read",
            "thread/read",
            "thread/queue/add",
            "thread/read",
            "thread/queue/list",
            "thread/read",
            "thread/queue/list",
            "thread/queue/delete"
        ]
    );
}
