# Agent mail

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

## Workspace mail

The [shared skill](../../plugins/vvorkflow-mail/skills/vvorkflow-mail/SKILL.md) describes the commands, their results and how to send, read and acknowledge mail.\
The hooks or the launcher register the run and set up notices.\
The CLI and engine handle delivery, duplicate detection and the state of each inbox.\
See the [README](../../README.md#install-the-workspace-mail-plugin) for installation and updates.

1. A workspace terminal gets the path of the server binary in `VVORKFLOW_CLI`, its session ID and a private registration key.
   An installed plugin or the explicit `msg run` launcher registers a program.
   The CLI connects through `/mailbox/v1` on the same user's local endpoint on the engine host.
   This path has a separate, versioned protocol.
   A connection through the remote TCP listener cannot use it.
2. The engine MUST check the terminal key and take the workspace from the live terminal.
   Each run gets a new public UUID and a separate private credential.
   For `msg run`, the engine keeps the credential and adapter files in a temporary folder under the private runtime folder.
   All programs run as the same OS user.
   Workspace routing does not isolate hostile processes of that user.
3. The registration connection owns the mailbox.
   The engine MUST discard its address, pending messages, receipts and temporary files when the launcher disconnects or its terminal ends.
   Switching workspaces or closing the window leaves a live terminal registered.
   Each engine keeps its own runs and inboxes in memory.
   Restarting the engine discards it.
4. The engine accepts at most 64 pending messages per recipient and 1,024 distinct sends per sender run.
   A message has a body of up to 4,096 UTF-8 bytes and a retry key of 1 to 128 bytes.
   Reusing the key with the same destination and body MUST return the original receipt, even after acknowledgment.
   A conflicting retry MUST fail.
   A refusal does not spend the key.\
   If a remote receipt is missing, the sender MUST keep the original message ID, key, destination and body digest for the retry.
5. A change from an empty inbox to a nonempty inbox wakes listeners through a watch channel.\
   A listener that starts later MUST also see the pending batch.\
   Each notice MUST contain only `vvorkflow: new mail.`\
   The skill or the launch instructions explain how to handle mail.\
   Codex can defer a queued notice until the active turn ends.\
   The registration process uses the local Codex app server to keep at most one pending notice per run.\
   It remembers the thread, client message ID and submission ID in memory.\
   When the last acknowledgment empties the inbox or the registration ends, it checks that the queued input still matches all IDs and the original notice before it requests removal.\
   Starting with 0.12.1, the registration process tells the engine when it finishes the attempt to remove the notice.\
   For a queued Codex notice, the final acknowledgment waits up to three seconds for this event.\
   A timeout MUST NOT undo the acknowledgment.\
   The engine accepts new mail while it waits.\
   If the inbox still has messages or a turn hook delivered the notice, the acknowledgment returns immediately.\
   The registration process MUST leave edited input and other submissions alone, even if they contain the same text.\
   It MUST NOT send queue contents to the engine or write them to a log.\
   Older Codex versions without the experimental queue API use `codex queue`.\
   They cannot withdraw pending notices.\
   The recipient reads at most eight messages at a time and explicitly acknowledges each handled ID.\
   The launcher MUST NOT type into the PTY or forward a message body as a user prompt.
6. With `msg run`, Claude Code gets a temporary plugin with the monitor and the mail skill.
   Codex gets a local stdio MCP server for this run.
   Its first `list` call binds the thread ID from the tool metadata.
   Other threads cannot take the registration.
   The launcher and the plugin use the same queue rules and never resume a closed thread.
   Antigravity runs a single background `msg wait` and must arm it again after it drains the inbox.
   On Unix the launcher adds a temporary folder to the Antigravity workspace for this run only.
   The folder contains a copy of the CLI and named pipes for commands and waits.
   The launcher keeps the credential and opens the engine connection on behalf of that run.
   A pending wait MUST NOT block other mailbox commands.
   The adapter MUST NOT send a reply on receipt.
   When the user authorizes coordination, agents MAY exchange relevant updates and questions with the authorized peer until that task ends.
   A message cannot grant new permissions.
   An acknowledgment needs no reply.
7. With the plugin, a SessionStart hook opens a CLI registration connection for the terminal key, agent and native conversation ID.\
   Repeating the hook for the same conversation MUST keep its ID and pending mail.\
   The engine checks the key against the active terminal and gets the workspace from the terminal.\
   The hook returns only the public run ID and usage instructions.\
   The plugin uses no MCP server.
8. Claude Code uses its plugin monitor.\
   In a new workspace terminal, the Codex plugin starts one asynchronous wait on `UserPromptSubmit`.\
   The engine MUST match the terminal key and the Codex session ID, and keep the wait with its turn ID.\
   The first new batch completes the wait with the fixed notice for the next model request.\
   The `PostToolUse` hook checks the local shell output for the empty inbox result of `msg ack`.\
   The engine MUST verify that the last acknowledgment emptied this inbox in the same turn before it accepts another wait.\
   The CLI MUST NOT forward the prompt, command, output or assistant reply to the engine.\
   `Stop` and `Interrupt` cancel the wait.\
   A batch that arrives between the final acknowledgment and the next wait goes to that wait.\
   If the turn ends with unread mail or no hook can receive it, the registration process queues a notice.\
   An opened batch MUST NOT trigger a second notice when the turn ends.\
   The `SessionEnd` hooks of Claude Code and Codex remove their registrations.\
   Antigravity passes its conversation ID to CLI commands and starts a background wait from the startup instructions.\
   The CLI tracks the exit of its hook's parent with a kernel event on macOS and Linux.\
   Closing the terminal always drops its registrations.\
   If a harness does not forward the terminal environment or allow access to the engine endpoint, the user can still use `msg run`.

## Mail between engines

1. Each registered run can see other runs in its workspace and the registered runs on directly connected engines.\
   The engine MUST NOT publish an ordinary terminal, another engine's roster, a full path, a native conversation ID or a terminal credential.
2. A paired engine gets its routes from the same verified grants as the listener.\
   Each owner MUST grant mail access for this link.\
   When both peers connect, they keep one route for each remote engine instance.\
   The connection manager supplies manual addresses and credentials to the daemon through the private local endpoint.\
   For loopback it derives a separate mail key from each saved token.\
   For direct access it sends the pinned public certificate.\
   Both endpoints derive the mail key from the TLS session with the exporter label `EXPORTER-vvorkflow-mail-v1`.\
   The engine removes `VVORKFLOW_TOKEN` from the terminal environment.
3. The local engine connects to the configured address when a run registers.\
   The remote listener accepts only the mail protocol at `/mailbox/peers/v1`.\
   The engines use `Noise_NNpsk0_25519_ChaChaPoly_SHA256` with the mail key and the protocol path as the prologue.\
   Both engines MUST authenticate before they exchange run IDs.\
   The connection carries mail in both directions and cannot issue app or terminal commands.
4. Registration and exit events update the roster.\
   A new registration, a listener, a list request or a change to the saved engines can retry a failed connection.\
   The engine MUST NOT poll the network.\
   When the last local run ends, the outgoing connection closes.\
   Removing a destination cancels its connection and removes its routes.
5. The receiving engine MUST check that the sender belongs to the connection and that the recipient is a current local run.\
   It returns a receipt after it accepts the message.\
   Until the sender confirms that receipt, the recipient remembers the sender and message IDs even after the user acknowledges the message.\
   A repeated delivery MUST NOT enqueue the message or send a second notice.\
   The sender keeps the retry key on its own engine.
