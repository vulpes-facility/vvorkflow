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

## Start

```sh
pnpm install
pnpm dev
```

`pnpm dev` builds the engine process, `vvorkflow-server`, and opens the desktop app in a Tauri window.\
The local engine waits 5 minutes after its last client disconnects and all terminal sessions end.\
To skip this wait, turn on **Settings → Engine → Stop the local engine when idle**.\
A running terminal keeps the engine alive even after you close the app.\
An engine that accepts remote connections stays available even with no clients.\
The engine keeps the projects in `~/vvorkflow`.\
To use a different folder, set `VVORKFLOW_ROOT` to its absolute path, as `.env.example` shows.\
To open only the web UI in a browser, run `pnpm --filter @vvorkflow/desktop dev:web`.

## Android preview

Use the [Android client](docs/architecture/android.md) with the desktop app from the same release.\
The 0.12 releases use protocol 12.\
Version 0.11.0 predates the new pairing handshake.\
The preview targets ARM64 Android devices and uses the installed Android System WebView.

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

3. On the PC, open **Engines**, enable **Remote connections** and select the PC address and port on your private network.\
   Use a route the phone can reach, for example a Tailscale address.\
   Select **Allow pairing** and enter that address and port in the app on the phone.
4. Compare all eight digits.\
   If they match, select **Read files** on the PC and confirm on both devices.\
   Select **Change files** to save text or **Run terminals** to control shells.\
   A shell runs with the permissions of the PC user.
5. Select a workspace under **Recent** or a folder under **Projects**.\
   **Files** opens text files and keeps drafts on the phone.\
   **Terminal** opens an existing session or starts one in a project folder.\
   Back leaves the shell running.

For the automated check, use a dedicated ARM64 emulator with the debug APK installed and a macOS or Linux host.\
Run `VVORKFLOW_ANDROID_SERIAL=emulator-5554 pnpm --filter @vvorkflow/desktop android:check` with its actual serial.\
The check restarts the debug app, grants local network access on Android 17 and pairs it with a temporary loopback PC engine.\
To test the packaged engine, also set `VVORKFLOW_ANDROID_PC_BUNDLE` to the absolute path of your `vvorkflow Preview.app`.\
The engine runs with a temporary home, projects root and device identity.\
It checks workspace isolation, versioned saves, draft recovery, terminal continuity, reconnection and a change to read-only access during an edit.

## Find files, search and review changes

- Press `Cmd+P` on macOS or `Ctrl+P` on Windows and Linux to open a file by name or path.
  Add Shift to open the command palette.
- In a text editor, press `Ctrl+G` to go to a line and `Ctrl+Alt+B` to return to a previous location.
  Change these shortcuts in **Settings** under **Keyboard shortcuts**.
- In Explorer, select **Copy** and then **Paste…** within the same worktree.
  You can also use `Cmd+C` and `Cmd+V` on macOS or `Ctrl+C` and `Ctrl+V` on Windows and Linux.
  Confirm the new name to copy the saved file or folder.
  Drag an entry to a folder and confirm **Move** to change its path.
- Open Search with `Cmd+Shift+F` on macOS or `Ctrl+Shift+F` on Windows and Linux.
  Use **Filters** to select a worktree or folder, include `**/*.{ts,tsx}`, exclude `**/*.test.ts`, or include Git-ignored files.
  Press `Shift+Enter` for a line break.
  Review the matches before you confirm **Replace All**.
  The app skips files with unsaved edits or changes since the search.
- Create and remove linked worktrees with Git or another external tool.\
  Explorer automatically opens registered worktrees inside the project, including `.claude/worktrees/<name>`, and under `.worktrees` in the projects root.\
  Change the local folder in **Settings** under **Git worktrees**.\
  For a checkout elsewhere, select **Open linked worktree…** in Explorer and confirm the path.\
  Use **Forget** in Settings to stop opening that path automatically.\
  A remote engine excludes paths outside its projects root.
