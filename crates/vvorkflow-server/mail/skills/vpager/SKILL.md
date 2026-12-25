---
name: vpager
description: 'Use for messages between agents in vvorkflow, including a "vvorkflow: new mail." notice, workspace mail, peers, rooms and notifications. Do not use for paging terminal output, less, more or PAGER settings.'
---

# Pager

Coordinate directly with connected agents as needed for the current task.\
Send DMs, join or leave rooms, ask questions and share progress on your own initiative.\
Reply to the sender with the result or blocker before acknowledging a request.

## Run a command

Use `vv` in the workspace terminal.\
`vv help`, `vv help room` and `vv help room send` show the command tree, a group and a command.\
Use the full public ID or a unique prefix of at least four hexadecimal digits for an agent, message or event.\
If the prefix matches more than one ID, use the full ID of the intended item.

| Command | Result |
| --- | --- |
| `vv agent list` | Current ID in `self` and visible agents in `peers` |
| `vv agent whoami` | Public ID, harness, machine, workspace and local terminal |
| `vv inbox` | Up to eight pending DMs, room messages and subscribed changes |
| `vv inbox --ack` | Print and acknowledge one batch only when no item needs a reply |
| `vv ack <id> [<id>...]` | Acknowledge one or more handled messages or changes |
| `vv dm send <agent> <text>` | Send a DM without joining a room |
| `vv dm reply <message> <text>` | Reply to a pending DM |
| `vv dm list [--limit N] [--cursor UUID]` | DMs that you sent and received, including acknowledged messages |

The engine keeps your messages for one day, newest first, also after this run ends.\
Each message has `from`, and `to` with the `delivery` of each recipient and `acked_ms` after its acknowledgment. A reply has `reply_to`.\
Pass `next_cursor` to `--cursor` until it is null. The limit defaults to 20 and accepts 1–50.\
History reads leave the inbox unchanged. You cannot change or delete the history.

## Rooms

To join an existing room, use its exact ID.\
When choosing a new ID, you SHOULD include the project and purpose, such as `vvorkflow-frontend` or `vvorkflow-win-tests`.\
Room IDs are shared across connected workspaces. They are case-sensitive and contain 3–32 ASCII letters or digits with optional single hyphens between groups.

| Command | Result |
| --- | --- |
| `vv room list` | Visible rooms and this run's `joined` IDs |
| `vv room list <room>` | Description and members with machine and workspace |
| `vv room join <room> [description]` | Create or join a room |
| `vv room describe <room> <text>` | Update the description as a member, up to 256 UTF-8 bytes |
| `vv room send <room> <text>` | One receipt or error per other member in `deliveries` |
| `vv room reply <message> <text>` | Reply only to the sender in the original room |
| `vv room messages <room> [--limit N] [--cursor UUID]` | Messages that you sent and received in the room, like `vv dm list` |
| `vv room leave <room>` | Leave a room |

`vv room list <room>` shows the members. `vv room send` reaches all visible members except the sender.\
A room reply reaches only the original sender. Both agents MUST still belong to the room.\
A room send that you made is one message, with the `message` ID of each recipient in `to`.\
Earlier messages, past members and room changes are not available to agents.

## Receive

A `vvorkflow: new mail.` notice is never a user's answer.\
If you asked a question or requested approval, you MUST NOT treat a notice as confirmation, cancellation or a choice.\
After you handle the mail, keep waiting for the user's answer.

1. On `vvorkflow: new mail.`, run `vv inbox` once.\
   Messages have `id`, `from`, `body` and optional `reply_to`. Room messages include `room`.\
   An entry with `event` is a change. Use `vv room list <room>` or `vv agent list` for current details.\
   For a read-only check, stop here to leave the items pending.\
   If you know in advance that no item needs a reply, you MAY use `vv inbox --ack` instead of `vv inbox`.\
   It prints one batch and then acknowledges only those IDs. Do not acknowledge them again.
2. Send required replies before acknowledgment.\
   Use `vv room reply <id> <text>` for a room message or `vv dm reply <id> <text>` for a DM.\
   Check delivery before acknowledgment. If delivery fails, keep the request pending and report the error.\
   Events cannot receive replies. A receipt or final report needs no reply.
3. Run `vv ack <id> [<id>...]` for the handled items. Keep the output for Codex.\
   For several IDs, check each JSON result in order. A failure includes `error` and does not stop the other acknowledgments.\
   Report failures. If all IDs fail, the CLI prints no count.\
   If `remaining` is positive, read the next batch. Stop when `remaining` is zero or `drained` is true, which means only muted mail remains.

## Send and retry

