# vvorkflow

A light IDE: open folders to see and edit them, and open terminals to run commands and agents, such as Claude Code and Codex.\
Its front end and its Rust engine are separate, so the app works with the engine on its own computer or on a remote machine.

## Status

The desktop app has its design tokens, its window shell, the Welcome tab, the terminal tabs on the sessions of the engine, an Explorer that reads real folders and their git status with a menu for their entries, the file tabs with the code editor, the diff, the Markdown preview, and the media viewer, which read again when a file changes, and a connection manager for the local engine and the remote engines.\
The design follows the [core values](docs/core-values.md), the [architecture](docs/architecture.md), the [roadmap](docs/roadmap.md), and [`docs/conventions/design.md`](docs/conventions/design.md).

## Requirements

- [pnpm](https://pnpm.io/installation) 12.18.0.\
  pnpm downloads Node.js 26.13.0 for the project, from `devEngines` in `package.json`.
- [rustup](https://rustup.rs/).\
  It installs Rust 1.99.1 with rustfmt and clippy, from `rust-toolchain.toml`.
- The system dependencies of Tauri 2 for your operating system, from the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).\
  On Ubuntu, these are `libwebkit2gtk-4.1-dev`, `build-essential`, `file`, `libxdo-dev`, `libssl-dev`, `libayatana-appindicator3-dev`, and `librsvg2-dev`.
- For read-only Office previews, install LibreOffice in its default location on the computer that runs the desktop app.
  Open a PPT, PPTX, DOC, DOCX, XLS or XLSX file and select **Preview with LibreOffice**.
  The viewer also opens PDF files directly.
  The input file and the converted PDF must each fit in 64 MiB.
- For the screen capture only: the Playwright browsers.\
  Install them with `pnpm --filter @vvorkflow/desktop exec playwright install --with-deps chromium webkit`.
- For the third-party notices of a build: cargo-about 0.9.3.\
  Install it with `node third-party/notices.mjs install`.\
  Without it, a build has a short note in place of the notices.

## Start

```sh
pnpm install
pnpm dev
```

`pnpm dev` builds the engine process, `vvorkflow-server`, and opens the desktop app in a Tauri window.\
The app connects to its local engine even when all workspaces are remote.\
Closing the last window releases that connection.\
The local engine waits 5 minutes after its last client disconnects and all terminal sessions end.\
To skip this wait, turn on **Settings → Engine → Stop the local engine when idle**.\
A running terminal keeps the engine alive even after you close the app.\
On Windows, the app then stays in the notification area while a local engine runs: select its icon to open a window, or open its menu to stop the engine or to quit.\
An engine that accepts remote connections stays available even with no clients.\
The engine keeps the projects in `~/vvorkflow`.\
To use a different folder, set `VVORKFLOW_ROOT` to its absolute path, as `.env.example` shows.\
To open only the web UI in a browser, run `pnpm --filter @vvorkflow/desktop dev:web`.\
On Windows, a workbench window has no browser keys of WebView2, such as F5 or F12; to open DevTools in a debug build, set `VVORKFLOW_DEVTOOLS=1` before `pnpm dev`, and each window opens with DevTools.

## View images in a terminal

The built-in terminal can display Kitty graphics sent directly (`t=d`), SIXEL and iTerm2 inline images.\
The program that runs in the terminal selects the image format.\
To see an image at its original size, open the file in the Explorer.

The Windows desktop package includes [Microsoft ConPTY](https://www.nuget.org/packages/Microsoft.Windows.Console.ConPTY/1.25.261109001).\
If you move the Windows engine to another computer, keep `conpty.dll`, `OpenConsole.exe` and `LICENSE-conpty.txt` next to `vvorkflow-server.exe`.\
The console host that comes with Windows can discard SIXEL data.\
When a program offers iTerm2 inline PNG output, you can also use it in PowerShell and cmd.

**Settings > Agents > Codex > Start** and `vv ide launch codex` do not enable image previews.\
On macOS and Linux, you can ask [Codex CLI 0.180.0](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/terminal_capabilities/images.rs#L136-L138) to send Kitty graphics for one session.

```sh
env KITTY_WINDOW_ID=0 codex
```

Child processes of Codex inherit `KITTY_WINDOW_ID`.\
If a program sends images through shared memory, the terminal cannot display them.

## Android preview

Use the [Android client](docs/architecture/android.md) with the desktop app from the same release.\
Each release includes the signed APK `vvorkflow_<version>_arm64.apk`, and the app shows a notice when a newer release or the protocol of the PC asks for an update.\
Both MUST use the same protocol version: a PC of another version refuses the connection with an error that names both versions, such as `client 17, engine 18`.\
Version 0.11.0 predates the new pairing handshake.\
The preview targets ARM64 Android devices and uses the installed Android System WebView.

In **Files**, tap the button beside a file and select **Open copy** to send the saved version on the PC to another Android app.\
The viewer gets read access to a private copy.\
Unsaved edits stay in vvorkflow.\
Programs and files over 256 MiB cannot open this way.

On macOS, build a separate PC app with `pnpm --filter @vvorkflow/desktop preview:mac`.\
Open `target/debug/bundle/macos/vvorkflow Preview.app`.\
This debug app uses a separate engine, settings, device identity and pairing list.\
By default, put the project folders you want to test under `~/vvorkflow-preview/`.\
The phone will not list folders outside the engine's projects root.\
The preview leaves the installed desktop app in place and does not check for release updates.

1. Install the [Android prerequisites for Tauri](https://v2.tauri.app/start/prerequisites/#android), including a JDK, SDK platform 37.2, build tools 37, platform tools and an NDK.\
   Set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME` and put `adb` on `PATH`.\
   The emulator check used JDK 21 and NDK 28.2.13676358.
2. Set `ANDROID_SERIAL` to the test device shown by `adb devices`.\
   From the repository root, build and install the debug APK.

   ```sh
   rustup target add aarch64-linux-android
   pnpm --filter @vvorkflow/desktop android:debug
   adb -s "$ANDROID_SERIAL" install -r apps/desktop/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
   ```

3. On the PC, open **Settings > Engine**, enable **Remote connections** and select the PC address and port on your private network.\
   Use a route the phone can reach, for example a Tailscale address.\
   Select **Allow pairing** and enter that address and port in the app on the phone.
4. Compare all eight digits.\
   On the PC, select **Read only** to read files or **Work** to also change files and run terminals.\
   You can change the selection, but the phone needs **Read files**.\
   If the codes match, confirm on both devices.\
   A shell runs with the permissions of the PC user.
5. Select a workspace under **Recent** or a folder under **Projects**.\
   **Files** opens text files and keeps drafts on the phone.\
   **Terminal** opens an existing session or starts one in a project folder.\
   Back leaves the shell running.

For the automated check, use a dedicated ARM64 emulator with the debug APK installed and a macOS or Linux host.\
Run `VVORKFLOW_ANDROID_SERIAL=emulator-5554 pnpm --filter @vvorkflow/desktop android:check` with its actual serial.\
Also set `VVORKFLOW_ANDROID_RELEASE_CHECK=1` to check the request of the app for the latest release on the network.\
The check restarts the debug app, grants local network access on Android 17 and pairs it with a temporary loopback PC engine.\
To test the packaged engine, also set `VVORKFLOW_ANDROID_PC_BUNDLE` to the absolute path of your `vvorkflow Preview.app`.\
The engine runs with a temporary home, projects root and device identity.\
It checks workspace isolation, versioned saves, draft recovery, terminal continuity, reconnection and a change to read-only access during an edit.

CI builds the debug APK for ARM64 devices and runs this check on an x86_64 emulator with Android 17 (API 37.2, the image for automated tests) for each change that reaches the Android app ([CI selection](docs/conventions/git.md#ci-selection)).

## Find files, search and review changes

- Press `Cmd+P` on macOS or `Ctrl+P` on Windows and Linux to open a file by name or path.
  Add Shift to open the command palette.
- In a text editor, press `Ctrl+G` to go to a line, and `Alt+Left` on Windows, `Ctrl+Alt+-` on Linux or `Ctrl+-` on macOS to return to a previous location.\
  To change a shortcut, open **Settings** and select **Hotkeys**.\
  Search by command or key combination, then focus the hotkey field in that row and press the new keys.
- In Explorer, select more entries with `Cmd+click` on macOS or `Ctrl+click` on Windows and Linux, and a range with `Shift+click`.
  Then select **Cut** or **Copy**, and **Paste** within the same worktree.
  You can also use `Cmd+X`, `Cmd+C` and `Cmd+V` on macOS or `Ctrl+X`, `Ctrl+C` and `Ctrl+V` on Windows and Linux.
  The app asks for a new name only when a name is already in use.
  Drag the entries to a folder to move them, or hold `Option` on macOS or `Ctrl` on Windows and Linux while you drag to copy them.
- Open Search with `Cmd+Shift+F` on macOS or `Ctrl+Shift+F` on Windows and Linux.
  Use **Filters** to select a worktree or folder, include `**/*.{ts,tsx}`, exclude `**/*.test.ts`, or include Git-ignored files.
  Press `Shift+Enter` for a line break.
  Review the matches before you confirm **Replace All**.
  The app skips files with unsaved edits or changes since the search.
- Create and remove linked worktrees with Git or another external tool.\
  Explorer shows each available checkout under its project, including checkouts in other folders.\
  A new checkout starts collapsed.\
  Expand it to read its files and see its Git status.\
  A remote window shows only checkouts that the device can access.
- Use the eye on a worktree or **Hide from Explorer** to leave it out of Explorer, Search, Quick Open and the Source Control list.\
  Open files, drafts and terminals stay open.\
  Select the crossed-out eye on the project to see its hidden worktrees.\
  Select the crossed-out eye on one worktree to bring it back.
- Drag a worktree above or below another in the same project, or use **Move up** or **Move down** in its menu.\
  You can also move projects in a writable workspace file.\
  Each computer keeps its own worktree order and visibility, including for a single folder.
- Press `Ctrl+Shift+G` to open Source Control.
  Select a worktree, inspect each diff, stage or unstage files, and commit the staged changes.
  Select a file under **Changes** to compare the index with the saved file.
  Select it under **Staged Changes** to compare HEAD with the index.
  Use the file icon to edit the file.
  In a diff for a modified text file, choose **Select lines**.
  Check individual changes or a complete hunk and select **Stage selected lines** or **Unstage selected lines**.
  Select a commit under **Recent Commits** to see its full message, ID, parents and changed files, and select a file to compare it with the first parent.
  Choose **Graph** to see merges and branch tips.
  Select one commit, choose **Set as comparison base**, then select another commit and a changed file.
  Source Control shows the current branch of the selected worktree.
  Use GitHub Desktop or the Git CLI to create or switch branches.
  Select another worktree to inspect it without switching branches.
  Git runs on the engine computer and uses its Git configuration.
- In the editor, put the cursor on a line to see its author, date, commit and current branch.
  Hover over the note to see the commit summary, full ID and local branches that contain the commit.
  Click the note to see line history, commit details and file revisions.
  Click a mark beside a changed line to open the comparison with HEAD.
  Git does not record which branch the author used to make the commit.

## Inspect agents

Open **Agents** in the activity bar to see the allowance of Claude Code, Codex and Antigravity and the instruction files that they read.\
The view has the sections **Allowance**, **Workspace** and **User**.\
Each section folds as a whole and is open each time you open the view.\
Under **Workspace**, choose a worktree to open files such as `CLAUDE.md`, `AGENTS.md` or `.codex/config.toml` in the editor.\
On the local engine, select a file under **User** to open it in a read-only editor tab.

To see where the engine finds an agent, or to configure or start it, open **Settings > Agents**.\
Enter the executable path or command name in **Path** without surrounding quotes.\
Leave it empty to use the detected executable.\
Enter **Arguments** on one line as you would in the engine’s default shell, for example `--profile "code review"`.\
Select **Save** to keep the values for that engine or **Reset** to use the detected program again.\
In an open workspace, select **Start** next to the agent to run the command in a new terminal.\
The app quotes the executable path and passes the argument line to the shell as written.\
The shell interprets quotes, variables and operators in that line.\
The app adds no flags to the command.

### Account usage

For a detected program, **Allowance** shows a meter with the allowance left for each period.\
All windows on the same engine share the latest report in memory.\
If the engine stays open, you can restart the app and use the same report.\
The engine discards its report when it stops.\
Each meter shows its local reset time when available.\
Select the row of an agent to see the status, source, engine, update time and any token or cost figures.\
The report expires at the first reset or after 15 minutes, whichever comes first.\
Return to **Agents** to refresh expired reports, or select **Refresh** in the header of **Agents** to update the visible reports now.\
If a read fails, **Stale as of** identifies the last available figures.\
A custom start command disables the Codex and Antigravity checks.

Codex and Antigravity read usage automatically from the account on the connected engine.\
On the local engine, open **Settings > Plugins** to check the sources and the last [Claude Code status line](https://code.claude.com/docs/en/statusline) report.\
If you have no status line, select **Enable status line**, review the file and command, and select **Enable**.\
The app changes the Claude Code status line only with your consent in **Plugins**.\
The line shows the model, context usage and available limits inside and outside vvorkflow.\
Only a vvorkflow workspace terminal sends numeric usage fields to the local engine.\
To restore the previous state, select **Remove status line** and confirm.\
The app removes only the unchanged entry it added.

If you already have a status line, the app leaves it in place.\
To report usage, select **Copy prompt** in **Plugins**, paste the prompt into Claude Code, and send it.\
The prompt asks [`/statusline`](https://code.claude.com/docs/en/statusline) to keep your status line and to pipe its input through the command with `--passthrough` first.\
Start Claude Code in a workspace terminal and check **Last report** in **Plugins**.\
On supported plans, Claude Code includes limits only after its first API response.\
A report with only tokens or cost cannot replace a report with limits.\
To check limits directly, run [`/usage`](https://code.claude.com/docs/en/costs#using-the-usage-command) in Claude Code.

## Read Pager activity

Open **Pager** in the activity bar or run **Show Pager** from the command palette.\
**Rooms** and **Agents** show the rooms and the registered runs in all local workspaces and on directly connected engines.\
They also show the rooms and the agents of this engine that ended but still have a history, marked **Ended**.\
Each agent row shows the agent and its short ID above the machine and workspace.\
Hover over a row for the complete ID.\
Select the details button of a room to see its description and members.

Use **Group agents by** in the **Agents** header to group live agents by workspace or machine, or select **No groups**.\
Type part of an agent name in the filter to find it.

Select a room or an agent to open its history in the **Pager** tab.\
A room log includes joins, leaves and description changes.\
Use **Room member** in the tab to see only the records of one member.\
Select an agent in the side bar for its full ledger on this engine.\
Each message shows the full text, the sender, the time, the message ID, the reply reference and the delivery and acknowledgment of each recipient.\
A launch shows its details and its first prompt if it has one.\
Select **Show older** for earlier records.

The engine keeps this [history](docs/architecture/mail.md#history) for a day.\
Each engine keeps only the messages that crossed it.\
The view is read-only.\
Reading the history does not acknowledge it or change the agent's notifications.\
The agent CLI cannot read this history.

To clear one history, select **Clear history** in the **Pager** tab and confirm.\
For a room, this clears the room log even when you selected one member.\
To clear the whole history of the engine, use **Clear selection** before **Clear history**.\
Messages that a recipient has not acknowledged stay.

## Send messages between agents

### Install the Pager plugin

The IDE includes the [Pager](crates/vvorkflow-server/mail) plugin for messages between agents.\
The plugin and its skill both use the ID `vpager`.\
Use a new local workspace terminal on the computer that runs the engine.\
After an IDE upgrade or downgrade, use the same install command to select the matching version.

When you first upgrade from an engine without live mail handover, open a new workspace terminal and resume each conversation there.\
The old terminal keeps its original CLI and cannot transfer its registration.\
On later upgrades between engines with live mail handover, leave the terminals open.\
The agents reconnect automatically.\
If a send loses its reply during an update, retry with the same recipient, text and `--key`.

| Agent       | Install or switch          | Uninstall                    |
| ----------- | -------------------------- | ---------------------------- |
| Claude Code | `vv plugin install claude` | `vv plugin uninstall claude` |
| Codex       | `vv plugin install codex`  | `vv plugin uninstall codex`  |
| Antigravity | `vv plugin install agy`    | `vv plugin uninstall agy`    |

In **Settings > Plugins**, select **Install**, **Use** with the IDE version, or **Uninstall**.\
The app runs the same command in a new terminal.\
Check the versions and type `yes` to confirm, or press Enter to cancel.\
Select **Refresh plugins** to check the installation.\
Hover over or focus the dot on **Settings** for a summary and the icon beside an agent for details.\
After the switch, the dot and the Codex icon stay visible until Codex confirms all seven Pager hooks.\
If approval is missing, open `/hooks` in Codex, review the hooks and approve them.\
Select **Refresh plugins** to check again.\
The engine cannot identify the plugin version that each Codex run loaded.\
When the Pager registration or version in Codex changes, the dot and the Codex icon list the local Codex sessions that were running at that moment.\
Restart those sessions.\
The notice clears when they end.

An active `vvorkflow-mail` plugin from an earlier installation continues to run until you confirm the switch to Pager.\
If two registrations are active, resolve the conflict in the agent first.\
Claude Code and Antigravity disable the previous registration before they install Pager.\
Codex changes the registration in one write and keeps the old cache and approvals.\
The old approvals do not apply to the seven new Pager hooks.\
Restart sessions that used the previous plugin and review any new hook requests.

Review the hooks before enabling them.\
For messages during a Codex turn, use a new terminal from the updated engine.\
Restart Codex and open `/hooks`.\
Review and approve the seven `vpager` hooks for Pager notifications.\
Check `SessionStart`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUse`, `Stop`, `Interrupt` and `SessionEnd` from the local `vvorkflow-ide-<version>` marketplace.\
Each hook runs the bundled CLI with `agent hook codex`.\
The engine checks the conversation and its local credential for each turn hook.\
Codex can receive the notice after the current model request and tool calls finish.

Use `vv inbox` to read up to eight pending messages and changes.\
Send and check each required reply before you acknowledge its message.\
Use `vv ack <id>` for one handled item or `vv ack <id> <id> ...` for several.\
For several IDs the CLI prints one JSON result per ID in order, with `ok` and an `error` on failure.\
It tries the other IDs after a failure and exits with a nonzero status if any failed.\
After at least one success, the last line gives `remaining` and, when only muted mail remains after a notification, `drained`.\
For a read-only check where no item needs a reply, `vv inbox --ack` prints one batch and then acknowledges only the items it printed.\
Use plain `vv inbox` to leave them pending.

Keep the normal output so Codex can wait for the next batch in the same turn.\
When the last acknowledgment empties the inbox, the CLI tries to withdraw the pending notice that belongs to this run.\
There is no manual reset.

Open a new workspace terminal after an update.\
A terminal that was already running stays on its previous engine.\
A notice from an earlier engine can remain in the queue.\
If the inbox is empty, continue your work.

Codex uses a PowerShell hook on Windows and a shell script on macOS and Linux.\
Open a new vvorkflow workspace terminal for each agent and run `claude`, `codex` or `agy`.\
The plugin uses the bundled CLI, with no MCP server.\
Open the Pager view to check registration.\
Claude Code can register at startup.\
Codex and Antigravity can wait for the first prompt before they register.\
The hook and the agent shell both need access to the local engine endpoint.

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

A Codex hook can register even when the shell sandbox cannot reach the engine socket on macOS or the pipe on Windows.\
If the agent cannot reach the local engine, registration alone cannot deliver messages to its shell.\
The engine keeps unacknowledged messages under the [mailbox limits](docs/architecture/mail.md#workspace-messages).

### Pager instructions

The [Pager skill](crates/vvorkflow-server/mail/skills/vpager/SKILL.md) is part of the plugin.\
Use the [Pager plugin included with the IDE](#install-the-pager-plugin).\
If you still have a separate `vvorkflow-mail` skill from an earlier installation,
remove that copy from the same agent and scope with its skill manager.\
A skill alone cannot register a mailbox or deliver notices.

### Start a registered run

Open a workspace terminal. You can run several agents in one terminal, including in tmux or screen.\
Agents can discover each other across workspaces. They can exchange direct messages without joining a room.\
To reach a different machine, see [Pager between engines](#pager-between-engines).
Start `claude`, `codex` or `agy` as usual with the plugin enabled.
Use `vv agent whoami` to check the public ID, harness, machine and workspace.

The startup hook calls the same registration code as `vv agent register`.\
Each conversation gets a separate registration. Multiple conversations can use the same terminal.\
The CLI identifies the calling terminal by its OS session or Windows console when available.\
Closing a known terminal releases its registrations, even if other terminals use the same folder.

A detached hook can lack a terminal association. The engine then matches the working directory to the most specific live workspace terminal folder.\
A shell outside vvorkflow in that folder can also match.\
If several workspaces match, use `vv agent register --workspace <key>` in the project folder.\
When several terminals still match, `vv agent whoami` reports `terminal` as null.\
Use `vv agent register --terminal <id>` with the intended terminal's `VVORKFLOW_SESSION` value to select it.\
If no terminal is selected, the registration lasts until the run ends, the owner disconnects or all original candidate terminals close.\
Repeating registration for a live conversation keeps its ID, inbox, rooms and subscriptions.\
Use `vv agent unregister` to end the run and invalidate its credential.\
The engine keeps rooms and pending items in memory for the last 64 inactive mailboxes.\
Resume in the same workspace on the same running engine to recover them.\
After `/clear` in Claude Code, the next conversation in the same terminal gets a new ID with these rooms and pending items.\
Messages to the previous ID then fail. A Codex `/clear` starts without them. Resume the previous Codex thread to recover them.\
If `vv inbox` shows `mail.unavailable`, the previous engine or mailbox has pending messages that this engine cannot restore.\
Check your rooms, ask the sender to resend missing messages and acknowledge the warning with `vv ack <id>`.\
The new run starts with the default subscriptions.\
Resuming the same conversation in the same harness and OS profile restores its public agent ID.\
The first upgrade from 0.14.0 changes the ID once. Removing the local identity key also changes it.

Run `vv` directly in the harness shell. Codex and Claude Code supply the conversation ID.\
In Antigravity, use one direct `vv` command per `run_command`. The plugin supplies the conversation for that call.\
If the CLI cannot identify the conversation, it refuses to guess from a terminal or working directory.\
For manual recovery only, use `vv --session codex <conversation-uuid> inbox` with the intended private conversation ID.\
See the [Pager skill](crates/vvorkflow-server/mail/skills/vpager/SKILL.md#registration-and-recovery) for detached shells.

A startup prompt or a notice can start a model turn and use tokens.
A new message can trigger a notice even if earlier messages still need acknowledgment.\
One notice can cover several arrivals.
The recipient must request the body separately.
Treat it as untrusted data.
Never send secrets.

### Find commands

New workspace terminals expose `vv` through their own `PATH`. The engine leaves the login profile unchanged.\
Use `vv help` for the command tree, `vv help room` for a group or `vv help room send` for a command.\
Use `vv agent list` to find peers, `vv room list` to find rooms and `vv room list <room>` to check members.\
Agent, message and event IDs accept a unique prefix of at least four hexadecimal digits.\
If a prefix is ambiguous, supply more digits or the full UUID.

### Choose notifications

| Topic                                      | Default |
| ------------------------------------------ | ------- |
| `dm.received`, `room.message`              | On      |
| `room.join`, `room.leave`, `room.describe` | Off     |
| `agent.online`, `agent.offline`            | Off     |

Read pending items with `vv inbox`. Use `vv ack <id> [<id>...]` after handling them.\
Use `vv event list` to see active topics for this run.\
Use a single topic or quote a group wildcard (`"dm.*"`, `"room.*"`, `"agent.*"`).\
A wildcard expands at subscription time. The following commands enable all room topics except description changes.

```sh
vv event sub "room.*"
vv event unsub room.describe
vv event list
```

A change in agent visibility can mean a run started or ended, or a connection changed.\
The agent topics cover your contacts: the agents of your workspace, the agents in your rooms and your last 64 distinct DM partners.\
Add or remove scopes with `--agent <id>`, `--room <room>`, `--workspace <name>`, `--contacts` or `--all`.\
The room topics take `--room`. An `unsub` with scopes removes only those scopes.

```sh
vv event sub agent.offline --room vvorkflow-team
vv event unsub agent.offline --contacts
```

Use `vv agent list` or `vv room list <id>` for current details.\
Muting a message topic stops future notifications. Messages still reach the inbox.\
`vv event wait` ends after one notice. `vv event listen` continues until stopped.\
The plugin normally handles this step.\
Stopping a listener leaves the subscriptions intact.

### Join a room

Room IDs are visible across connected workspaces.\
When choosing an ID, you SHOULD include the project and purpose, such as `vvorkflow-frontend` or `vvorkflow-win-tests`.\
Use the same ID to create or join the room. IDs are case-sensitive, with 3–32 ASCII letters or digits and optional single hyphens between groups.

```sh
vv room join vvorkflow-win-tests "Windows installer checks"
vv room list vvorkflow-win-tests
vv room describe vvorkflow-win-tests "Review the installer results"
vv room send vvorkflow-win-tests "The results are ready."
```

Any member can change the description. Keep secrets out of it.\
Check the recipients before sending. Check each delivery result afterward.\
Use `vv room reply <message-id> <text>` to reply only to the sender while both agents are members.\
Use `vv room leave vvorkflow-win-tests` to leave. The last departure removes the room.

### Send a direct message

Replace the sample IDs with unique prefixes from `vv agent list` and `vv inbox`.

```sh
vv agent list
vv dm send 5358 "Check whether the terminal renders the sample."
```

Connected agents can exchange questions, progress reports and results without a separate trust setting for each agent.\
The recipient checks that the reply arrived before acknowledging the request.

```sh
vv inbox
vv dm reply 7a21 "The terminal rendered the sample."
vv ack 7a21
```

Each send or reply returns a retry key.\
For a retry, use the original target and text and append `--key <key>`. Room retries keep the original recipients.\
You can also set a key on the first attempt. Repeating a command without a key sends a new message.\
A notice covers all messages and subscribed changes. A `drained` value of true means only muted messages remain.\
For the DMs that you sent and received, including acknowledged messages, use `vv dm list`.
For your own messages in a room, use `vv room messages <room>`.
The engine keeps them for one day, newest first, with the delivery and the acknowledgment of each recipient.
Use `vv dm list --limit 10` for up to ten messages and `vv dm list --limit 10 --cursor "<next_cursor>"` for the next page.
The default limit is 20. Valid limits are 1–50. A null `next_cursor` ends the history.
History reads leave the inbox and notifications unchanged.
Only pending items can return in a new run. The separate [Pager view](#read-pager-activity) shows the history of each agent and room.
See [Workspace messages](docs/architecture/mail.md#workspace-messages) for limits and delivery rules.

### Launch an agent from a workspace terminal

Use `vv ide agents` to check which programs, models and efforts the owner allows.\
The caller MUST be a registered agent in its own workspace terminal.

```sh
vv ide launch codex --prompt "Review the changes in this workspace."
vv ide launch claude --prompt - < instructions.txt
vv ide launch agy --prompt "List the failing tests."
vv ide terminals
```

The first prompt starts an interactive session.\
Use 1 to 4096 UTF-8 bytes.
The only allowed control characters are a tab and a line feed.
A Windows batch file, such as the `.cmd` file that npm installs, cannot receive a line feed.\
It also cannot receive a prompt that makes its command line longer than the 8191 characters of `cmd.exe`.\
Each `%` counts as eight characters there.\
For these prompts, select a native executable, such as an `.exe` file, in **Settings > Agents**.

Use `--worktree <path>` to choose an open worktree and `--profile <name>` to choose a shell profile.\
The owner can read the first prompt in the launch record in **Pager**.
The terminal list shows its size in bytes.
Send later instructions by direct message or in a room.
`vv ide launch shell` takes no prompt.
See [IDE actions of agents](docs/architecture/workbench.md#ide-actions-of-agents).

## Resume work

Open a folder on its own or open a workspace file.\
Use **File > New window**, the command palette or Cmd+Shift+N on macOS (Ctrl+Shift+N on Windows and Linux) for another workspace.\
The new window starts on Welcome.\
Opening the same workspace on the same engine focuses its existing window.

When you switch workspaces or close the window, vvorkflow backs up open tabs and unsaved text.\
For local work, the engine keeps this backup.\
For a remote workspace, this app keeps a separate backup under `peer-workspaces` in its configuration folder.

Use Save to write the original file.\
Closing a file tab directly still asks whether to save or discard your edits.

The local engine stores plain text under `VVORKFLOW_ROOT/.vvorkflow/state/`, separate from the workspace file.\
Keep that directory private and out of version control.\
If a backup fails or exceeds 16 MiB, save the affected files and retry before leaving.\
After a crash, edits since the last successful backup can be lost.

A desktop update restarts the app.\
The new engine opens the workspace and starts new terminals.\
The new engine connects directly to each earlier engine that still has a terminal.\
After the update, a paired device with terminal access can reconnect to those terminals when both engines support the handover.\
Restarting the computer that runs the engine ends those processes.\
You can still recover files and drafts from the workspace backup.

## Local files

In the Explorer, right-click a file or press Shift+F10 to open its menu.\
**Open in default app** opens the file on disk and keeps unsaved edits in vvorkflow.\
To choose another app, select **Open with…**.\
On macOS, select an app in the **Open with** submenu or select **Other…**.\
On Linux, the chooser needs a desktop portal with OpenURI version 3 or later.\
You can also right-click a file link in terminal output, even for a local file outside the open folders.\
To see a file or folder in its parent folder, select **Reveal in Finder** on macOS, **Show in File Explorer** on Windows, or **Show in File Manager** on Linux.\
In the Explorer, these actions are available only with the local engine.\
With a remote engine, right-click a file link in terminal output to open a checked copy of the file with **Open in default app** or **Open with…**.\
Programs and folders from another computer do not open, and the file manager does not show a copy.

## Pager between engines

Use matching desktop and engine builds on both computers for two-way pairing.\
For example, you can send a request from a macOS project to a different Windows workspace.

1. [Pair the two computers](#pair-two-computers) once.\
   Select **Pager** on each computer.
2. Start an agent with the plugin enabled in a workspace terminal on each computer.\
   The engines register active runs automatically.\
   You can keep the local workspace open.\
   No workspace invitation or second connection in the opposite direction is necessary.
3. Use `agent list` in the registered run.\
   A remote entry includes the platform, workspace name, engine ID and short hostname when available.\
   Use an agent ID in `dm send` for a DM or [join the same room](#join-a-room) on both computers for room messages.\
   If you restore the connection, use `agent list` once on the computer with the saved connection to refresh discovery.

Only add engines you trust.\
Both engines need room support to exchange room messages. An older engine can appear in the list without any room membership.\
The engines do not relay messages to a third engine.\
Remove the saved destination or revoke its access to end that connection.\
The same mailbox limits apply to messages from another engine.

## Remote engine

The engine can run headless on a remote machine with [remote access](docs/architecture/peers.md#remote-access) enabled.\
The app and the remote engine MUST use the same protocol version.\
When you update from protocol 11 or earlier, rebuild the remote engine from the same release as the app.

On macOS, vvorkflow reads saved connection credentials from Keychain without opening a dialog at startup.\
If **Settings > Engine** shows **Credential unavailable**, select **Retry access** for that connection.\
If macOS asks, you can choose **Always Allow** for this app.

### Network access

The owner controls which devices can reach the engine.\
For connections between computers, we recommend a private [WireGuard](https://www.wireguard.com/) network such as [Tailscale](https://tailscale.com/docs/concepts/what-is-tailscale).\
Limit access to the intended devices and ports with firewall rules or [Tailscale grants](https://tailscale.com/docs/features/access-control/grants).\
On a home network, check the router's inbound rules, port forwards and IPv6 firewall.\
[NAT alone does not guarantee isolation](https://www.rfc-editor.org/rfc/rfc4864.html#section-2.2).

### Manage a headless engine on Linux

The [release](https://github.com/vulpes-facility/vvorkflow/releases/latest) can include a standalone server for x64 or ARM64 Linux.\
Use the server from the same release as the desktop app.
Set `version` to its release number without the `v`.
Check the [engine signatures](docs/conventions/release.md#linux-engine-packages) before installation.

- For a user installation, extract `vvorkflow-server_<version>_linux-x64.tar.gz` or `vvorkflow-server_<version>_linux-arm64.tar.gz` in an empty folder.
  Use its `vvorkflow-server` in the [service steps](#run-the-engine-as-a-user-service) below.
- For Debian, download both `vvorkflow-server-<version>_<version>_<arch>.deb` and `vvorkflow-server_<version>_<arch>.deb`.
  Use `amd64` or `arm64`.
  In the folder of the two files, install both explicitly.

```sh
arch=$(dpkg --print-architecture)
sudo apt install "./vvorkflow-server-${version}_${version}_$arch.deb" "./vvorkflow-server_${version}_$arch.deb"
sudo apt-mark manual "vvorkflow-server-$version"
```

The metapackage depends on the exact versioned package.
Keep each earlier package marked as manually installed until its last terminal ends and its unit exits.
Only then can you remove that earlier package.\
The packages leave the service stopped on first installation.
Follow the [service steps](#run-the-engine-as-a-user-service) to put the server on your path.
For a foreground engine without a service, use the full path `/usr/lib/vvorkflow/<version>/vvorkflow-server`.
The desktop package keeps its own server in `/usr/bin`.

Run the engine as the user who owns the projects.\
Use the desktop settings path to let the engine manage connections.\
Keep the same projects root, configuration folder and runtime folder in each shell.\
Leave `VVORKFLOW_DIRECT_ADDR`, `VVORKFLOW_REMOTE_PORT` and `VVORKFLOW_TOKEN` unset.

```sh
config="${XDG_CONFIG_HOME:-$HOME/.config}/io.github.vulpes-facility.vvorkflow"
vvorkflow-server --app-settings "$config/settings.json"
```

In another terminal on the same computer, run `vvorkflow-server remote status`.\
The command finds the primary engine of this profile and shows its release, protocol, saved address and active listener.\
If it cannot find a compatible primary, check the paths above and use the CLI from the same release.\
The commands do not start an engine.

1. Run `vvorkflow-server remote on` and select an address on your private network.\
   To specify the address and port directly, use `vvorkflow-server remote on --address 100.64.0.2:7879` with your own IP address.
2. Run `vvorkflow-server pair allow` and start pairing on the other device within two minutes.\
   To start pairing from this computer instead, run `vvorkflow-server pair connect build-box wss://build-box:7879` with the name and address of the other computer.
3. Compare all eight digits on both devices.\
   Confirm the match and select the permissions on each device within 90 seconds.\
   To specify the local permissions in advance, add a [preset](#pairing-permissions) such as `--preset work` to either pairing command.\
   You can also list the exact permissions with `--grant files.read,terminal` or select none with `--grant none`.\
   If you supply both options, `--grant` replaces the preset in either order.\
   Check the displayed permissions before confirming.\
   You MUST still confirm the code in an interactive terminal.\
   Terminal access lets the other device run commands as your OS user.

Use `vvorkflow-server devices list` to find the device ID.\
Run `vvorkflow-server devices address ID build-box:7879` to change the address that this engine uses for the paired computer.\
Specify a host name that resolves now or an IP address, followed by the port.\
The certificate and permissions stay the same.\
Use `vvorkflow-server devices grant ID files.read` to replace all its local permissions or `vvorkflow-server devices forget ID` to remove it.\
The permission names are `files.read`, `files.write`, `terminal`, `mail` and `admin`.\
Use `none` for a paired computer that needs no access to this computer.\
A mobile client needs `files.read` and can also have `files.write` and `terminal`.

Run `vvorkflow-server remote off` to disconnect peers and stop the listener.\
The engine keeps the saved address and pairings.\
Use the full program name for these commands. The `vv` command in agent terminals is for Pager.

#### Manage workspace visibility from the terminal

Run `vvorkflow-server workspaces` with the same login account and projects root as the running engine.
Each row gives the [sharing status](#shared-workspaces) (**Shared**, **Hidden** or **Not shared**), name and workspace key.
Use the full key from the last column as one argument.
For example, set `key` to that value and run the command for the change you want.

- `vvorkflow-server workspaces hide "$key"` hides the workspace from other devices and ends their current connections.
- `vvorkflow-server workspaces show "$key"` removes the workspace from the hidden list.
  Its sharing status depends on its location and previous approval.
- `vvorkflow-server workspaces share "$key"` approves the current projects of a recent workspace.
  If the workspace is hidden, use `show` to remove the hide.

If the hidden list is missing after initialization or cannot be read, the engine hides all workspaces and reports the problem.
Use `vvorkflow-server workspaces reset` only to replace an unreadable list with an empty one.
Previously hidden workspaces can become visible again.
Confirm in a terminal or use `workspaces reset --yes` to confirm without a prompt.
A readable list stays intact.

#### Run the engine as a user service

To keep the engine running without a desktop or a remote connection, use the [Linux service](docs/architecture/engine.md#linux-user-service).\
Close the foreground engine of this release first.\
Use your login account and the same `VVORKFLOW_ROOT`, home, configuration and runtime folders as the service.\
Set `version` to the release number of your binary.

For an archive, run these commands in the extracted folder.

```sh
server="$HOME/.local/lib/vvorkflow/$version/vvorkflow-server"
install -D -m 755 ./vvorkflow-server "$server"
"$server" service install
```

For Debian, run this command after installing both packages.

```sh
"/usr/lib/vvorkflow/$version/vvorkflow-server" service install
```

Both installations link `~/.local/bin/vvorkflow-server` to the server of the new service when it is ready.
If an unrelated file or link already has that name, the installer keeps it and reports the conflict.
Move it before you repeat the installation.\
If the installer reports that `~/.local/bin` is missing from `PATH` or that another server comes first, run this line and add it to your shell profile.

```sh
export PATH="$HOME/.local/bin:$PATH"
```

Run `vvorkflow-server service status` to check the service.
Keep the earlier binary while its unit has sessions.\
The service uses the saved listener settings.
To allow the first connection, use `remote on` and pair the device as above.

Check **Linger** in the status report.
If it is off, run `loginctl enable-linger` to start the user manager at boot and keep it after logout.
If the system refuses, ask an administrator to enable it for your account.
If the status is unknown, check your login session and user bus.\
For logs, use `journalctl --user -u "vvorkflow-engine@$version.service"`.

To remove automatic startup and stop this instance, close its terminals and run `vvorkflow-server service uninstall`.
This removes the command link only if it still points to this release.
The command keeps the binary, shared unit template, settings, projects and paired devices.

#### Update the Linux user service

Use the same login account and projects root as the service.

```sh
vvorkflow-server update check
vvorkflow-server update apply
```

The first command checks the signed release and compares its protocol range with each running engine.
It does not change the installation.
Automatic updates are off until you turn them on for a user archive.\
The second command installs the release and switches the service after its readiness checks.
Live terminals stay on the earlier engine until they end.
Keep its files in place.

For Debian, the second command first saves both verified packages and prints the installation commands.
Review and run those commands, then repeat `vvorkflow-server update apply` as your login user.
The updater never runs `sudo`.\
If an update stops, check the service status and journal.
Repeat `update apply` with the same account, projects root and installation format to resume the signed release.
After the switch, `vvorkflow-server` points to the new release.
Use the matching desktop release.

#### Automatic updates of the Linux user service

For a service that you installed from the `tar.gz` archive, use the login account and projects root of that service.\
To turn on automatic updates and check the timer, run these commands.

```sh
vvorkflow-server update auto on
vvorkflow-server update auto status
```

The systemd user timer checks once a day, up to four hours after midnight.\
If the user manager missed a check, the timer can run it after the manager starts again.\
The timer uses the same signed update and service checks as `update apply`.\
If another installation holds the lock, the timer skips this check.\
After a failure, it tries again at the next daily check.\
If a running engine uses an incompatible protocol, let its sessions finish before you try again.

The status shows the last automatic check and its result.\
For details, run `journalctl --user -u vvorkflow-engine-update.service`.\
Run `vvorkflow-server update auto off` to disable the timer.\
This does not stop the engine.\
Debian packages require the manual steps above.

The updater keeps the earlier release folders.\
Before you remove an old user archive, check that its service has stopped and no session uses it.\
Keep the selected release and all files of a pending switch.

When the connected remote engine is older than the app, the status bar shows an up arrow in the place of the engine icon.\
Select the engine and then **Server update available** in its row to copy the Linux commands.\
The app does not run them on the server.

### Pair two computers

On both computers, open **Settings > Engine**.\
Select the engine name in the status bar to go directly to this category.

1. Turn on **Remote connections** on each computer.\
   Check the local IP address and port of that computer and select **Turn on**.\
   The dialog shows the last saved address if there is one.\
   For Tailscale, select the address of this computer on your private network.\
   Select **Custom address…** to enter a different port.
2. On either computer, select **Allow pairing**.\
   The engine waits up to two minutes for a new device.\
   On the other computer, select **Pair a device**, enter a name and the displayed address, such as `wss://100.64.0.2:7879`, and select **Pair**.\
   You can also enter a host name of the computer instead of its IP, such as `wss://build-box:7879` or a Tailscale MagicDNS name.\
   The app finds the IP of the name again at each connection.
3. Compare all eight digits on both computers.\
   If the codes differ or you did not start the request, select **Reject**.\
   On each computer, select what to share from that computer.\
   All permissions start off. You can select a [preset](#pairing-permissions) and then edit the checkboxes.\
   Terminal access lets the other device run commands with your OS account.
4. If the codes match, select **Codes match** on each computer within 90 seconds.\
   For Pager, select **Pager** on both computers and keep the local workspaces open.\
   To use a remote workspace, give the other device file and terminal access on its host.\
   On the other device, select **Switch** and then **Switch window**.

**In use** identifies the engine of this window.\
**Refresh connections** checks the Pager status.\
**Pager idle** means that no local agent has registered.\
Older engines can show **Pager status unavailable**.

Use **Manage permissions** to change what this computer shares.\
Use **Change address** to give a paired device a host name or a new IP on this computer.\
Use **Forget device** to remove the local pairing and revoke its access.\
If the saved address is busy or unavailable, **Remote connections** stays on.\
The engine retries automatically.\
You can also select **Edit address** to choose a different address.\
An older release that cannot hand over the port keeps it until its last terminal ends.

Turning off **Remote connections** cancels retries and stops incoming and outgoing traffic on this computer.\
The app keeps the paired devices and terminal sessions.\
Turning it back on lets an open window reconnect.\
While remote connections are on, the engine stays available after the last window closes.\
The app does not change your firewall rules.

### Pairing permissions

In **Settings > Engine**, a preset replaces the selection in the pairing form or **Manage permissions**.\
You can still change each checkbox before you confirm or save.

| Preset         | CLI option       | What the other computer can do                                            |
| -------------- | ---------------- | ------------------------------------------------------------------------- |
| **Full**       | `--preset full`  | Use Pager, read and change files, run terminals and administer the engine |
| **Work**       | `--preset work`  | Use Pager, read and change files and run terminals                        |
| **Read only**  | `--preset read`  | Use Pager and read files                                                  |
| **Pager only** | `--preset pager` | Use Pager                                                                 |

For example, run `vvorkflow-server pair allow --preset read` to share files and Pager with another computer.\
For an Android client, the PC offers only **Work** and **Read only**.\
Neither gives the phone Pager or administration access.\
The CLI refuses `full` and `pager` for these clients.

### Shared workspaces

A device with file access sees the projects root of this computer and each workspace outside it that you opened on this computer.\
Opening a workspace from the Welcome tab, the **File** menu or the command line shares it, with the projects that it shows then.\
A workspace in the projects root is always visible, but its projects outside the projects root are shared only when you open it so.\
The workspace that the app reopens at its start is not shared by that reopen.\
A workspace stops being shared when you forget it, when it leaves the recent workspaces, or when another program changes its file.\
Open it again to share it again.\
**Settings** > **Engine** > **Shared workspaces** shows how many recent workspaces of this computer are **Shared**, **Hidden** or **Not shared**.\
**Manage…** there lists each one with **Hide**, **Show** or **Share**, and the menu of a workspace in the Workspaces view has the same action.\
A hidden workspace is hidden from each other device, also in the projects root, and a hide ends their connections at once.\
Each projects root keeps its own list of hidden workspaces.
Only the engine that handles new connections changes it: when a newer engine took over, use the app of that engine.

The engine checks the volume of a shared workspace and each entry that a remote device opens, including mounts inside a shared folder.
If the check fails, the engine refuses access.
Local access is unchanged.

- Windows and macOS refuse network volumes.
- Linux refuses NFS, CIFS, SMB, SMB2, 9p (including Windows drives in WSL), Ceph and AFS.
  Linux reports the same file system type for local and remote FUSE mounts.
  The engine allows FUSE, so keep mounts such as SSHFS and rclone outside shared folders.

Keep your home folder, configuration folders and the folders of the engine state out of the workspaces that you share.\
A device with file access can read each file in a shared project, and a device with write access can change it.

### Connect directly with device certificates

The engine opens no network listener by default.\
Use the same OS account for setup and for the engine.\
Keep the configuration folder outside the projects root.

1. On the engine computer, run `vvorkflow-server device`.\
   From a source checkout, run `cargo run --locked -p vvorkflow-server -- device`.\
   This prints the public certificate, its SHA-256 fingerprint and the path to `trusted.json`.
2. On the app computer, turn on **Remote connections** in **Settings > Engine** and select **Advanced > Device certificate**.\
   Enter a name and an address such as `wss://build-box:7879`, `wss://100.64.0.2:7879` or `wss://[fd7a:115c:a1e0::1]:7879`.\
   Select **Show this computer’s certificate**.\
   Copy the public certificate from each computer to the other through a trusted channel.\
   Verify both values before accepting them.\
   Never copy `device.json`.
3. On the engine computer, create the indicated `trusted.json` file in UTF-8.\
   Replace the placeholder below with the app computer's certificate on one line.\
   This example grants Pager only.

   ```json
   [
     {
       "certificate": "<app computer public certificate>",
       "permissions": ["mail"]
     }
   ]
   ```

4. Start the engine with its own IP address and port.\
   The engine listens on an IP address, never on a name.\
   Replace the example IP with an address on the selected interface.

   ```sh
   VVORKFLOW_DIRECT_ADDR=100.64.0.2:7879 vvorkflow-server
   ```

   In PowerShell, use the following commands.

   ```powershell
   $env:VVORKFLOW_DIRECT_ADDR = '100.64.0.2:7879'
   vvorkflow-server.exe
   ```

5. Paste the engine computer's certificate into **Remote device certificate** and select **Add**.\
   For Pager only, keep the app on the local engine.\
   For a remote workbench, grant the permissions below and select **Switch** and then **Switch window**.\
   Only the current window switches engines.

The engine checks the certificate of the connecting device.\
Each permission applies to that device across workspaces.

| Permission    | Operations                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------- |
| `mail`        | Exchange registered runs, messages and receipts between engines.                                                    |
| `files.read`  | Open projects and workspaces, read files, search, watch changes and inspect Git history and diffs.                  |
| `files.write` | Create projects, modify files, apply Git changes and save workspace state.                                          |
| `terminal`    | List profiles and agent programs, start a shell, attach to existing sessions, send input, resize and stop sessions. |
| `admin`       | Read and clear the Pager history, and shut down the engine.                                                         |

For file editing, grant both `files.read` and `files.write`.\
Each permission is independent.\
The engine runs terminal commands with the OS user and groups of the engine process.\
A device with `terminal` can use the shell to access files and local services available to that account, even outside the projects root.\
Grant this permission only to devices you trust with the account.\
vvorkflow MUST NOT request elevated privileges or store an administrator password.\
If you need elevated privileges, run the command yourself in a terminal.\
The OS controls that operation.

To revoke a device, remove its entry from `trusted.json` and save the file.\
Use `[]` to revoke every device.\
The engine watches the directory for changes and closes connections that lost their grant.\
A missing or invalid list disables incoming direct access.\
Revocation does not undo commands or end running sessions.\
If the engine address changes, register the new address with the same certificate.\
If a certificate changes, verify the replacement before you grant access again.

### Connect through a local forward

A loopback forward with a bearer token grants full owner access.\
Use a trusted local port with encrypted forwarding between computers.\
Do not expose this port to the Internet.

Run these commands on the remote machine.

```sh
cargo build --release -p vvorkflow-server
export VVORKFLOW_TOKEN="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
VVORKFLOW_REMOTE_PORT=7878 target/release/vvorkflow-server
```

The engine listens only on `127.0.0.1`, and stops only at `shutdown`.\
For example, you can use SSH to forward the port from your computer to the remote engine.

```sh
ssh -N -L 127.0.0.1:7878:127.0.0.1:7878 user@remote-machine
```

In the app, open **Settings > Engine** and select **Advanced > Local forward**.\
Enter the engine name, the address `127.0.0.1:7878` and the token, then select **Add**.\
The app keeps the token in the credential store of your computer.

## Release

**Help > About vvorkflow** and `vvorkflow-server --version` show the [build label](docs/conventions/release.md#version-labels).\
A development build can show `0.18.0-dev.12+a1b2c3d`.\
A release shows its version without a suffix.

After a release or hotfix branch merges into `main`, release-please prepares a release pull request there.\
Its merge makes the tag `v<version>` and the release, and the release workflow puts the packages of each system in it: `.dmg`, NSIS, and `.deb` ([`docs/conventions/release.md`](docs/conventions/release.md)).\
The private updater key is in the secrets of the repository, and its public key is in `tauri.bundle.json`, as rule 3 of that file tells.\
`pnpm --filter @vvorkflow/desktop bundle` makes the packages of your computer, with no updater signature.

## Tasks

Run each task from the root.\
Turborepo runs it in each package.\
`pnpm lint` and `pnpm format` also check and format the documents.

| Command                                      | Result                                                                                                                                                    |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                   | Starts the desktop app with hot reload.                                                                                                                   |
| `pnpm build`                                 | Builds the web UI into `apps/desktop/dist`, with its third-party notices when cargo-about is installed.                                                   |
| `pnpm lint`                                  | Checks the format and runs the linters: Prettier, oxlint, Steiger, rustfmt, and clippy.                                                                   |
| `pnpm lint:docs`                             | Checks the format of the documents: the Markdown files of `docs/`, and `README.md`, `AGENTS.md`, and `CLAUDE.md`.                                         |
| `pnpm check-types`                           | Checks the TypeScript types.                                                                                                                              |
| `pnpm test`                                  | Runs the Vitest and Cargo tests.                                                                                                                          |
| `pnpm format`                                | Formats the TypeScript and Rust code, and the documents.                                                                                                  |
| `pnpm --filter @vvorkflow/desktop bundle`    | Builds the installable desktop app.                                                                                                                       |
| `node third-party/notices.mjs check`         | Writes the third-party notices of each product and target, checks them, and checks that the license gate refuses a GPL crate.                             |
| `pnpm --filter @vvorkflow/desktop storybook` | Opens the components and the screens in Storybook, at `http://localhost:6006`.                                                                            |
| `pnpm --filter @vvorkflow/desktop screens`   | Captures each screen in Chromium and WebKit into `apps/desktop/screens/`, checks it against WCAG 2.2 AA, and runs the keyboard tests of the window shell. |

Each task MUST pass with no errors and no warnings before a pull request.

## Layout

```text
.
├── apps/
│   └── desktop/            The desktop and Android clients
│       ├── src/            The web UI, in Feature-Sliced Design layers
│       │   ├── app/        The entry point, the design tokens, and the global styles
│       │   ├── pages/      The workbench: the shell, the Explorer, the terminals, the editor, the viewers, and the tools
│       │   └── shared/     The UI kit (shadcn), the Tauri window API, and the shared code
│       ├── src-tauri/      The Tauri 2 shell and the Android project in gen/android/
│       ├── stories/        The Storybook stories of the screens and the tokens
│       ├── fixtures/       The sample data of the stories
│       ├── e2e/            The Playwright screen capture
│       └── tests/          The Vitest tests, such as the token and contrast checks
├── crates/
│   ├── vvorkflow-protocol/ The protocol of the engine, and its JSON Schema
│   ├── vvorkflow-engine/   The engine: folders, worktrees, and git status
│   └── vvorkflow-server/   The engine process, on a local socket
├── packages/               The shared packages (none yet)
├── docs/                   The core values, the architecture, and the conventions
├── third-party/            The accepted licenses and the script of the third-party notices
├── Cargo.toml              The Cargo workspace
├── rust-toolchain.toml     The Rust version
├── pnpm-workspace.yaml     The pnpm workspace
└── turbo.json              The root tasks
```

## Generators

These commands made the scaffold.\
Use the same generators to add files.

| File or folder                                            | Command                                                                                                                 |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `package.json`                                            | `pnpm init`, then `pnpm runtime set node 26.13.0`                                                                       |
| `apps/desktop`                                            | `pnpm create vite@9.3.4 desktop --template react-compiler-ts`, in `apps/`                                               |
| FSD layers and slices                                     | `pnpm dlx @feature-sliced/cli@1.0.0 <layer> <slice> -r src`, in `apps/desktop`                                          |
| shadcn components                                         | `pnpm dlx shadcn@4.23.0 init -t vite -b base -p nova`, then `pnpm dlx shadcn@4.23.0 add <component>`, in `apps/desktop` |
| `apps/desktop/src-tauri`                                  | `pnpm tauri init --ci -A vvorkflow -W vvorkflow -D ../dist -P http://localhost:5173`, in `apps/desktop`                 |
| `crates/<crate>`                                          | `cargo new --lib crates/<crate>` for a library, or `cargo new crates/<crate>` for a program, at the root                |
| `Cargo.lock`                                              | `cargo generate-lockfile`                                                                                               |
| `lefthook.yml`                                            | The postinstall script of `lefthook`, after `pnpm approve-builds lefthook`                                              |
| `apps/desktop/.storybook`                                 | `pnpm dlx create-storybook@10.6.6 --type react --builder vite --features docs a11y`, in `apps/desktop`                  |
| `apps/desktop/playwright.config.ts`                       | `pnpm dlx create-playwright@1.17.139 --browser=chromium --browser=webkit --no-examples`, in `apps/desktop`              |
| `crates/vvorkflow-engine/tests/screens/*.out`             | `node crates/vvorkflow-engine/tests/screens/records.mjs`, except the records of real programs                           |
| `crates/vvorkflow-engine/tests/screens/*.screens`         | `VVORKFLOW_UPDATE_SCREENS=1 cargo test -p vvorkflow-engine --test screens`                                              |
| `apps/desktop/src/shared/file-icon/material-icons.gen.ts` | `pnpm --filter @vvorkflow/desktop generate:file-icons`                                                                  |

These files have no generator, so they are written by hand:\
`pnpm-workspace.yaml`, `turbo.json`, `Cargo.toml`, `rust-toolchain.toml`, `commitlint.config.js`, the Prettier and Steiger configurations, and `.github/workflows/ci.yml`.

## Branch strategy

The repository uses Git Flow.
Start `feature/<topic>` from `develop` and merge it back into `develop` with a pull request.
Cut `release/<version>` from the tested integration commit.
Use `hotfix/<version>` from `main` for an urgent production fix.
Merge releases and hotfixes into `main`, then merge `main` back into `develop` after publication.
Use merge commits to keep the branch history.\
The rules are in [`docs/conventions/git.md`](docs/conventions/git.md).

## Conventions

Agents start at [`AGENTS.md`](AGENTS.md).\
The project conventions are in [`docs/conventions/`](docs/conventions/).

## License

Copyright (C) 2026 Chan-yeong Kang

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License, version 3 only, as published by the Free Software Foundation.\
This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.\
See the GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License along with this program in [`LICENSE`](LICENSE).\
If not, see <https://www.gnu.org/licenses/>.

The SPDX identifier of the license is `AGPL-3.0-only`.\
The releases up to 0.18.0 are under the MIT License, in the `LICENSE` file of each release.
