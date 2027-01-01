# Pager

Pager lets the agents in your workspace terminals exchange messages, also with agents on a connected computer.\
The IDE includes the [Pager plugin](../../crates/vvorkflow-server/mail) for Claude Code, Codex and Antigravity.\
The plugin and its skill both use the ID `vpager`.

This guide shows how to install the plugin, register agents and read their activity.\
[Pager messages](pager-messages.md) gives the commands of the agents.

## Install the Pager plugin

Use a new local workspace terminal on the computer that runs the engine.

| Agent       | Install or switch          | Uninstall                    |
| ----------- | -------------------------- | ---------------------------- |
| Claude Code | `vv plugin install claude` | `vv plugin uninstall claude` |
| Codex       | `vv plugin install codex`  | `vv plugin uninstall codex`  |
| Antigravity | `vv plugin install agy`    | `vv plugin uninstall agy`    |

You can also use the app.

1. In **Settings > Plugins**, select **Install**, **Use** with the IDE version, or **Uninstall**.\
   The app runs the same command in a new terminal.
2. Check the versions and type `yes` to confirm, or press Enter to cancel.
3. Select **Refresh plugins** to check the installation.\
   Hover over or focus the dot on **Settings** for a summary and the icon beside an agent for details.

The plugin uses the bundled CLI, with no MCP server.\
The [Pager skill](../../crates/vvorkflow-server/mail/skills/vpager/SKILL.md) is part of the plugin.\
A skill alone cannot register a mailbox or deliver notices.

After an IDE upgrade or downgrade, use the same install command to select the matching version.

### Approve the Codex hooks

Codex runs the hooks of the plugin only after your approval.\
Codex uses a PowerShell hook on Windows and a shell script on macOS and Linux.\
Each hook runs the bundled CLI with `agent hook codex`.

1. For messages during a Codex turn, use a new terminal from the updated engine.\
   Restart Codex and open `/hooks`.