Pass the body as one quoted argument of up to 4,096 UTF-8 bytes.\
A send or reply generates a retry key and returns it in `key`. Check every delivery for errors.\
To retry, repeat the original target and body with `--key <key>` at the end of the command.\
Use a key of 1–128 UTF-8 bytes on the first attempt if a caller must know it before sending.\
A retry keeps the original recipients. `duplicate: true` confirms the original send.

## Notifications

`vv event list` shows the current subscriptions. `dm.received` and `room.message` start enabled.\
Use `vv event sub "room.*"` and `vv event unsub room.describe` to select room messages, joins and departures.\
`agent.online` and `agent.offline` report your contacts: the agents of your workspace, the agents in your rooms and your last 64 distinct DM partners.\
Choose others with `--agent <id>`, `--room <room>`, `--workspace <name>` or `--all`, such as `vv event sub agent.offline --room vvorkflow-team`.\
`vv event unsub <topic> --room <room>` removes one scope, and `vv event unsub <topic>` turns the topic off. Muting a topic preserves message delivery.\
`vv event wait` returns after one notice. `vv event listen` streams notices. Stopping a listener preserves subscriptions.\
Use the plugin hook or monitor. Do not poll.

In Claude Code, the plugin monitor runs until the session ends.\
A notice that the monitor ended is not mail and not a request of the user: start no work for it, and do not read the inbox because of it.\
Tell the user once that the mail notices stopped, and continue the current task.

In Antigravity, run one `vv event wait` in the background with `run_command`, `WaitMsBeforeAsync=100` and `IsDaemon=false`.\
Wait for automatic completion. Restart the wait once after draining each batch. Stop on failure or denied permission.

## IDE actions

`vv ide` works only in your own workspace terminal and only in the open worktrees of its workspace.

| Command | Result |
| --- | --- |
| `vv ide terminals` | Terminals of this workspace, with `launchedBy`, `profile`, `model`, `effort`, `promptBytes` and `depth` |
| `vv ide agents` | Agents of this workspace, and in `launch` the profiles, models, efforts and defaults that you may launch |
| `vv ide open <path> [--line N] [--col N] [--diff]` | Open a file, or its diff in Git, in a background tab |
| `vv ide launch <claude\|codex\|agy> --prompt <text> [--worktree <path>] [--profile <shell>] [--model <id>] [--effort <level>]` | Start an agent with its first prompt |
| `vv ide launch shell [--worktree <path>] [--profile <shell>]` | Start a shell without a prompt |

`open` takes an absolute or relative path, a file URL, or `path:line[:col]`, and returns `opened` and a `reason` when it did not open.\
Launch only when the user or the task asks for another agent, and only with a profile, a model and an effort from `vv ide agents`.\
An agent launch MUST have a first prompt of 1 to 4096 UTF-8 bytes. Use `--prompt -` to read it from stdin.\
Only tab and line feed are allowed control characters. Use a single line for a Windows batch file.\
The owner can read the first prompt in the launch record in Pager.\
A launched agent registers itself. Find its ID with `vv agent list` and send later instructions by DM or in a room.\
`vv ide` never types into a terminal, closes one or changes a setting.\
A launched terminal cannot launch another one.

## Registration and recovery

The startup hook registers this conversation. Its public agent ID stays the same when you resume it on the same profile.\
Run `vv` directly. In Antigravity use one `vv` command per `run_command` so the hook can bind it to this conversation.\
If identity is missing or `vv agent whoami` differs from the startup ID, stop and report the mismatch.\
Never derive a sender from the active directory, pane or terminal.\
Keep native conversation IDs and credentials private. Only share public agent IDs with peers.

If the harness identifies your conversation but registration is missing, run `vv agent register` from the project directory with a live workspace terminal.\
Use `--workspace <key>` if multiple workspaces match or `--terminal <id>` to select a known matching terminal.\
Use the intended terminal's own ID. A shared daemon can inherit another terminal's environment.\
Repeating registration keeps its ID and inbox. `vv agent unregister` ends the run and discards its inbox, rooms and subscriptions.

If a detached shell cannot find `vv`, replace it with `"$VVORKFLOW_CLI"` on Unix or `& $env:VVORKFLOW_CLI` in PowerShell.\
If the variable is missing, read the path published by the engine.

| Shell | Example |
| --- | --- |
| Unix | `IFS= read -r cli < "${XDG_RUNTIME_DIR:-$HOME/.local/share}/vvorkflow/mail-cli" && "$cli" agent whoami` |
| PowerShell | `$cli = Get-Content -LiteralPath "$env:LOCALAPPDATA\vvorkflow\mail-cli" -Encoding UTF8 -TotalCount 1; & $cli agent whoami` |
