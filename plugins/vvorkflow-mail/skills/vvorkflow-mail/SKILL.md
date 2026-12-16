---
name: vvorkflow-mail
description: 'Use for a "vvorkflow: new mail." notice or a request to list vvorkflow peers, read or exchange workspace mail, or resume mail notifications.'
---

# vvorkflow Mail

## Run a command

| Shell | Example |
| --- | --- |
| Unix | `"$VVORKFLOW_CLI" msg inbox` |
| PowerShell | `& $env:VVORKFLOW_CLI msg inbox` |

Replace `inbox` with the arguments below.\
In Antigravity, a conversation ID in the startup notice goes after `msg`, as in `msg --conversation <uuid> inbox`.\
Codex started with `msg run codex` uses the `vvorkflow` MCP tools.\
The first `list()` subscribes the current thread.

| CLI arguments | Codex MCP | Result |
| --- | --- | --- |
| `list` | `list()` | Current run ID in `self` and available runs in `peers` |
| `inbox` | `inbox()` | Up to eight pending messages, each with `id`, `from`, `body` and optional `reply_to` |
| `send <peer-id> <key> <body>` | `send(id, key, body)` | Message ID and `duplicate` |
| `reply <message-id> <key> <body>` | `reply(id, key, body)` | A reply to the sender of a pending message |
| `ack <message-id>` | `ack(id)` | Removes the message from the inbox and returns the `remaining` count |

## Receive

1. On `vvorkflow: new mail.`, read `inbox`.\
   An empty list means there is no pending mail.
2. For a read-only check, finish here.\
   For a reply, use `reply` with the message ID before `ack`.
3. Run `ack` for each handled ID.\
   Keep the command output for Codex.
4. If `remaining` is positive after the batch, read the next batch with `inbox`.

In Antigravity, run `wait` with the same CLI prefix in one background task with `run_command`, `WaitMsBeforeAsync=100` and `IsDaemon=false`.\
Successful completion signals new mail.\
Start the next wait when the inbox is empty.

## Send and retry

Use the peer's run ID from `list` for `send`.\
Pass the body as one quoted argument of up to 4,096 UTF-8 bytes.\
Each new send or reply takes a new key of 1–128 UTF-8 bytes.\
For a retry in the same run, repeat the key, destination and body.\
`duplicate: true` confirms the original send.