- Press `Ctrl+Shift+G` to open Source Control.
  Select a worktree, inspect each diff, stage or unstage files, and commit the staged changes.
  Select a file under **Changes** to compare the index with the saved file.
  Select it under **Staged Changes** to compare HEAD with the index.
  Use the file icon to edit the file.
  In a diff for a modified text file, choose **Select lines**.
  Check individual changes or a complete hunk and select **Stage selected lines** or **Unstage selected lines**.
  Expand a commit under **Recent Commits** to compare its files with its first parent.
  Choose **Graph** to see merges and branch tips.
  Expand one commit, choose **Set as comparison base**, then expand another commit and select a changed file.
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

Open **Agents** in the activity bar to see where the connected engine finds Claude Code, Codex and Antigravity.\
Select **Configure** to save a program path or command and its start arguments for that engine.\
These preferences do not change your shell.\
Under **Project files**, choose a worktree to open files such as `CLAUDE.md`, `AGENTS.md` or `.codex/config.toml` in the editor.

### Account usage

For a detected program, **Agents** shows the remaining allowance for each period and the reset time on your computer.\
The window keeps the last report in memory when you leave **Agents**.\
Expand the update time to see when the report expires, the account scope and any token or cost figures.\
The report expires at the first reset or after 15 minutes, whichever comes first.\
Return to **Agents** to refresh expired reports, or select **Refresh** next to one report to read it now.\
The refresh button next to the engine name checks all paths and reports.\
If a read fails, **Stale** identifies the last available figures.\
A custom start command cannot supply usage.

