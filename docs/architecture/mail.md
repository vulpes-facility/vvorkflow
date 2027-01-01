# Pager

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

## Workspace messages

Pager uses the ID `vpager` for the plugin and its skill.\
The [shared skill](../../crates/vvorkflow-server/mail/skills/vpager/SKILL.md) describes the commands, their results and how to send, read and acknowledge mail.\
The plugin hooks register the run and set up notices.\
The CLI and engine handle delivery, duplicate detection and the state of each inbox.\
See the [Pager guide](../guides/pager.md#install-the-pager-plugin) for installation and updates.

1. The server puts a private directory with `vv` on the PATH of new workspace shells.
   It links the server executable on Unix and Windows, with a copy if the Windows hard link fails.
   A workspace terminal also gets the server path in `VVORKFLOW_CLI`.
   The engine also publishes the executable path in the user's `vvorkflow/mail-cli` file for hooks without that variable.
   Only the engine of the user's own endpoint publishes it, and only when it is not secondary after the [primary check](engine.md#engine-versions).
   So an engine on an isolated endpoint, such as a test or a check, an earlier release, or a failed handover does not replace it.
   The path is not secret, but a hook runs the program that the file names, so on macOS and Linux no other user can change the folder.
   The engine MUST refuse a folder that is a link, that another user owns, or that other users can write, and a folder above it that other users can replace.
   It makes a new folder with mode `0700` and does not change the mode of an existing folder.
   Claude Code and Antigravity skip hooks outside a workspace terminal.
   The Claude Code monitor stays silent in those terminals, even when the host supplies a conversation ID (rule 8).
   Antigravity has one command for both shells. In `sh`, the part after `#` is a comment.
   In `cmd.exe`, the part before `&` sets a temporary variable in the hook process.
   Both shells run only the executable in `VVORKFLOW_CLI`.
   Codex can use a shared daemon without the workspace variables.
   The CLI skips detached hooks that identify another terminal through `TERM_PROGRAM` or `WT_SESSION`.
   Other detached Codex hooks still need a matching live workspace.
   Each workspace terminal gets its mail profile in `VVORKFLOW_PROFILE`.\
   The CLI reads `primary-<profile>.json` in the checked endpoint folder to find the current engine.\
   A detached hook first reads the profile from `mail-profile-<engine>.json` for its CLI version.\
   On Windows, a reader can prevent the replacement of either file.\
   The engine retries the rename of the same complete file after delays of 2, 4, 8, 16, 32, 64 and 128 ms for access denied or a sharing violation.\
   If the last rename fails, the previous file stays in place and the engine reports the error.\
   Without a pointer the CLI uses the endpoint of its own version.\
   The CLI MUST keep debug and release profiles separate.\
   A standalone engine or an explicit listener uses `standalone-<engine>` as its own profile.
   The CLI connects through `/mailbox/v1` on the same user's local endpoint on the engine host.
   A connection through the remote TCP listener cannot use it.\
   Each version MUST keep the existing requests and replies of `/mailbox/v1` compatible with earlier versions.\
   If the primary closes the connection for an unknown request, the CLI reports the closed mailbox.\
   It MUST NOT send a different command or try an earlier engine.
2. The CLI captures its Unix session leader or Windows console processes before it starts the registration owner.\
   On macOS and Linux, Claude Code starts a new session for each hook and tool shell.\
   For Claude Code on these systems, the CLI also reads the session ID of the parent of its session leader.\
   It MUST ignore that ID if the parent changes during the check or the CLI cannot identify the parent.\
   Claude Code on Windows starts each hook and tool shell in a new hidden console, which does not contain the terminal shell.\
   For a Claude Code run on Windows, the CLI also captures the first ancestor outside its console and the parent of that ancestor.\
   It MUST stop at an exited or unreadable parent and at a parent that started after its child, because Windows can reuse the ID of an exited process.\
   It MUST NOT capture ancestors if it cannot read its console processes.\
   Other harnesses use only their Unix session or Windows console, because a shared Codex daemon can be the child of the shell of a different terminal.\
   The engine matches that information to a live terminal's shell process.\
   The primary asks each earlier engine of the same profile to match the processes and the monitor key.\
   A handover request proves access to the private profile key with an HMAC over the two versions.\
   The previous owner issues a random 256-bit token for its session host and forwards the tokens of earlier hosts to the successor.\
   The tokens stay in memory. A rollback revokes the new token. A legacy Boolean reply grants no access.\
   Only the local mailbox of a secondary accepts `session.matchProcesses`. It MUST check the profile and that host's token before it looks up any process.\
   A local shell match or a local usage key needs no remote request. Other short requests wait at most 350 ms for all earlier hosts together.\
   A registration receives only the sessions of the matching shell or monitor and their `session.ended` events.\
   A detached registration with neither proof can match only candidates in the requested folder, workspace and terminal scope.\
   The primary keeps the engine name with each session ID.\
   If a session host stops, only the sessions of that host end.\
   If it matches more than one shell, the engine refuses the request.\
   Several agents can share a terminal, and terminals in the same folder have independent lifetimes.\
   When no captured process matches a shell, the engine matches the canonical working directory to the deepest enclosing start folder of a live workspace terminal.\
   The caller MAY select a matching live terminal with `agent register --terminal <id>`.\
   A later registration can narrow the candidates to one terminal. It MUST NOT transfer a bound conversation to a different terminal.\
   If multiple workspaces match, the caller MUST select one with `agent register --workspace <key>`.\
   The selected workspace MUST have a matching live terminal.\
   The engine MUST NOT use an inherited terminal ID or key to choose the workspace.\
   A separate shell in the same folder can also register.\
   Workspace routing does not isolate processes of the same OS user.
3. A registration binds a harness and native conversation ID to one workspace.\
   The engine derives the public agent UUID from a profile key, the harness and the native conversation ID.\
   It uses HMAC-SHA256 with a versioned domain and encodes the first 16 bytes as a UUIDv8.\
   Versions share one private `agent-identity.key` in the local data directory on Unix or the local profile folder on Windows.\
   On Unix, the engine creates the mail folder and its missing parents with mode 0700.\
   It keeps the permissions of existing folders.\
   If a parent that you own has no sticky bit and lets the group or other users write, the error gives the `chmod go-w` command for that parent.\
   An isolated endpoint stores its key in its private directory.\
   The engine MUST create the key atomically and MUST NOT overwrite a corrupt key.\
   Each new registration gets a separate random run ID and credential.\
   The engine stores no persistent conversation list.\
   The CLI reads the credential from the private endpoint directory by engine version, harness and hash of the conversation ID.\
   The lock of the mailbox guards memory only.\
   One thread of the engine writes and removes the credential files in the order of the requests, and the lock only queues each request.\
   So no mail command waits for these files, and the removal for an ended run never deletes the file of a later run of the same conversation.\
   The engine answers a registration after its credential file is written, and an explicit unregister after its credential file is removed.\
   An explicit unregister also answers after the earlier work on these files when its run has already ended.\
   When a run ends and no caller waits for it, for example when its connection closes, the thread removes the file later, in the same order.\
   When a removal fails, the engine logs the name of the file, never its key, and its next start removes the file.\
   The one exception is the empty file of the pending letters, which a later part of this rule describes.\
   The engine creates or owns that file under the lock when the first letter waits, and removes it when the last one is acknowledged, because the delivery needs the result at once.\
   The CLI accepts the native harness identity or an explicit `vv --session <harness> <conversation-uuid>` prefix.\
   Codex supplies `CODEX_THREAD_ID`. Claude Code supplies `CLAUDE_CODE_SESSION_ID`.\
   Without an explicit selection, a missing, malformed or conflicting identity MUST fail.\
   Terminals determine workspace and lifetime only.\
   The engine MUST check the credential and conversation on each mailbox command.\
   The registration connection owns the mailbox.\
   Explicit removal, owner disconnect or the end of the bound terminal MUST invalidate the credential and run ID.\
   The engine MUST discard the subscriptions, DM history, receipts and turn state.\
   It keeps rooms and pending messages and changes in memory for up to 64 inactive mailboxes.\
   The [history](#history) also keeps the rooms and the unacknowledged letters of each address for a day.\
   When the limit is reached, the next saved mailbox replaces the oldest one.\
   An inactive mailbox has no route and cannot accept mail.\
   The engine MUST restore a mailbox only after it verifies a new registration for the same public address, harness and full workspace key.\
   `/clear` is the only exception. Claude Code then starts a conversation with a new address in the same terminal.\
   A `SessionEnd` hook with the reason `clear` offers the saved mailbox to its terminal for 30 seconds.\
   The engine MUST move the mailbox once to a registration with the `SessionStart` source `clear`, the same harness and full workspace key, and the same single terminal.\
   The processes of both hooks MUST identify that terminal. A selected terminal or a folder match is not sufficient.\
   If a registration in a related terminal fails a condition, the engine MUST NOT move the mailbox and MUST notify that registration with a pending `mail.unavailable` event.\
   The mailbox then stays available to its own address.\
   The new run keeps its new credential and run ID. Messages to the previous address fail.\
   Codex reports each end with the reason `other` and a `clear` start only at its next turn, so a Codex `/clear` cannot move a mailbox.\
   A restored letter retains its original sender run for replies and its mute state.\
   If the terminal is ambiguous, the terminal watch ends when the last original candidate exits.\
   A managed engine stores each credential in `mail-<profile>-<agent>-<hash>`.\
   Only the primary MAY change these files. It MUST stop all writes and removals before it releases the profile lock.\
   The primary removes stale credentials only on a cold start, after it takes the lock.\
   A standalone engine or an explicit listener uses its own versioned files under its endpoint lock.\
   Switching workspaces or closing the window leaves a live terminal registered.\
   During a [managed handover](engine.md#engine-versions), the previous engine stops peer links and freezes changes before it exports the mailboxes.\
   The local snapshot keeps the run IDs, addresses, credentials, original terminal IDs, rooms and revisions, subscriptions, pending mail, retry receipts, unconfirmed deliveries and saved mailboxes.\
   The snapshot MUST stay on the local access connection. It MUST NOT exceed 32 MiB.\
   If the export is too large, the previous owner keeps the mailboxes and resumes delivery.\
   The new owner takes the credential files, locks the pending mail markers when available and watches the original terminals.\
   It requests only the session IDs in the snapshot from each original host, with that host's token.\
   A second handover keeps these tokens even if the intermediate engine has no sessions and exits.\
   Each registration owner has ten seconds to reconnect with the same agent, conversation and credential.\
   The new engine MUST accept only one owner of each transferred run.\
   It ends an unclaimed run at the deadline or when the last original terminal exits, whichever comes first.\
   The previous engine waits up to four seconds for the profile pointer to name a newer version.\
   The CLI MUST verify the redirect against that pointer in the private endpoint folder.\
   It MAY repeat a short command once when the previous engine explicitly refused it before execution.\
   A lost reply alone MUST NOT cause the CLI to repeat a send.\
   A session start retries an unavailable engine for up to four seconds and reports the failure in a workspace terminal.\
   An engine that listens has up to 20 seconds from the start to answer the registration, because a busy computer can delay the answer.\
   This stays under the 30 seconds that Antigravity gives a `SessionStart` hook by default; Claude Code and Codex give it 10 minutes.\
   When an engine that listens does not answer in time, the hook exits with success and tells the agent that its mail is not registered yet.\
   The next prompt hook registers the conversation again: `UserPromptSubmit` of Claude Code and Codex, and `PreToolUse` of Antigravity, which has no prompt hook.\
   This retry has the same 20 seconds, which stay under the 30 seconds that Claude Code gives `UserPromptSubmit` and Antigravity gives `PreToolUse` by default.\
   The hook keeps the routing data of that start in a file beside the credentials, which a cold start removes with them, and the other hooks stay silent until the registration succeeds.\
   A listener, a Claude Code monitor and a Codex owner carry the last batch ID through the redirect.\
   A pending Codex hook MAY resume only the same active turn. It MUST NOT replace a later turn.\
   The owner keeps its queue entry so it can withdraw the same notice if the agent acknowledged the batch during the move.\
   The new engine opens peer links with a new engine ID and the same run IDs. A sender can retry an interrupted delivery with the same key.\
   A cold restart invalidates registrations and clears the saved mailboxes in memory.\
   A new registration for the same public address, harness and full workspace key then gets its rooms and unacknowledged letters from the history.\
   It MUST NOT get them while another live engine holds the file of rule 3.\
   Before it accepts the first pending letter, the engine MUST create or own a locked, empty file in the private profile, or find that another live engine holds it.\
   The file name uses a separate HMAC domain for the address and workspace key.\
   The engine MUST NOT save message contents, room names or credentials in this file.\
   If the file exists and neither the memory nor the history has the mailbox, the engine MUST notify the recipient with a pending `mail.unavailable` event.\
   It MUST do the same when the history dropped an unacknowledged letter of the address.\
   This can occur after a limit or the end of the day, when the queue of the history was full, when the history cannot be read, or while another live engine holds the file.\
   Another live engine can still hold the lock. That file already records pending mail, so the engine accepts new mail without the lock.\
   Only the owner MAY clear the file, after acknowledgment of all letters and the warning.\
   When a run ends, its saved mailbox keeps the file on the disk but closes it, so that the engine holds the file open only for a live run.\
   The run that takes the saved mailbox opens and locks the file again while its letters wait, and a run after `/clear` that takes the letters to its new address removes the file of the old one.
4. The engine accepts at most 64 pending messages per recipient and 1,024 distinct sends per sender run.
   A message has a body of up to 4,096 UTF-8 bytes and a retry key of 1 to 128 bytes.
   Reusing the key with the same destination and body MUST return the original receipt, even after acknowledgment.
   A conflicting retry MUST fail.
   A refusal does not spend the key.\
   If a remote receipt is missing, the sender MUST keep the original message ID, key, destination and body digest for the retry.
5. Each new subscribed item wakes listeners through a watch channel, even when earlier items still need acknowledgment.\
   A listener MAY combine arrivals that occur before it reads the channel.\
   A listener that starts later MUST also see the pending batch.\
   Each notice MUST contain only `vvorkflow: new mail.`\
   The skill or the launch instructions explain how to handle mail.\
   Codex can defer a queued notice until the active turn ends.\
   The registration process uses the local Codex app server to keep at most one pending notice per run.\
   On another arrival it checks whether its notice is still in the queue and adds a new notice only if necessary.\
   It remembers the thread, client message ID and submission ID in memory.\
   When the last acknowledgment drains the current notification batch or the registration ends, it checks that the queued input still matches all IDs and the original notice before it requests removal.\
   Starting with 0.12.1, the registration process tells the engine when it finishes the attempt to remove the notice.\
   For a queued Codex notice, the final acknowledgment waits up to three seconds for this event.\
   A timeout MUST NOT undo the acknowledgment.\
   The engine accepts new mail while it waits.\
   If the batch still has items or a turn hook delivered the notice, the acknowledgment returns immediately.\
   The registration process MUST leave edited input and other submissions alone, even if they contain the same text.\
   It MUST NOT send queue contents to the engine or write them to a log.\
   If the experimental queue API is unavailable, the helper uses `codex queue`.\
   This fallback cannot withdraw pending notices.\
   The app server for usage and queue requests and the `codex queue` fallback MUST use `--disable plugins` to keep the installed plugins and their caches unchanged.\
   The recipient reads at most eight items at a time and acknowledges each handled ID.\
   For several IDs, the CLI MUST call the same acknowledgment command for each ID in order, even if an earlier ID failed.\
   It prints a result for each ID and, after any success, the last count on its own line for the Codex hook.\
   `vv inbox --ack` MUST print and flush one batch before it acknowledges the IDs in that batch.\
   Use it only when no item needs a reply.\
   The plugin MUST NOT type into the PTY or forward a message body as a user prompt.
6. Antigravity uses one background `event wait` and starts another after it drains a batch.
7. The `SessionStart` hook and `agent register` use the same registration request.\
   Repeating the hook for the same live conversation MUST preserve its workspace, ID and pending mail.\
   The hook supplies usage instructions without the private credential.\
   `agent whoami` shows the public ID, harness, machine, workspace and local terminal ID (null if ambiguous).\
   `agent unregister` releases that run. Resuming this conversation restores the agent ID with a fresh run.\
   The new run receives any saved rooms and pending items for this workspace.\
   If a room still exists, its current description takes precedence.\
   The plugin uses no MCP server.
8. Claude Code starts the plugin monitor when a session starts, and tells the model when it ends.\
   So the monitor MUST run until Claude Code stops it with the session, and MUST NOT end by itself.\
   It MUST stay silent and keep running through a resume or `/clear` into another conversation, a compaction, a registration before or after its start, a repeated registration, the end of a run, an engine restart or handover, an app update and a short engine outage.\
   The only output of the monitor is the fixed notice, once for each new batch.\
   The monitor can start before registration, and the engine keeps its request until a run matches.\
   It follows the run of its conversation: the native session ID at its start, and then the conversation of the last run that it followed.\
   The engine sends that conversation to the monitor, which asks for it when it connects again.\
   The registration carries the source of the `SessionStart` hook.\
   A registration from a `/clear` or a resume, with the validated key of the terminal of the monitor, after the registration of the run that the monitor follows, continues its session.\
   The key is the key of that registration: a repeated registration of a conversation replaces it, and a registration without a key continues no session.\
   Such a continuation takes over the monitor at once, also while the earlier run is still registered, as after a late or missing `SessionEnd`.\
   A new start, such as a nested `claude -p`, never continues the session, and a compaction keeps the conversation and changes nothing.\
   The earlier run keeps its mail, rooms and history under the rules of unregistering and resuming, so a later resume back to it takes over the monitor again.\
   Without a continuation, the monitor takes the run of its conversation and never the run of another conversation: it waits.\
   A monitor without a native session ID that followed no run takes the only Claude Code run with the key of its terminal, and never chooses between two runs.\
   A batch gets its notice only once: the monitor keeps the last batch of each live run that it followed, so a return to a run with no new mail gives no notice.\
   A conversation that resumes after its run ended is a new run, and its mail gets a notice again, also when the run ended while the monitor followed another run.\
   When the engine is not available or the connection ends, the monitor connects again without output, after a pause that grows from 250 ms to at most five seconds.\
   Outside a workspace terminal, or without a usable `vv`, the command of the plugin monitor waits silently with `sleep` instead of ending.\
   The Codex plugin starts one asynchronous wait on `UserPromptSubmit`.\
   The engine MUST match the registration credential and the Codex session ID, and keep the wait with its turn ID.\
   The first new batch completes the wait with the fixed notice for the next model request.\
   The `PostToolUse` hook checks the local shell output for the drained batch result of `vv ack`.\
   The engine MUST verify that the last acknowledgment drained this batch in the same turn before it accepts another wait.\
   The CLI MUST NOT forward the prompt, command, output or assistant reply to the engine.\
   `Stop` and `Interrupt` cancel the wait.\
   A batch that arrives between the final acknowledgment and the next wait goes to that wait.\
   If the turn ends with unread mail or no hook can receive it, the registration process queues a notice.\
   An opened batch MUST NOT trigger a second notice when the turn ends.\
   After an inbox read, new mail MUST reach the registration process if no hook is waiting, even if the user has not acknowledged the first batch.\
   Pending subscribed items MUST wake a listener after registration resumes.\
   A `SessionEnd` hook sends its captured processes like a command without `--session`.\
   If the engine identifies a different terminal, it MUST leave the registration in place.\
   Otherwise, except for the handoff on `clear`, the engine asks the registration owner to verify the exit.\
   The hook MUST return without waiting for this check.\
   The owner ends the run by closing its socket.\
   Claude Code and a Codex thread outside a reachable daemon close it at once.\
   When the Codex owner starts, it checks whether a running daemon has the thread loaded.\
   It uses `codex --disable plugins app-server proxy` to read the process ID and list loaded threads.\
   This check MUST NOT start a daemon, load a thread or change settings.\
   After a hook end, allow two seconds for the same daemon to unload the thread.\
   If it has unloaded the thread, close the registration.\
   If the daemon disappears or its process ID changes, allow up to 15 seconds from the hook end for the thread to return.\
   Keep the run, rooms and pending mail during the check.\
   When the thread returns, send one deferred notice if still needed, through the daemon queue.\
   If the check expires, close the registration.\
   An idle resume can omit `SessionStart` until the next turn.\
   Until another registration or `UserPromptSubmit`, the owner checks again on `thread/closed` for this thread or loss of the proxy connection.\
   Explicit removal and terminal shutdown MUST NOT wait for a daemon check.\
   Antigravity uses `PreToolUse` to insert the current conversation selector into a direct `vv` command.
   It MUST leave other tools, arguments and approval policy unchanged.
   The agent starts a background wait from the startup instructions.\
   The CLI tracks the exit of its hook's parent with a kernel event on macOS and Linux.\
   The agent shell needs access to the local credential and engine endpoint.

## Waiting for a person

A mail notice MUST NEVER count as an answer, a choice, an approval or a cancellation.\
The agent MUST keep the question open until the user answers it.\
This rule also applies when a harness cannot report that it waits for a person.

A registered run can hold its notices for a question, a permission request, an elicitation or other user input.\
The engine checks the registration key, agent and conversation for each change.\
Each hold has an ID. Repeated requests with the same ID count once.\
A hold has no time limit. The primary engine transfers the holds with the live run during handover.\
Mail still reaches the inbox. The user or agent can read and acknowledge it.

While any hold remains, the engine MUST suppress monitor, listener, turn and queue notices.\
If Codex already has a queued notice, the engine asks its owner to withdraw it.\
The owner MUST check the submission ID, client ID, input and metadata before deletion.\
When the last hold ends, a pending batch that needs a notice gets one notice. An empty inbox gets none.

A session start or a turn stop clears stale holds. Claude Code and Codex also clear them on a user prompt, except for the fixed mail notice.\
An ordinary question in the final text of a turn has no distinct hook in any of the three harnesses.

- [Claude Code hooks](https://code.claude.com/docs/en/hooks) report `AskUserQuestion` and `ExitPlanMode` before tool use.
  Completion or failure releases the matching hold.\
  `PermissionRequest` starts a hold. There is no separate approval hook.
  Completion, failure or `PermissionDenied` releases it.
  Identical tool names and inputs share a permission ID when the request has no tool use ID.\
  `ElicitationResult` ends an `Elicitation` hold.
  A delayed notification can arrive after the dialog closes, so it MUST NOT start a hold.
- [Codex hooks](https://developers.openai.com/codex/hooks/) report `PermissionRequest`.
  `PostToolUse` releases the matching permission. An interrupt clears the holds.\
  Before it adds a notice, the owner uses [the app server](https://developers.openai.com/codex/app-server/) to read the thread without turns.
  If the active flags include `waitingOnApproval` or `waitingOnUserInput`, it removes its own notice, skips the addition and reports a hold until tool completion or a turn or session boundary.\
  An older CLI with only `codex queue` cannot check these flags or withdraw a notice.
  A separate app server can report an unloaded thread.
  An input widget without a hook can also open while an asynchronous turn wait is active.
- Antigravity pairs the start and end of `ask_question` by tool call ID.
  Every stop reason clears the holds, including cancellation and error.\
  The harness has no hook for a tool approval or an artifact review.

## Event subscriptions

1. `event list` reports the active topics of a registered run, and the scopes of each topic that has them (rule 4).\
   Each run starts with `dm.received` and `room.message`.\
   `event sub <topic>` and `event unsub <topic>` can also expand `dm.*`, `room.*` and `agent.*` into individual topics.\
   Changes apply to future arrivals. Unsubscribing MUST NOT prevent message delivery.\
   A new subscription MUST NOT replay the current roster or earlier messages.
2. `event wait` exits after one notice. `event listen` stays open.\
   Both use the same signal as the plugin monitors.\
   The notice MUST NOT include any sender, room or agent data. Muted mail MUST NOT hold a batch open.
3. `room.join` and `room.leave` indicate changes in the visible membership of joined rooms.\
   `room.describe` indicates a description change. The editor does not receive a notice for its own change.\
   `agent.online` reports an agent ID that becomes present, and `agent.offline` an agent ID that stops being present, including connections and disconnections ([Pager between engines](#pager-between-engines), rule 4).\
   A subscriber gets `agent.online` only for an agent that it did not see at its previous check, and `agent.offline` only for an agent that it saw.\
   A join or a leave of a room is not an `agent.*` change.\
   Read changes with `vv inbox`. Acknowledge them with `vv ack <id>`.\
   The run keeps up to 64 pending changes separately from the message limit and drops the oldest change on overflow.\
   Changes cannot receive replies.
4. A scope chooses the agents or the rooms whose changes a topic reports.
   - `agent.online` and `agent.offline` take `--contacts`, `--agent <id>`, `--room <room>`, `--workspace <name>` and `--all`.\
     `--contacts` covers the local runs of the workspace of the run, the visible agents that share a room with it, and its last 64 distinct DM partners.\
     A received DM or a confirmed DM delivery moves the partner to the most recent position. This includes direct replies.\
     Room messages, room replies, failed deliveries and retries of confirmed sends do not change the list.\
     `--agent` takes a full ID, or a unique prefix of a visible agent.\
     `--room` covers the current members of a room, and `--workspace` the agents of the workspace with the name that `vv agent list` shows.\
     `--all` covers each visible agent.
   - `room.join`, `room.leave` and `room.describe` take `--room`, which narrows the joined rooms that they report.
   - `dm.received` and `room.message` take no scope.
5. The scopes of a topic combine as a union, and `--all` covers the others.\
   `event sub <topic>` without a scope turns the topic on with its default scope: the contacts for an agent topic, and each joined room for a room topic.\
   `event sub` with scopes adds them, and `event unsub` with scopes removes them. A topic with no scope left turns off.\
   `event unsub <topic>` without a scope turns the topic off with all its scopes.\
   A group selector with scopes changes only its topics that take them.\
   A run has at most 32 agents, rooms and workspaces in the scopes of its topics together, and a scope of a group counts once for each of its topics.\
   The engine matches an agent that comes by its state after it came, and an agent that goes by its last state before it went.\
   So an agent that joins the room of a scope while it is visible gives no `agent.online`, and can give an `agent.offline` later.
6. The scopes belong to the subscriptions of the run: they end with the run, and a managed handover keeps them.\
   A subscription with scopes is a new request, which an earlier engine refuses.\
   The CLI MUST NOT send it again without its scopes, because that covers more agents.\
   The subscription without scopes keeps its request, and gets the default scope.\
   An agent topic of an earlier engine, which had no scopes, keeps each visible agent after a handover.

## Direct messages and inboxes

Connected agents can coordinate directly without a separate trust setting for each agent.\
The recipient SHOULD reply with the result or blocker before acknowledging a request.\
A message does not change the permissions for executing the work. A read-only check leaves the inbox unchanged.

1. `agent list` returns the current agent ID and all other visible agents.\
   `dm send` and `dm reply` use direct delivery without a room, even if the agents share rooms.
2. `vv inbox` returns up to eight pending DMs, room messages and changes. Muted items follow items that trigger notices.\
   `vv ack <id>` handles any pending item. The `remaining` count includes every kind of item.\
   Use `vv dm reply` for a DM and `vv room reply` for a room message before acknowledgment.\
   A unique prefix of at least four hexadecimal digits can select an agent or a pending item. Ambiguous matches MUST fail.\
   The engine MUST resolve a new direct send to one active run, rejecting ambiguous addresses.
   Peers advertise the public agent ID with each run. Older peers use the run ID as the address.
   The peer protocol routes by the full run UUID.
   Replies, retries and broadcasts MUST keep their original run targets after a recipient restarts.\
   The CLI generates and returns a retry key for sends and replies unless the caller supplies `--key <key>`.\
   A retry with the original key keeps its resolved target even after acknowledgment or disconnection.
3. `dm list` returns the DMs that the agent sent and received, up to 20 by default, newest first.\
   `room messages <room>` returns the messages that the agent sent and received in that room in the same way.\
   Both read the agent ledger of the [history](#history). Thus they keep acknowledged messages for a day, also after the run ends.\
   Each message has `from`, and `to` with the `delivery` of each recipient and `acked_ms` after its acknowledgment. A reply has `reply_to`.\
   A room send of the agent is one message, with the `message` ID of each recipient.\
   An agent MUST NOT read earlier room messages, past members or room records, and no command clears the history.\
   Reading history MUST NOT change the pending messages or notices.\
   `--limit` accepts 1–50. `--cursor` continues after the previous page's last ID.\
   A null `next_cursor` ends the history. An expired or unknown cursor returns an error.\
   If the history is not available, for example because its key is exposed, both commands return an error.

## Rooms

1. A run without a saved mailbox starts with no rooms. Each run MAY join up to 16.\
   `room join <id> [description]` creates the room if necessary.\
   A repeated join MUST keep one membership and preserve the current description.\
   Room IDs SHOULD identify the project and purpose, such as `vvorkflow-win-tests`.\
   IDs are case-sensitive and match `[A-Za-z0-9]+(-[A-Za-z0-9]+)*` with 3 to 32 characters in total.\
   `room leave <id>` drops the membership. Unregistering hides the memberships until the same agent resumes in this workspace.\
   A room exists while at least one visible run belongs to it.
2. Any member MAY use `room describe` to change the description up to 256 UTF-8 bytes.\
   A change increments the revision. Direct peers exchange revisions with the roster.\
   The greater revision wins. At equal revisions the greater UTF-8 byte sequence wins.\
   The engine MUST NOT enroll a local run on receipt of a peer roster.
3. Both endpoints MUST verify membership in the specified room for room mail.\
   `room reply` goes only to the sender in the original room.\
   `room send` addresses all visible members of the specified room except the sender.\
   For each retry key the sender keeps the original recipients and uses one receipt per recipient.\
   The result includes individual delivery errors. A retry MUST NOT deliver to new members.\
   During each membership, the sender records up to 1,024 public addresses seen in that room.\
   An address missing from the current roster gets a delivery error without a network send.\
   The sender forgets a visible run outside the room and a local run that ended.\
   A lost connection is not the cause of their absence.\
   The same retry key MUST keep that error if the member returns. Use a new direct send to reach that member.\
   Leaving a room does not remove accepted messages or receipts.
4. `room list` shows visible rooms and joined IDs. `room list <id>` shows members.\
   The room ID is public to the connected engines. A run can join by ID.\
   Room membership does not change device permissions.\
   History includes the workspaces of the sender and recipient only.

## History

Each engine keeps a history of the mail that crossed it, in the private mail profile with `agent-identity.key`.\
The engines MUST NOT synchronize their histories. Each history has only the part of its engine.\
The history survives a restart, a handover, an update and a reboot within a day.

1. An agent ledger keeps the DMs and room messages that one public address sent and received.\
   Each message has the time, the sender, each recipient, the delivery result and the acknowledgment.\
   A failed delivery is also in it: a full inbox, a run that ended, an absent room member, or a peer engine that the engine could not reach.\
   A message without a receipt stays pending.\
   A room send has one message ID for each recipient. The ledger of the sender keeps it as one entry, with the message ID of each recipient.\
   The ledger also keeps the rooms of the address. Each change of them updates it: a join, a leave, a new description or a restore.\
   Its unacknowledged letters are the pending inbox after a restart.\
   A restart restores the rooms also without pending mail. Only a pending marker that another live engine holds keeps them there.\
   An agent reads only its own ledger, with `dm list` and `room messages`.
2. A room log keeps the messages of a room, with the delivery and the acknowledgment for each recipient.\
   A room send is one entry, with a delivery for each recipient, on each engine that it crosses.\
   It also keeps the joins, leaves and description changes of the local runs.\
   The room log is for the person who audits the mail. An agent MUST NOT read it.
3. An agent MUST NOT change or delete the history.\
   Only the owner reads the whole history and clears it, in the app, with `mail.history` and `mail.clear` ([Pager view](workbench.md#pager-view)).
4. The history is in encrypted shards in the `history` folder of the profile: one shard for each ledger and one for each room.\
   Each shard uses ChaCha20-Poly1305 with a random nonce, and its file name as associated data, so that a shard cannot take the place of another.\
   A file name is an HMAC of the address or the room, so it does not show them.\
   The key follows the rule of the device identity: Windows Credential Manager, and on macOS and Linux the private file `history/history.key` in a folder with mode 0700.\
   Thus a headless engine has the key too. An isolated endpoint keeps its key in its own folder.\
   The engine MUST NOT write a message body, a room name or an address to disk outside the encrypted shards.
5. Each change takes the exclusive lock of `history/history.lock`, reads the shard and changes it.\
   Thus each engine of the profile can change the history, also during a handover.\
   The engine writes the shard again only when its content changed, and only then does it send `mail.changed` ([Pager view](workbench.md#pager-view), rule 3).\
   One thread of the engine reads and writes the history, each change and read in the order that it came.\
   A mail command only queues a change with its time, so that no command waits for a slow disk or for another engine that holds the lock.\
   A read, such as `dm list` or the restore of a registration, goes after the earlier changes, and a registration reads the history before it takes the lock of the mailbox.\
   At most 1,024 changes and reads wait in the queue. The engine does not save a change that comes when the queue is full, and writes that to its log.\
   Each ledger and room log that the change would write keeps a gap instead: the count of such changes, which ends a day after the latest one.\
   When the change keeps an unacknowledged letter, its ledger also keeps the loss of rule 7.\
   A request that waits for an answer, such as a read or `mail.clear`, is not lost when the queue is full: it waits, and the limits of the connections bound the requests that wait.\
   A gap and a request that waits keep their place in the order, also between them: a request that waits sees each gap that came before it, and no later gap.\
   The thread writes the gap and answers the request after each job that the queue took before them, and before each job that the queue takes after them.\
   When no job comes after them, the thread writes the gap and answers the request when the queue is empty, or before the engine stops.\
   `mail.history` shows the count of each ledger and room log ([Pager view](workbench.md#pager-view)), and `mail.clear` clears it with the records.
6. Each read and each change drops the part of a shard that is older than a day, with no timer.\
   An engine does this for each shard when it starts to use the history.\
   It writes only the shards that lost a part.\
   The rooms of a ledger end a day after its last change.
7. The [limits](limits.md#memory-limits) drop the oldest messages first and unacknowledged letters last.\
   When the profile reaches a limit, the engine drops whole shards, the room logs before the agent ledgers.\
   An address that lost an unacknowledged letter gets `mail.unavailable` at its next registration.

## Pager between engines

1. Each registered run can see runs in all local workspaces and the registered runs on directly connected engines.\
   A peer can advertise its short hostname without the DNS suffix, the workspace name, the platform and its public run and room data.\
   The engine MUST NOT publish an ordinary terminal, another engine's roster, a full path, a native conversation ID or a terminal credential.
2. A paired engine gets its routes from the same verified grants as the listener.\
   Each owner MUST grant mail access for this link.\
   A direct route has the saved address of the paired device.\
   The dialing engine uses the address of its destination.\
   The accepting engine reads the address from the grant of the authenticated device certificate.\
   The desktop engine that holds the listener of the device handles its mail links ([Engine versions](engine.md#engine-versions)).\
   A handover turns mail off on the previous engine before the new engine opens the listener.\
   Thus the engines use one route for each saved address.\
   When the same two engine instances open a second link, each receiver MUST keep the first link in use until it closes or the second link has a complete roster.\
   If the first link closes earlier, the receiver MUST move its last complete roster to the second link at the same saved address.\
   It MUST replace that roster as soon as it receives the complete roster on the second link.\
   On each new link, the receiver MUST get the first complete roster within 10 seconds after it sends its own roster.\
   Otherwise it MUST close the link, even if it inherited a roster.\
   If either owner revokes access, the receiver MUST remove both links at once.\
   This also applies when a different engine instance authenticates for that address after a restart, an update or a handover.\
   The previous engine can leave a half-open connection without a close.\
   Thus a public agent ID MUST NOT resolve to a run of the previous engine.\
   An engine outside app management can run next to the desktop engine with the same device identity.\
   So each route keeps up to 16 instance IDs that it and the earlier routes for its address replaced.\
   The engine MUST refuse a link from such an instance while that route lives. The refused engine backs off, because its link never becomes ready.\
   Thus two engines with one device identity cannot replace each other in a loop, and the newest one keeps the address.\
   When that route ends, for example after a failed handover, the previous engine can connect again.\
   When the same two instances connect at the same time, both ends keep the connection in the same direction.\
   A loopback token link or a grant without a return address has no saved address. Its route ends with its connection.\
   The connection manager supplies manual addresses and credentials to the daemon through the private local endpoint.\
   For loopback it derives a separate mail key from each saved token.\
   For direct access it sends the pinned public certificate.\
   Both endpoints derive the mail key from the TLS session with the exporter label `EXPORTER-vvorkflow-mail-v1`.\
   The engine removes `VVORKFLOW_TOKEN` from the terminal environment.
3. The local engine connects to the configured address when a run registers.\
   The remote listener accepts only the mail protocol at `/mailbox/peers/v1`.\
   The engines use `Noise_NNpsk0_25519_ChaChaPoly_SHA256` with the mail key and the protocol path as the prologue.\
   Both engines MUST authenticate before they exchange run IDs.\
   The accepting engine gives an incoming link no place in the pool of the mail connections until the link proved the mail key and said `hello`.\
   Until then, the link keeps its place for the handshakes of network peers, and it MUST prove the key by the deadline of its handshake, 10 seconds from its accept ([Engine process](engine.md#engine-process), rule 7).\
   So a peer that proves nothing never keeps out the mail of the agents.\
   When the pool is full after the proof, the engine closes the link with no reason, and the other engine retries with its normal delay.\
   The connection carries mail in both directions and cannot issue app or terminal commands.
4. Registration, exit and room events update the roster.\
   The receiver MUST wait for all parts of a large roster before it replaces the previous roster.\
   When the last link to an engine instance ends, its runs MUST leave the agent list and the delivery routes immediately.\
   Only for agent notices, the engine keeps these runs present for up to 60 seconds.\
   The first complete roster from the same address ends the wait.\
   A run that remains present gives no notice. A missing run gives one `agent.offline` notice.\
   For an incoming link without a return address, the receiver uses the engine ID to match the roster.\
   After a restart, the remote engine has a new ID.\
   Only a matching run ID can then end the wait early.\
   For each missing run, the wait ends 60 seconds after the original loss of the link.\
   When the timer ends the wait, the receiver gives the offline notice without sending a packet.\
   A local run that ends or a run that leaves a live roster gives its notice immediately.\
   A managed handover keeps the run IDs and the presence of the peers.\
   A new registration, a listener, a list request or a change to the saved engines can retry a failed connection.\
   Each engine says in its `hello` that it takes WebSocket pings on the link.\
   When both engines say so, each one sends one ping after 22.5 seconds with no frame of the other engine, and closes the link after 45 seconds with no frame, as for a network client ([Engine process](engine.md#engine-process), rule 7).\
   So a peer that sleeps or loses its network with no reset leaves the agent list within a minute.\
   An earlier engine does not say so, and ends a link that gets a ping: its link gets no ping, and no traffic on an idle connection.\
   Each live connection checks local interface addresses and wall time every five seconds without contacting its peer.\
   An address change or a gap above eight seconds closes a potentially stale connection.\
   If a saved destination has no route and a local run is active, retry after 250 milliseconds.\
   Double the delay after each failure up to 60 seconds. A complete roster resets the delay.\
   While runs of a lost route to that destination stay present for notices, the wait after a failed attempt is at most 10 seconds, so a link that comes back within the 60 seconds gives no notice.\
   The cap applies to the wait, not to the time between the starts of two attempts, because an attempt can take up to 10 seconds before it fails.\
   Each attempt MUST repeat the normal authentication checks.\
   A missing receipt MUST produce an error with the retry key. The engine MUST NOT replay the message on reconnect.\
   When the last local run ends, the outgoing connection closes.\
   Removing a destination cancels its connection and removes its routes.
5. The receiving engine MUST check that the sender belongs to the connection and that the recipient is a current local run.\
   It returns a receipt after it accepts the message.\
   Until the sender confirms that receipt, the recipient remembers the sender and message IDs even after the user acknowledges the message.\
   A repeated delivery MUST NOT enqueue the message or send a second notice.\
   The sender keeps the retry key on its own engine.\
   A letter of a room send also carries the ID of the send in an optional field of `Deliver`, for the history. An earlier engine ignores it.\
   An agent never sees this ID: the inbox, the DM list and the notices keep their fields.
6. When a local recipient acknowledges a remote letter, the engine sends `Acknowledged` with the sender run, the recipient run and the message ID.\
   It sends this notice only to an engine whose `Hello` says that it reads it. An earlier engine leaves that field out.\
   The sender engine MUST check that the recipient run belongs to the connection and that the ledger of the sender has an accepted delivery to it.\
   A full queue drops the notice. The history of the sender then shows no acknowledgment.