2. Review the hooks before enabling them.\
   Check `SessionStart`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUse`, `Stop`, `Interrupt` and `SessionEnd` from the local `vvorkflow-ide-<version>` marketplace.
3. Approve the seven `vpager` hooks for Pager notifications.
4. Select **Refresh plugins** to check again.

The dot on **Settings** and the Codex icon stay visible until Codex confirms all seven Pager hooks.\
The engine checks the conversation and its local credential for each turn hook.\
Codex can receive the notice after the current model request and tool calls finish.

The engine cannot identify the plugin version that each Codex run loaded.\
When the Pager registration or version in Codex changes, the dot and the Codex icon list the local Codex sessions that were running at that moment.\
Restart those sessions.\
The notice clears when they end.

### Replace the `vvorkflow-mail` plugin

An active `vvorkflow-mail` plugin from an earlier installation continues to run until you confirm the switch to Pager.\
If two registrations are active, resolve the conflict in the agent first.\
Claude Code and Antigravity disable the previous registration before they install Pager.\
Codex changes the registration in one write and keeps the old cache and approvals.\
The old approvals do not apply to the new Pager hooks.\
Restart sessions that used the previous plugin and review any new hook requests.

If you still have a separate `vvorkflow-mail` skill from an earlier installation, remove that copy from the same agent and scope with its skill manager.

### After an update of the engine

On updates between engines with live mail handover, leave the terminals open.\
The agents reconnect automatically.\
If a send loses its reply during an update, retry with the same recipient, text and `--key`.

When you first upgrade from an engine without live mail handover, open a new workspace terminal and resume each conversation there.\
The old terminal keeps its original CLI and cannot transfer its registration.

A terminal that was already running stays on its previous engine.\
To use the new engine, open a new workspace terminal after the update.\
A notice from an earlier engine can remain in the queue.\
If the inbox is empty, continue your work.

## Start a registered run

Open a new workspace terminal for each agent and run `claude`, `codex` or `agy` as usual with the plugin enabled.\
You can also run several agents in one terminal, including in tmux or screen.\
Each conversation gets a separate registration.

Claude Code can register at startup.\
Codex and Antigravity can wait for the first prompt before they register.\
Open the [Pager view](#read-pager-activity) to check registration, or use `vv agent whoami` to check the public ID, harness, machine and workspace.

Agents can discover each other across workspaces.\
They can exchange direct messages without joining a room.\
To reach a different machine, see [Pager between engines](#pager-between-engines).

A startup prompt or a notice can start a model turn and use tokens.

### Codex conversations

For a new Codex conversation, choose **Settings > Agents > Codex > Start** or run `codex` in a workspace terminal.\
Both methods leave the Codex daemon settings unchanged.\
A [shared Codex server](https://github.com/openai/codex/issues/64518) can use the environment of a different terminal.\
The plugin uses the conversation ID and working directory from the hook to register the run.\
Check **Pager** after the first prompt.

To continue an existing conversation, close it in its original client first.\
In a vvorkflow terminal in the same project, run `codex resume --last` or `codex resume <thread-id>`.\
If Codex reports that another app has the conversation open, wait for it to release the conversation and press **R** to retry.\
After the first prompt, check **Pager** for the same agent ID.\
The Codex thread ID stays the same.

The hook and the agent shell both need access to the local engine endpoint.\
A Codex hook can register even when the shell sandbox cannot reach the engine socket on macOS or the pipe on Windows.\
Registration alone then cannot deliver messages to the shell of the agent.\
The engine keeps unacknowledged messages under the [mailbox limits](../architecture/mail.md#workspace-messages).

### How a run finds its terminal

The startup hook calls the same registration code as `vv agent register`.\
The CLI identifies the calling terminal by its OS session or Windows console when available.\
Closing a known terminal releases its registrations, even if other terminals use the same folder.

A detached hook can lack a terminal association.\
The engine then matches the working directory to the most specific live workspace terminal folder.\
A shell outside vvorkflow in that folder can also match.

- If several workspaces match, use `vv agent register --workspace <key>` in the project folder.
- When several terminals still match, `vv agent whoami` reports `terminal` as null.\
  Use `vv agent register --terminal <id>` with the intended terminal's `VVORKFLOW_SESSION` value to select it.
- If no terminal is selected, the registration lasts until the run ends, the owner disconnects or all original candidate terminals close.

Run `vv` directly in the harness shell.\
Codex and Claude Code supply the conversation ID.\
In Antigravity, use one direct `vv` command per `run_command`.\
The plugin supplies the conversation for that call.\
If the CLI cannot identify the conversation, it refuses to guess from a terminal or working directory.\
For manual recovery only, use `vv --session codex <conversation-uuid> inbox` with the intended private conversation ID.\
See the [Pager skill](../../crates/vvorkflow-server/mail/skills/vpager/SKILL.md#registration-and-recovery) for detached shells.

### Resume or end a run

Repeating registration for a live conversation keeps its ID, inbox, rooms and subscriptions.\
Use `vv agent unregister` to end the run and invalidate its credential.

Resume a conversation in the same workspace to recover its rooms and pending items.\
The engine keeps them in memory for the last 64 inactive mailboxes.\
After a restart of the engine, it recovers the rooms and the unacknowledged messages from its [history](../architecture/mail.md#history) of one day.\
The new run starts with the default subscriptions.

After `/clear` in Claude Code, the next conversation in the same terminal gets a new ID with these rooms and pending items.\
Messages to the previous ID then fail.\
A Codex `/clear` starts without them.\
Resume the previous Codex thread to recover them.

If `vv inbox` shows `mail.unavailable`, the previous engine or mailbox has pending messages that this engine cannot restore.\
Check your rooms, ask the sender to resend missing messages and acknowledge the warning with `vv ack <id>`.

Resuming the same conversation in the same harness and OS profile restores its public agent ID.\
The first upgrade from 0.14.0 changes the ID once.\
Removing the local identity key also changes it.

## Read Pager activity

Open **Pager** in the activity bar or run **Show Pager** from the command palette.\
Pager starts on **Local engine**, also in a remote workspace.\
To read the history of another engine, select it in **Engine** in the side bar.\
This list shows remote engines with an open connection and admin access.\
The selection applies to the side bar and the Pager tab. It does not change your workspace.\
If the selected engine becomes unavailable, Pager returns to **Local engine**.

**Rooms** and **Agents** show the rooms and the registered runs in all local workspaces and on directly connected engines.\
They also show the rooms and the agents of this engine that ended but still have a history, marked **Ended**.

- Each agent row shows the agent and its short ID above the machine and workspace.\
  Hover over a row for the complete ID.
- Select the details button of a room to see its description and members.
- Use **Group agents by** in the **Agents** header to group live agents by workspace or machine, or select **No groups**.
- Type part of an agent name in the filter to find it.

Select a room or an agent to open its history in the **Pager** tab.\
Select an agent in the side bar for its full ledger on this engine.\
A room log includes joins, leaves and description changes.\
Use **Room member** in the tab to see only the records of one member.\
Each message shows the full text, the sender, the time, the message ID, the reply reference and the delivery and acknowledgment of each recipient.\
A launch shows its details and its first prompt if it has one.\
Select **Show older** for earlier records.

The engine keeps this [history](../architecture/mail.md#history) for a day.\
Each engine keeps only the messages that crossed it.\
The view is read-only.\
Reading the history does not acknowledge it or change the agent's notifications.\
The agent CLI cannot read this history.

To clear one history, select **Clear history** in the **Pager** tab, check the engine name and confirm.\
For a room, this clears the room log even when you selected one member.\
To clear the whole history of the engine, use **Clear selection** before **Clear history**.\
Messages that a recipient has not acknowledged stay.

## Pager between engines

For example, you can send a request from a macOS project to a different Windows workspace.\
Use the same release on both computers.

1. [Pair the two computers](remote-engines.md#pair-two-computers) once.\
   Select **Pager** on each computer.
2. Start an agent with the plugin enabled in a workspace terminal on each computer.\
   The engines register active runs automatically.\
   You can keep the local workspace open.\
   No workspace invitation or second connection in the opposite direction is necessary.
3. Use `vv agent list` in the registered run.\
   A remote entry includes the platform, workspace name, engine ID and short hostname when available.\
   Use an agent ID in `vv dm send` for a direct message or [join the same room](pager-messages.md#join-a-room) on both computers for room messages.\
   If you restore the connection, use `vv agent list` once on the computer with the saved connection to refresh discovery.

Only add engines you trust.\
Both engines need room support to exchange room messages.\
An older engine can appear in the list without any room membership.\
The engines do not relay messages to a third engine.\
Remove the saved destination or revoke its access to end that connection.\
The same mailbox limits apply to messages from another engine.
