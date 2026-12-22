# Roadmap

See the [architecture](architecture.md) for the design and [core values](core-values.md) for owner decisions.\
A feature stays in testing until the checks for its target platforms finish.

## Version 0.12

The [desktop release](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.12.0) includes the changes to Agents, workspace windows and peer connections.\
[Version 0.12.1](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.12.1) corrects a late Codex notice after the last acknowledgment.\
The Android client is a developer preview.

| Step                                                                | Scope                                                                                        | Status                |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------- |
| [M29 Agent plugins](#settings-and-agent-requirements)               | Register Claude Code, Codex and Antigravity from a workspace terminal.                       | In testing            |
| [M30 Cross-engine mail](#settings-and-agent-requirements)           | Exchange mail across workspaces on trusted engines.                                          | Done                  |
| [M31 Direct access](architecture/peers.md#direct-remote-access-m31) | Connect over WSS with device authentication and permissions on a network the owner controls. | In testing            |
| [M32 Agent usage](#agent-usage-m32)                                 | Show the remaining allowance and the next reset for each supported agent in the Agents tab.  | Done                  |
| [M33 Pager distribution](#m33-pager-distribution)                   | Use the organization marketplace and keep one skill for all three agents.                    | Published, in testing |
| [M34 Workspace windows](#m34-workspace-windows)                     | Open more than one workspace in separate native windows.                                     | Done                  |
| [M35 Peer connections](#m35-peer-connections)                       | Control all remote connections with one switch and grant access independently.               | In testing            |
| [M36 Android](#m36-android)                                         | Use PC workspaces, files and terminals from Android.                                         | Preview, in testing   |

The remaining checks cover [agent registration](#settings-and-agent-requirements), [notices in Antigravity](#m33-mail-distribution), [pairing a Mac and a Windows PC](#m35-peer-connections) and [a physical Android phone](#m36-android).

### Desktop updates

On Windows, the engine with the open terminal stayed active when the installer started the new engine.\
The update checks passed for [0.11.0 to 0.12.0](https://github.com/vulpes-facility/vvorkflow/actions/runs/49629628752) and [0.12.0 to 0.12.1](https://github.com/vulpes-facility/vvorkflow/actions/runs/49637018639).\
In the [Windows terminal check](https://github.com/vulpes-facility/vvorkflow/actions/runs/49641124491), a new command after the 0.12.1 update returned the same session ID as before the update.\
On macOS, the engines from the published apps kept the terminal tab, session ID and a shell variable across both updates.\
The macOS check also passed for a direct update from 0.11.0 to 0.12.1.\
Use a new workspace terminal to start a run on the updated engine.

### M33 Pager distribution

- Each IDE package MUST include its own mail plugin.\
  Each agent MUST load a single copy of the skill.\
  Limit the shared skill to commands, arguments, results and the steps to use them.\
  Keep [installation and updates](../README.md#install-the-pager-plugin) in the app and README.\
  See [workspace messages](architecture/mail.md#workspace-messages) for registration and delivery.
- **Agents** MUST show the installed version and the actions to install, switch or remove the plugin.\
  Each action MUST run the bundled CLI in a new local terminal.\
  The app MUST NOT approve hooks, install a separate skill or automatically replace a previous registration.
- Validate upgrades from the previous marketplace on macOS and Windows.\
  Verify that a changed skill invalidates the build cache and requires a version change for each agent.\
  Check registration, notices during long tasks, acknowledgment and cleanup for each supported host.

The [public catalog](https://github.com/vulpes-facility/agent-plugins/blob/main/.claude-plugin/marketplace.json) keeps the old plugin for existing installations.\
Tests in separate macOS and Windows profiles covered a new installation and an upgrade for all three agents.\
Each profile had one active copy after the upgrade.\
On both systems, updating the Codex mail plugin left the other installed plugin and its files unchanged.

The [Windows Antigravity check](https://github.com/vulpes-facility/vvorkflow/actions/runs/49648173689) used the published 0.12.1 engine and Antigravity CLI 1.5.31.\
It installed mail plugin 1.1.3 in a new account and upgraded the plugin from 1.1.1 to 1.1.3.\
To repeat the check, run **Update check** on `develop` and select the Antigravity option.\
The check uses no model account.\
Confirm notification, acknowledgment and the next notice during a live Antigravity task.

### M34 Workspace windows

- File, the command palette and a configurable shortcut MUST open a new native window.\
  Start it on Welcome without loading the first window's workspace.
- Keep each window's active workspace, tabs, drafts, terminal streams and browser views separate.\
  Protect the same workspace from conflicting writes in two windows.
- Check two simultaneous workspaces.\
  Input, menu actions and closing one window MUST leave the other window and its terminals usable.\
  Reopen a workspace and check its tabs and edits.

The macOS app check opens two native windows on one engine.\
The second window cannot claim the first workspace, change its project list or replace its draft.\
Each shell receives its own input.\
After the second window closes, the first shell still works and the second workspace is available.\
Chromium and WebKit check the menu, palette, platform shortcuts and modal dialogs.

### M35 Peer connections

- One **Remote connections** switch MUST control incoming and outgoing connections.\
  Show address, pairing, devices and permissions under that switch.\
  Turning it off MUST stop remote traffic and pending pairing without ending local terminals.
- Either engine MUST be able to initiate pairing.\
  Each owner MUST verify the same code and independently choose access to that owner's resources.\
  Granting access on one side MUST NOT grant access on the other.
- Verify rejection, cancellation, asymmetric permissions, changes, removal, restart and reconnection.\
  Test mail across different workspaces and verify that simultaneous connection attempts do not duplicate delivery.\
  Check macOS and Windows together before release.

The macOS and Windows checks used two engines on each system.\
They covered pairing from either side, separate permissions, one mail route, revocation and reconnection.\
Engines on a Mac and a Windows PC exchanged workspace mail before the protocol 12 update.\
The end-to-end check with protocol 12 on both computers is still open for M31 and M35.

For this check, [pair the Mac and Windows PC](../README.md#pair-two-computers) with only **Pager** on both sides.\
Send one message in each direction from different workspaces.\
Confirm that each message arrives once and that neither peer can use the other computer's files or terminals.\
Turn **Remote connections** off and on again on one computer.\
Check that both local terminals still work and that the saved pair delivers new mail once.

### M36 Android

- Target Android for the first mobile release.\
  Follow the [platform decision](core-values.md#decisions) and use the system WebView.
- Connect to a PC engine and open its workspaces.\
  The user MUST be able to browse, read, edit and save files and use terminal sessions on the PC.\
  Keep the mobile device identity in the app sandbox and require approval on the PC.
- Reuse the engine protocol and connection model.\
  Check the app on a small touch screen and verify recovery after it moves to the background.
- Build a debug APK and run it on an Android emulator.\
  The iOS app stays outside this milestone.

The [Android preview](architecture/android.md) passed the ARM64 Android 17 emulator check with the 0.12.1 preview engine on macOS.\
A running editor kept its draft when the PC withdrew write access.\
The terminal restored its shell after disconnection and an app restart.\
Android showed the nearby devices request again after a refusal and kept the PC address.\
With the on-screen keyboard open, the editor kept **Save** in view and the terminal kept **Enter** in view.\
Before a mobile release, repeat the connection, keyboard and recovery checks on a physical Android phone with a Windows PC on a private network.

## Existing milestones

| Step                   | Scope                                                                                                                                                          | Status   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| M1 Shell               | The design tokens, the window shell, accessibility, the tabs and the menus, and the icon.                                                                      | Done     |
| M2 Engine base         | The protocol, the roots, the folders, git, and the Explorer on real folders.                                                                                   | Done     |
| M3 Engine process      | The protocol envelope with the version check, the projects root and the project list, the engine as a daemon, and the local socket.                            | Done     |
| M4 Terminals           | The sessions of the engine: the pseudo-terminal, the screen state, attach and detach, and the terminal tabs on real sessions.                                  | Done     |
| M5 Editor and viewers  | Open, edit, and save files, the diff, the Markdown preview, the media viewer, the file watch, and the Explorer menus.                                          | Done     |
| M6 Remote              | The headless install of `vvorkflow-server`, WebSocket, the token, and the connection manager.                                                                  | Done     |
| M7 Tools               | Search, the command palette, the settings, and the browser panel.                                                                                              | Done     |
| M8 Release             | Signing, updates, the packages of each platform, and the checks on macOS and Windows.                                                                          | Done     |
| M9 Workspaces          | The workspaces with their tabs and their settings, the project settings, and the engines of two versions at the same time, so that an update ends no session.  | Done     |
| M10 Explorer actions   | [Open a file in its default app and show a file or folder in the system file manager](architecture/files.md#external-apps-and-file-managers).                  | Done     |
| M11 Workspace lifetime | [Workspace backups](architecture/workspaces.md#workspace-backups), draft recovery, tab layout, isolated search and terminal sessions across workspace changes. | Done     |
| M12 Markdown and keys  | Live Markdown preview, split view, code block colors and configurable shortcuts.                                                                               | Done     |
| M13 Editor languages   | Language detection, manual selection and file associations.                                                                                                    | Done     |
| M14 PDF                | Read PDF files in a tab with navigation, zoom and text search.                                                                                                 | Done     |
| M15 Office             | View presentations, documents and spreadsheets in read-only tabs.                                                                                              | Done     |
| M16 Quick Open         | Find and open a file by name or path in the current workspace.                                                                                                 | Done     |
| M17 Advanced search    | Filter files, search across lines and replace confirmed matches.                                                                                               | Done     |
| M18 Source Control     | Review changes and history, stage, unstage and commit. Show the current branch and line attribution.                                                           | Done     |
| M19 Git review         | Open working and staged diffs in editor tabs and browse recent commits in Source Control.                                                                      | Done     |
| M20 Partial staging    | Stage or unstage selected lines and hunks and inspect changes from the editor gutter.                                                                          | Done     |
| M21 Line history       | Navigate from inline blame to commit details, line history and file revisions.                                                                                 | Done     |
| M22 Commit graph       | Explore branches, merges, commit details and comparisons across revisions.                                                                                     | Done     |
| M23 Git operations     | Use external Git tools to manage branches, create or remove worktrees, fetch, pull, push, sync, and manage remotes, stashes and tags.                          | External |
| M24 Linked worktrees   | Detect linked checkouts, group approved paths in Explorer and keep nested checkouts separate in Search and file watches.                                       | Done     |
| M25 Workspace mail     | Deliver messages between active Claude Code, Codex and Antigravity runs in one workspace on one engine.                                                        | Done     |
| M26 Settings layout    | Group settings by category, search across categories and show which terminal profile each layer inherits.                                                      | Done     |
| M27 Agents tab         | Find Claude Code, Codex and Antigravity on the active engine and configure them in Settings > Agents.                                                          | Done     |
| M28 Agent files        | Find and edit agent instructions and configuration files in the active workspace.                                                                              | Done     |

## Agent usage (M32)

- The Agents tab SHOULD show the remaining allowance and the next local reset time for each available window.\
  Identify the engine and account scope without exposing credentials.\
  Keep token counts and cost in details when the provider supplies them.
- Prefer supported sources on the active engine.\
  Check Codex `account/rateLimits/read` and `account/rateLimits/updated`, [Claude Code status line data](https://code.claude.com/docs/en/statusline) and [Antigravity quota output](https://antigravity.google/docs/cli/commands/usage/).\
  Preserve the user's status line and settings.
- Keep reports in memory when the view closes and refresh them on provider events.\
  Refresh expired reports when the view opens and allow a manual refresh for one agent or all agents.\
  Do not poll in the background, start a paid turn or infer a limit from a token count.\
  Show the last update time and distinguish unavailable or stale data from a zero balance.

The [usage view](architecture/workbench.md#agents) reads active Codex and Antigravity accounts on the engine.\
Claude Code can report status through the [optional adapter](../README.md#account-usage).\
The macOS check used the installed Codex and Antigravity commands.\
A Claude Code session with a local test model sent a status line update through the engine.\
The engine received the session totals without a quota.\
A separate status line sample supplied the quota and reset time.\
The browser checks include an empty allowance, missing data, a stale snapshot and a live status change.

## Settings and agent requirements

Version 0.8.0 includes [workspace messages](architecture/mail.md#workspace-messages) through the CLI (M25).\
Version 0.9.0 includes M26 through M28.

The following checks used separate profiles and local test models.

- On macOS, the Codex 0.177.4 app server received and acknowledged two batches in one turn.\
  The queue was empty at the end of the turn.
- On Windows, the Codex 0.178.0-alpha.5 app server registered after the first prompt and received one notice during the turn.\
  The shell in the tested Windows sandbox could not open the engine pipe.
- On both systems, the retired Codex launcher received mail through MCP in the earlier release.\
  With version 0.12.1, ending the turn immediately after acknowledgment did not start another turn.\
  A second message started one new turn with only the new message.\
  The queue checks kept a user submission with the same text as the notice.
- On macOS, Claude Code 2.1.347 received two batches and released its registration on exit.

Antigravity registered after its first prompt in an earlier check.\
Two simultaneous Codex terminals on macOS registered separate runs with a local test model.\
Both `resume --last` and `resume <thread-id>` continued the same conversation with `--no-daemon`.\
Before plugin 1.5.0, Codex on the tested Mac registered with `--no-daemon` and failed to register with the default daemon.\
A [shared Codex server](https://github.com/openai/codex/issues/64518) can use the environment of a different terminal.\
The 1.6.0 integration tests cover missing and stale terminal variables, three runs in two terminals in the same folder, ID prefixes, generated retry keys and the shared inbox.\
Check the new registration flow on macOS and Windows with the default daemon and Remote Control.\
See [the launch instructions](../README.md#install-the-pager-plugin) for this case.

- **M26** The [Settings tab](architecture/workbench.md#settings) MUST support category selection and search in both wide and narrow layouts.\
  Filtering MUST preserve unfinished input.\
  Each workspace or project that inherits a terminal profile MUST show the profile and its source.
- **M27** The Agents tab in the activity bar MUST show which supported programs the active engine can find.\
  The user MUST be able to change the command and arguments for each program in **Settings > Agents**.\
  Opening the tab MUST NOT start an agent.
- **M28** The user MUST be able to see the project and path of each agent file, including `CLAUDE.md` and `AGENTS.md`.\
  Selecting a project file MUST open it in the existing editor with the usual save and draft recovery rules.
- **M29** After plugin setup, a normal launch of `claude`, `codex` or `agy` in a workspace terminal MUST register a distinct run without an MCP server.\
  The plugin MUST use the engine CLI for mail and the agent's hooks or monitor for events.\
  The plugins MUST share the [mail skill](../crates/vvorkflow-server/mail/skills/vpager/SKILL.md).\
  A catalog MUST reference this source. It MUST NOT install another copy alongside the plugin.\
  Ending the run or its bound terminal MUST remove its registration without disrupting agents in other terminals.\
  Launch from the Agents tab is optional. The mail CLI MUST NOT launch a harness.
- **M30** The engine MUST automatically register active mail listeners on [trusted engines](architecture/mail.md#pager-between-engines) without a workspace invitation.\
  For example, an agent in a macOS workspace can send mail to a Windows workspace on a registered engine for testing.\
  Matching workspace names, paths or Git remotes MUST NOT grant access.\
  Removing a saved engine MUST prevent further deliveries through that connection.\
  Delivery MUST preserve run IDs, retry keys, acknowledgments and event notifications.\
  A retry MUST NOT redirect a message to a replacement run.\
  The [Pager view](architecture/workbench.md#pager-view) MUST let the owner inspect current registrations and the history of each agent and room without consuming an agent's messages.

The Agents tab does not include enable switches, session management or task coordination.\
The [terminal session](architecture/terminals.md#terminal-sessions) determines how long an agent can run.

## Editor and viewer requirements

- **M12** The Markdown preview MUST use the available width with small side margins.\
  Ctrl+Shift+V MUST switch between the source and its preview without saving the file or losing edits.\
  The user MAY open the preview beside the source.\
  The preview MUST follow unsaved edits, highlight recognized fenced code and preserve the existing link and image policy.\
  Settings MUST support changing and resetting keyboard shortcuts and report conflicts.
- **M13** The editor and diff MUST detect languages by filename or extension.\
  A user choice in the status bar MUST override the association in Settings, which overrides automatic detection.\
  The user MUST be able to return to automatic detection or select plain text.
- **M14** The PDF viewer MUST show the current page and page count and support previous, next, go to page, zoom and text search.
- **M15** The app MUST provide read-only previews of PowerPoint, Word and Excel files.\
  The viewer MUST keep the original unchanged and MUST NOT send documents to an online conversion service.\
  It MUST explain any missing local dependency or unsupported file.
- The workspace MUST restore language overrides and the page, scroll position and zoom of an open viewer where applicable.

In a Markdown tab, Ctrl+Shift+V opens the preview and returns to the source from the preview.\
The file tab menu also has **Open Markdown preview to the side**.\
In **Settings**, select **Hotkeys** and search for a command or key combination.\
Focus the hotkey field in the command's row and press the keys.\
The app keeps the overrides in `settings.json`.\
The editor, terminal and system shortcuts keep their own bindings.

The desktop app reads a document through the engine in ranges of one revision.
It limits the document to 64 MiB.
The PDF viewer renders one page at a time.
Search checks the text of each page.
It cannot read text from a scanned image without a text layer.

For PPT, PPTX, DOC, DOCX, XLS and XLSX, the user selects **Preview with LibreOffice**.
Only this command or an explicit retry MAY start the local converter.
Restoring a workspace or receiving a file change MUST NOT start it.
The desktop app gives LibreOffice a temporary copy and a separate profile with macros disabled.
It removes the copy, the profile and the PDF after it reads the result.
The viewer restores its page, zoom and scroll position when the user requests the preview again.
LibreOffice can lay out a document differently if a font is missing.
Password-protected files are unsupported.