Codex and Antigravity use the account on the connected engine.\
To send [Claude Code status line data](https://code.claude.com/docs/en/statusline), start Claude Code in a workspace terminal.\
If you have no status line, you can use this command as the `statusLine.command` value in a Bash shell.

```sh
if [ -n "$VVORKFLOW_CLI" ]; then "$VVORKFLOW_CLI" usage claude; fi
```

If you already use a script, keep it.\
For example, in a Bash status line script that reads its input into `input`, add this after the read.

```sh
if [ -n "$VVORKFLOW_CLI" ]; then
  printf '%s' "$input" | "$VVORKFLOW_CLI" usage claude >/dev/null
fi
```

For a pipeline, `"$VVORKFLOW_CLI" usage claude --passthrough` copies its input to the next command unchanged.\
On PowerShell, use `& $env:VVORKFLOW_CLI usage claude` for the same adapter.\
The engine receives only numeric fields from the status line.\
The app never changes Claude Code settings or starts a model turn to read limits.

## Read agent mail

Open **Mail** in the activity bar or run **Show Mail** from the command palette.\
The list shows registered runs in the active workspace and runs on directly connected engines.\
Select a run to filter its messages.\
Select a message to read the full text, sender, recipient, time and reply reference.

The view is read-only.\
Opening a message does not acknowledge it or change the agent's notifications.\
The engine keeps the last 256 deliveries across its workspaces in memory.\
You see only deliveries that involve the active workspace.\
The record can outlive the agent until it leaves this list or the engine stops.\
The agent CLI cannot read this history.

## Send messages between agents

### Install the workspace mail plugin

Version 0.9.0 and later support an optional [plugin](plugins/vvorkflow-mail) for terminal launches.\
Version 0.8.0 supports the [CLI launcher](#start-a-registered-run) only.\
Install the plugin on the computer that runs the engine.

In a local workspace, open **Agents** and select **Install** next to **Mail plugin**.\
One terminal lists the detected agents that need an installation or update.\
It skips custom commands.\
Enter one or more numbers separated by spaces, or enter `all` for all listed agents.\
Press Enter without a selection to cancel.\
Read the result and press Enter to close the terminal and refresh the versions.

Expand **Mail plugin** to check the versions.\
The previous `vvorkflow` marketplace does not count as an installation from `vulpes`.\
The plugin includes the shared mail skill and the registration and notification hooks for each agent.\
Installing the skill alone does not set up these hooks.

The only source is the [organization marketplace](https://github.com/vulpes-facility/claude-plugins).\
The installer first checks the source, plugin path and version in a temporary profile.\
If the listing is missing, the version is too old or a different repository uses the name `vulpes`, keep your existing plugin.\
You can use the [CLI launcher](#start-a-registered-run) while the plugin is unavailable.

Codex installs only `vvorkflow-mail@vulpes`.\
If your local organization catalog predates this entry, the installer stops before changing your current plugin.\
Review the source in Codex before refreshing the catalog.\
The command `codex plugin marketplace upgrade vulpes` can also update other plugins from that marketplace.

If you select an agent with `vvorkflow-mail@vvorkflow`, the installer disables the previous plugin before it installs `vvorkflow-mail@vulpes`.\
It removes the previous plugin only after the agent reports one working version.\
If installation fails, check the terminal for the result of the recovery.\
The installer leaves other plugins and marketplace registrations in place.\
Antigravity installs from the verified plugin directory, using the same entry in the public catalog.

Review the hooks before enabling them.\
For mail during a Codex turn, use version 1.2.0 or later of the mail plugin and a new terminal from the updated engine.\
In `/hooks`, review `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `Stop`, `Interrupt` and `SessionEnd` from `vvorkflow-mail@vulpes`.\
Each command MUST run the bundled CLI with `msg hook codex` only when the terminal provides the CLI and mailbox key.\
The four turn hooks also require `VVORKFLOW_CODEX_TURN=1`, which the engine sets in new workspace terminals.\
Codex can receive the notice after the current model request and tool calls finish.

Acknowledge each message after you handle it.\
Use `"$VVORKFLOW_CLI" msg ack <id>` in a Unix shell or `& $env:VVORKFLOW_CLI msg ack <id>` in PowerShell.\
Replace `<id>` with the message ID from `msg inbox`.\
Keep the normal output so Codex can wait for the next batch in the same turn.\
When the last acknowledgment empties the inbox, the CLI tries to withdraw the pending notice that belongs to this run.\
There is no manual reset.

Open a new workspace terminal after an update.\
A terminal that was already running stays on its previous engine.\
A notice from an earlier engine can remain in the queue.\
If the inbox is empty, continue your work.

Older terminals and the `msg run codex` launcher use queued notices, which can wait for the turn to end.\
Codex uses a PowerShell hook on Windows and a shell script on macOS and Linux.\
Open a new vvorkflow workspace terminal for each agent and run `claude`, `codex` or `agy`.\
The plugin uses the bundled CLI, with no MCP server.\
Open the Mail view to check registration.\
Claude Code can register at startup.\
Codex and Antigravity can wait for the first prompt before they register.\
The terminal environment and the engine socket must reach both the hook and the agent's shell commands.

A [shared Codex server](https://github.com/openai/codex/issues/64518) can use the environment of a different terminal.\
For a new conversation, open a workspace and choose **Agents** → **Start Codex with mail**.\
This action uses the detected executable with `--no-daemon` for one session.\
It requires the mail plugin and is available when the engine supports the action and Codex has no custom command.\
Ordinary terminals and the shared server keep their current settings.

To continue an existing conversation, close it in its original client first.\
In a vvorkflow terminal in the same project, run `codex --no-daemon resume --last` or `codex --no-daemon resume <thread-id>`.\
If Codex reports that another app has the conversation open, wait for it to release the conversation and press **R** to retry.\
After the first prompt, check **Mail** for the new run ID.\
The Codex thread ID stays the same.

A Codex hook can register even when the shell sandbox cannot reach the engine socket on macOS or the pipe on Windows.\
If `msg inbox` reports `Operation not permitted` or `Access is denied`, use the [CLI launcher](#start-a-registered-run) in a new terminal.\
The Codex launcher uses MCP tools for that session only.\
Codex can ask for approval of `ack`.\
Check the message ID before you allow the call.\
If the policy blocks that call, the message stays in the inbox.\
Keep sandbox protections in place.\
The plugin and the launcher do not both register the same launch.

### Workspace mail instructions

The [mail skill](plugins/vvorkflow-mail/skills/vvorkflow-mail/SKILL.md) is part of the plugin.\
The CLI launcher uses the same source for its temporary Claude Code plugin.\
Install the plugin from one marketplace only.\
If an earlier setup also installed a separate `vvorkflow-mail` skill,
remove that copy from the same agent and scope with its skill manager.\
A skill alone cannot register a mailbox or deliver notices.

### Start a registered run

Open a new workspace terminal for each agent.\
Agents on one engine share mail only in the same workspace.\
To reach a different machine, see [Mail between engines](#mail-between-engines).
Run one of these commands in each terminal.
The matching program must be on the shell's PATH.

```sh
"$VVORKFLOW_CLI" msg run claude
"$VVORKFLOW_CLI" msg run codex
"$VVORKFLOW_CLI" msg run agy
```

PowerShell uses `& $env:VVORKFLOW_CLI msg run codex`.
Without a plugin, starting a program directly leaves it out of the mailbox.
The launcher prints the public ID of this run.
Two instances of the same program have different IDs.

- Claude Code loads a monitor plugin for the interactive session.
- Codex uses the vvorkflow MCP tools.
  The initial prompt asks it to call `list` once to subscribe the current thread.
  A new thread needs a new launch.
- Antigravity starts with a prompt to run `msg wait` as a background task.
  The wait ends on the first pending batch.
  After it handles and acknowledges the batch, the agent must start another wait.
  If the command stops or the agent does not start it again, ask it to rearm the wait.

The tools may ask for workspace trust or command permission.
The launcher does not change the global settings of any agent.
A startup prompt or a notice can start a model turn and use tokens.
The engine sends one fixed notice when an empty inbox gets mail.
The recipient must request the body separately.
Treat it as untrusted data.
Never send secrets.

For example, ask Claude Code to run these commands in its shell.
Replace each placeholder with the ID from the previous output.
The Codex plugin uses the same CLI commands.\
The Codex launcher provides equivalent MCP tools.

```sh
"$VVORKFLOW_CLI" msg list
"$VVORKFLOW_CLI" msg send "<peer-id>" review-1 "The review is ready."
```

On the receiving side, reply only if needed, before acknowledging the message.

```sh
"$VVORKFLOW_CLI" msg inbox
"$VVORKFLOW_CLI" msg reply "<message-id>" review-answer-1 "Thanks."
"$VVORKFLOW_CLI" msg ack "<message-id>"
```

Use the same key for retries of the same send.
If `ack` reports more pending messages, read the inbox again.
The inbox ends with the receiving run. The separate [Mail view](#read-agent-mail) keeps recent deliveries.
See [Workspace mail](docs/architecture/mail.md#workspace-mail) for limits and delivery rules.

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
The app reconnects to the live terminals of the earlier local engine.\
Restarting the computer that runs the engine ends those processes.\
You can still recover files and drafts from the workspace backup.

## Local files

In the Explorer, right-click a file or press Shift+F10 to open its menu.\
**Open in default app** opens the file on disk and keeps unsaved edits in vvorkflow.\
To see a file or folder in its parent folder, select **Reveal in Finder** on macOS, **Show in File Explorer** on Windows, or **Show in File Manager** on Linux.\
These actions are available only with the local engine.

## Mail between engines

Use matching desktop and engine builds on both computers for two-way pairing.\
For example, you can send a request from a macOS project to a different Windows workspace.

1. [Pair the two computers](#pair-two-computers) once.\
   Select **Agent mail** on each computer.
2. Start the plugin or the CLI launcher in a workspace terminal on each computer.\
   The engines register active runs automatically.\
   You can keep the local workspace open.\
   No workspace invitation or second connection in the opposite direction is necessary.
3. Use `msg list` in the registered run.\
   A remote entry includes the platform, workspace name and engine ID.\
   Use the run ID in `msg send` as usual.\
   If you restore the connection, use `msg list` once on the computer with the saved connection to refresh discovery.

Only add engines you trust.\
All registered runs on the two engines can exchange mail across workspaces while connected.\
The engines do not relay mail to a third engine.\
Remove the saved destination or revoke its access to end that connection.\
Each recipient retains previously delivered mail until acknowledgment or exit.

## Remote engine

The engine can run headless on a remote machine with [remote access](docs/architecture/peers.md#remote-access) enabled.\
The app and the remote engine MUST use the same protocol version (currently 12).\
When you update from protocol 11 or earlier, rebuild the remote engine from the same release as the app.

### Network access

The owner controls which devices can reach the engine.\
For connections between computers, we recommend a private [WireGuard](https://www.wireguard.com/) network such as [Tailscale](https://tailscale.com/docs/concepts/what-is-tailscale).\
Limit access to the intended devices and ports with firewall rules or [Tailscale grants](https://tailscale.com/docs/features/access-control/grants).\
On a home network, check the router's inbound rules, port forwards and IPv6 firewall.\
[NAT alone does not guarantee isolation](https://www.rfc-editor.org/rfc/rfc4864.html#section-2.2).

### Pair two computers

On both computers, select the engine name in the status bar to open **Engines**.\
You can also open **Settings > Engine > Manage engines**.

1. Turn on **Remote connections** on each computer.\
   On first use, select the local IP address and port of that computer and select **Turn on**.\
   For Tailscale, select the address of this computer on your private network.\
   Select **Custom address…** to enter a different port.
2. On either computer, select **Allow pairing**.\
   The engine waits up to two minutes for a new device.\
   On the other computer, select **Pair a device**, enter a name and the displayed address, such as `wss://100.64.0.2:7879`, and select **Pair**.
3. Compare all eight digits on both computers.\
   If the codes differ or you did not start the request, select **Reject**.\
   On each computer, select what to share from that computer.\
   All permissions start off.\
   Terminal access lets the other device run commands with your OS account.
4. If the codes match, select **Codes match** on each computer within 90 seconds.\
   For mail, select **Agent mail** on both computers and keep the local workspaces open.\
   To use a remote workspace, give the other device file and terminal access on its host.\
   On the other device, select **Switch** and then **Switch window**.

**In use** identifies the engine of this window.\
**Refresh connections** checks mail status.\
**Mail idle** means that no local agent has registered.\
Older engines can show **Mail status unavailable**.

Use **Manage permissions** to change what this computer shares.\
Use **Forget device** to remove the local pairing and revoke its access.\
Turning off **Remote connections** stops incoming and outgoing traffic on this computer.\
The app keeps the paired devices and terminal sessions.\
Turning it back on lets an open window reconnect.\
While remote connections are on, the engine stays available after the last window closes.\
The app does not change your firewall rules.

### Connect directly with device certificates

The engine opens no network listener by default.\
Use the same OS account for setup and for the engine.\
Keep the configuration folder outside the projects root.

1. On the engine computer, run `vvorkflow-server device`.\
   From a source checkout, run `cargo run --locked -p vvorkflow-server -- device`.\
   This prints the public certificate, its SHA-256 fingerprint and the path to `trusted.json`.
2. On the app computer, turn on **Remote connections** in **Engines** and select **Advanced > Device certificate**.\
   Enter a name and an address such as `wss://100.64.0.2:7879`.\
   Select **Show this computer’s certificate**.\
   Copy the public certificate from each computer to the other through a trusted channel.\
   Verify both values before accepting them.\
   Never copy `device.json`.
3. On the engine computer, create the indicated `trusted.json` file in UTF-8.\
   Replace the placeholder below with the app computer's certificate on one line.\
   This example grants peer mail only.

   ```json
   [
     {
       "certificate": "<app computer public certificate>",
       "permissions": ["mail"]
     }
   ]
   ```

4. Start the engine with its own IP address and port.\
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
   For mail only, keep the app on the local engine.\
   For a remote workbench, grant the permissions below and select **Switch** and then **Switch window**.\
   Only the current window switches engines.

The engine checks the certificate of the connecting device.\
Each permission applies to that device across workspaces.

| Permission     | Operations |
| -------------- | ---------- |
| `mail`         | Exchange registered runs, messages and receipts between engines. |
| `files.read`   | Open projects and workspaces, read files, search, watch changes and inspect Git history and diffs. |
| `files.write`  | Create projects, modify files, apply Git changes and save workspace state. |
| `terminal`     | List profiles and agent programs, start a shell, attach to existing sessions, send input, resize and stop sessions. |
| `admin`        | Read owner activity in the Mail tab and shut down the engine. |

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

In the app, open **Engines** from the status bar and select **Advanced > Local forward**.\
Enter the engine name, the address `127.0.0.1:7878` and the token, then select **Add**.\
The app keeps the token in the credential store of your computer.

## Release

After a release or hotfix branch merges into `main`, release-please prepares a release pull request there.\
Its merge makes the tag `v<version>` and the release, and the release workflow puts the packages of each system in it: `.dmg`, NSIS, and `.deb` ([`docs/conventions/release.md`](docs/conventions/release.md)).\
The private updater key is in the secrets of the repository, and its public key is in `tauri.bundle.json`, as rule 3 of that file tells.\
`pnpm --filter @vvorkflow/desktop bundle` makes the packages of your computer, with no updater signature.

## Tasks

Run each task from the root.\
Turborepo runs it in each package.

| Command                                      | Result                                                                                                                                                    |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                   | Starts the desktop app with hot reload.                                                                                                                   |
| `pnpm build`                                 | Builds the web UI into `apps/desktop/dist`.                                                                                                               |
| `pnpm lint`                                  | Checks the format and runs the linters: Prettier, oxlint, Steiger, rustfmt, and clippy.                                                                   |
| `pnpm check-types`                           | Checks the TypeScript types.                                                                                                                              |
| `pnpm test`                                  | Runs the Vitest and Cargo tests.                                                                                                                          |
| `pnpm format`                                | Formats the TypeScript and Rust code.                                                                                                                     |
| `pnpm --filter @vvorkflow/desktop bundle`    | Builds the installable desktop app.                                                                                                                       |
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
├── Cargo.toml              The Cargo workspace
├── rust-toolchain.toml     The Rust version
├── pnpm-workspace.yaml     The pnpm workspace
└── turbo.json              The root tasks
```

## Generators

These commands made the scaffold.\
Use the same generators to add files.

| File or folder                                    | Command                                                                                                                 |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `package.json`                                    | `pnpm init`, then `pnpm runtime set node 26.13.0`                                                                       |
| `apps/desktop`                                    | `pnpm create vite@9.3.4 desktop --template react-compiler-ts`, in `apps/`                                               |
| FSD layers and slices                             | `pnpm dlx @feature-sliced/cli@1.0.0 <layer> <slice> -r src`, in `apps/desktop`                                          |
| shadcn components                                 | `pnpm dlx shadcn@4.23.0 init -t vite -b base -p nova`, then `pnpm dlx shadcn@4.23.0 add <component>`, in `apps/desktop` |
| `apps/desktop/src-tauri`                          | `pnpm tauri init --ci -A vvorkflow -W vvorkflow -D ../dist -P http://localhost:5173`, in `apps/desktop`                 |
| `crates/<crate>`                                  | `cargo new --lib crates/<crate>` for a library, or `cargo new crates/<crate>` for a program, at the root                |
| `Cargo.lock`                                      | `cargo generate-lockfile`                                                                                               |
| `lefthook.yml`                                    | The postinstall script of `lefthook`, after `pnpm approve-builds lefthook`                                              |
| `apps/desktop/.storybook`                         | `pnpm dlx create-storybook@10.6.6 --type react --builder vite --features docs a11y`, in `apps/desktop`                  |
| `apps/desktop/playwright.config.ts`               | `pnpm dlx create-playwright@1.17.139 --browser=chromium --browser=webkit --no-examples`, in `apps/desktop`              |
| `crates/vvorkflow-engine/tests/screens/*.out`     | `node crates/vvorkflow-engine/tests/screens/records.mjs`, except the records of real programs                           |
| `crates/vvorkflow-engine/tests/screens/*.screens` | `VVORKFLOW_UPDATE_SCREENS=1 cargo test -p vvorkflow-engine --test screens`                                              |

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

[MIT](LICENSE)
