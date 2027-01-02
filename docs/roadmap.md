# Roadmap

See the [architecture](architecture.md) for the design and [core values](core-values.md) for owner decisions.\
A feature stays in testing until the checks for its target platforms finish.

## In testing

The engine and the native client can [list, read and write remote Explorer entries](architecture/protocol.md#explorer-transfers) over a second authenticated connection.\
Uploads and downloads use visible [`.part` files](architecture/files.md#transfer-destinations) and ordered batches.\
The [desktop Explorer](architecture/workbench.md#remote-explorer-transfers) downloads selected entries, uploads files and folders and accepts system drops on remote rows.\
The status bar shows progress and **Cancel**.\
The final notice lists skipped and failed entries with their reasons.

Check [local workspace recovery](guides/workspaces.md#recover-work-after-a-folder-moves) with a missing folder, unsaved edits, running terminals and both together.\
Keep the backup until the user confirms a discard. Check the original files after the folder returns.

## Version 0.22

Version 0.22 adds these changes to [version 0.21](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.21.0):

- In the Markdown preview, the place of an image that does not show tells the reason and the path where the app looked, and the image shows by itself when its file appears or changes ([Design](conventions/design.md#markdown-preview-and-media-viewer), rule 12).\
  An image that is open in a tab also takes the new file, after a pause in the writes ([Files](architecture/files.md#changes), rule 6).
- The Markdown preview shows the images of `<img>` and `<picture>` with their sizes, and `<picture>` follows the color scheme of the app ([Design](conventions/design.md#markdown-preview-and-media-viewer), rule 13).
- The Markdown preview draws TeX formulas: `$x$`, `$$x$$` and a fenced block with the language `math` ([Design](conventions/design.md#formulas)).
- The Markdown preview draws Mermaid diagrams and DOT graphs, and **Open larger** shows one in the size of the window with zoom ([Design](conventions/design.md#diagrams)).
- A fenced code block of the Markdown preview has colors for the file extension of a language, such as `py` and `rs`, and not only for its name ([Design](conventions/design.md#markdown-preview-and-media-viewer), rule 11).

## Version 0.21

Version 0.21 adds these changes to [version 0.20](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.20.0):

- After an update, a terminal that the engine of an earlier release still runs shows that release in the status bar while its tab is active, such as `Local engine · v0.19.0` ([Workspaces view](architecture/workbench.md#workspaces-view), rule 11, and [Engine versions](architecture/engine.md#engine-versions), rule 7).
- The [Linux user service](architecture/engine.md#automatic-linux-engine-updates) can install signed updates daily when the user turns them on for an archive installation.\
  The desktop shows the update commands for an older remote engine.
- [Pager](architecture/workbench.md#pager-view) groups and filters agents and opens each room log or agent ledger in one editor tab.
- A window sends only the app settings that it changes, and the other windows read them again after each change, so a window with an older copy no longer brings back the agent commands of a removed engine ([Settings](architecture/workbench.md#settings), rule 2).
- When the Workspaces view opens, each engine shows its last list at once, marked as refreshing, until its new list comes, and an action on a row of the last list waits for the new one ([Workspaces view](architecture/workbench.md#workspaces-view), rules 1 and 4).

## Version 0.20

Version 0.20 adds these changes to [version 0.19](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.19.0):

- The empty part of a tab strip starts no drag of its group, as in VS Code, so a double-click there always opens an untitled tab ([Tabs](architecture/workbench.md#tabs), rule 6).\
  A press whose release the window does not get ends at the next move of the pointer, at a blur of the window or at Escape, so no drag of a tab stays.
- [Android Settings](architecture/android.md#settings) keeps the theme, text sizes, editor word wrap and update checks on the phone.
- The row of the tabs of a group is as wide as its tabs, also when a tab cuts a long title, so the count of the hidden tabs and the scroll of the row are right ([Editor tabs](conventions/design.md#editor-tabs), rule 1).
- On Android, switching from an editor to a [terminal](architecture/android.md#terminals-and-recovery) no longer makes the soft keyboard disappear just after it opens.
- A drop of files on a Git Bash terminal pastes their paths in the form of Git Bash, such as `/c/Users/…` ([Dropped paths](architecture/terminals.md#dropped-paths)).
- When two engines connect to each other at the same time, [Pager](architecture/mail.md#pager-between-engines) keeps the other engine's agents in the list and available for messages while it switches links.
- While a switch of the workspace runs for more than 300 ms, the status bar shows "Opening" and the name of the workspace with a progress mark ([Workspace switches](architecture/workspaces.md#workspace-switches)).\
  Each switch marks the time of each of its phases for the performance tools of the page.
- The selected tab of each group stays in view when the row of its tabs narrows, at a resize of the window, a move of a divider or a maximize ([Editor tabs](conventions/design.md#editor-tabs), rule 5).
- When you split an editor group above or below, or close the split, the selected [tab](conventions/design.md#editor-tabs) stays in view even if the group keeps its width.
- Use the mouse buttons to [go back or forward](architecture/tools.md#editor-navigation), double-click a divider to give its two editor groups equal sizes, or double-click a regular tab to maximize or restore its group ([Tabs](architecture/workbench.md#tabs), rule 19).
- When you resize the window with an editor group maximized, the groups keep their proportions when you restore them ([Tabs](architecture/workbench.md#tabs), rule 19).
- In the Explorer, you can select several files and folders to open files, copy paths, copy or move entries, or move them to the trash ([Explorer](conventions/design.md#explorer), rules 8 and 9).
- In the Explorer, [Search](architecture/tools.md#search) and [Source Control](architecture/tools.md#source-control), Alt+click opens a file to the side, a changed path opens in a [preview tab](architecture/workbench.md#tabs), and each row has a menu; in the editor, Alt+click adds a cursor, as in VS Code.
- A drag of [Explorer](architecture/workbench.md#explorer-drags) entries moves them into a folder, copies them with Ctrl or Option, opens files in an editor group or a new group at its edge, or pastes their paths in a terminal in the quotes of its shell; a paste or a drop asks only when a name is in use.
- Escape closes an [Explorer menu](architecture/files.md#entries) without canceling a cut or copy, even before the menu gets the focus.

## Version 0.19

Version 0.19 adds these changes to [version 0.18](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.18.0):

- The repository is under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`), from this version ([Release](conventions/release.md)).\
  The releases up to 0.18.0 stay under the MIT License.\
  **About vvorkflow** shows the license and a link to the source of the build ([Menus](architecture/workbench.md#menus), rule 6).\
  Each package has the text of the license and the copyright line with its [third-party notices](conventions/release.md#third-party-notices).
- Scrolling an [Android terminal](architecture/android.md#terminals-and-recovery) keeps the soft keyboard open or closed, as it was before the scroll.
- The soft keyboard of an [Android terminal](architecture/android.md#terminals-and-recovery) stays open after a switch from the editor, a rotation or a change in window size.
- On Android, a pinch or **Text size** changes the text size of the terminals and of the editor, the Markdown preview and the diff of a file ([Text size](architecture/android.md#text-size)).\
  The device keeps one size for all the terminals and one for all the text views.\
  The line at the top stays in its place, and a caret in view stays in view.
- The Android app keeps its content above the navigation bar, the display cutout and the soft keyboard ([Window insets](architecture/android.md#window-insets)).
- A terminal highlights and opens only web addresses that start with `http://` or `https://`, have a host and have no user name or password ([Links](architecture/terminals.md#links), rule 3).\
  The pointer on a hyperlink of a program shows the URL that the terminal opens.
- While a program in a terminal requests mouse reports, the notice of a file link names **Shift+right-click** for the menu of the link ([Links](architecture/terminals.md#links)).
- A file link in a terminal keeps its pointer and its underline while a program such as Claude Code draws its row again, with no move of the pointer ([Links](architecture/terminals.md#links), rule 1).
- In a window of the local engine, a link in a terminal to a file outside the open folders opens that file in a tab after one question, which shows its full path ([Files outside the worktrees](architecture/files.md#files-outside-the-worktrees)).\
  The tab reads and saves only that file, and it is not in the state or the backup of the workspace.\
  A window of a remote engine keeps the notice.
- On Windows, Ctrl+C reaches a program in a terminal that does not read its input in raw mode, such as `ping -t`, as in Windows Terminal ([Keys on Windows](architecture/terminals.md#keys-on-windows), rule 8).
- The **Notifications** button at the right end of the status bar keeps the latest 100 notices of the window, with their source, time and full text, and counts the unseen errors ([Status bar notices](architecture/workbench.md#status-bar-notices)).\
  A click on the current notice opens its entry, and a failed Git action also goes in the list.
- **Help > Keyboard shortcuts** and the command palette open a list of the shortcuts and the pointer gestures of the window, with the keys of the system and a filter ([Command palette](architecture/workbench.md#command-palette), rule 8).
- The Workspaces view always shows the local engine first, and the section of each engine has **New workspace** and **Open folder** for that engine ([Workspaces view](architecture/workbench.md#workspaces-view)).\
  A window moves to another engine only when it opens a workspace or a folder of that engine, and Settings > Engine has no action that moves a window ([Connection manager](architecture/peers.md#connection-manager), rule 4).
- The pairing form and **Manage permissions** in Settings > Engine have the permission presets **Full**, **Work**, **Read only** and **Pager only** ([Pairing permissions](architecture/peers.md#pairing-permissions)).\
  A preset replaces the selection, which the user can still change before the confirmation, and an Android client gets only **Work** and **Read only**.\
  `vvorkflow-server pair allow` and `pair connect` take the same presets with `--preset`, and an explicit `--grant` replaces the preset.
- `vv ack` takes several IDs and prints one result for each ID in order, and `vv inbox --ack` prints one batch and then acknowledges only its items ([Workspace messages](architecture/mail.md#workspace-messages), rule 5).\
  The Pager instructions use `--ack` only when no item needs a reply.
- The repository no longer has the source of the legacy `vvorkflow-mail` plugin, and the public catalog no longer distributes it.\
  The IDE still recognizes an installed `vvorkflow-mail` registration and switches it to Pager when the user confirms ([Install the Pager plugin](guides/pager.md#install-the-pager-plugin)).
- Only a window on the local engine takes the files that the user drops from the system, and only the files of that drop ([Drops from the system](architecture/files.md#drops-from-the-system)).
- Copies of remote files refuse more types of programs, such as installers, disk images, shortcuts, Office add-ins and Remote Desktop connections ([Copies of remote files](architecture/files.md#copies-of-remote-files)).\
  Access databases open with the mark of their origin, as office documents with macros do.
- `vv ide launch` for an agent needs a first prompt of 1 to 4096 bytes, with `--prompt <text>`, or `--prompt -` for the standard input ([IDE actions of agents](architecture/workbench.md#ide-actions-of-agents)).\
  A helper of the engine gives the prompt to Claude Code and Codex after `--`, and to Antigravity with `--prompt-interactive`, so no shell reads it.\
  The launch record in Pager keeps the prompt, and the list of terminals shows only its size.\
  On Windows, a batch program, such as the `.cmd` file of npm, refuses a line feed and a prompt that makes its command line longer than `cmd.exe` takes ([Agent launches](architecture/limits.md#agent-launches), rule 8).
- On Windows, **Start** in the Agents view starts Codex in a `cmd.exe` terminal with no outer quotes around its command ([Agents](architecture/workbench.md#agents)).\
  A quoted path, such as one in `C:\Program Files (x86)`, and a quoted word with `&`, `|`, `<`, `>`, `^`, `(` or `)`, such as `--profile "R&D"` in an argument line of the owner, stay as they are and do not run in the shell of the terminal.\
  A `"`, `%` or `!` in the program path or in a saved word still refuses the launch.
- The Android app, the Pager history of the desktop, and the messages of the engine show each path of a PC on Windows in its plain form, without `\\?\` ([Engineering](conventions/engineering.md#normalize-paths-at-each-boundary), rules 4 and 6).
- On Windows, one path rule of the engine gives the plain form of a path to the shell, to the apps of the menu of an entry and to the external terminal ([Engineering](conventions/engineering.md#normalize-paths-at-each-boundary), rule 4).\
  These actions refuse a path that has no plain form and tell this limit of Windows.
- On Windows, the checks of shared workspaces match a drive or a share in its plain and its verbatim form by the same path rule, such as `\\server\share\secret` and `\\?\UNC\server\share\secret` ([Shared workspaces](architecture/peers.md#shared-workspaces), rule 1).\
  The check of a folder reads the path only up to that folder, so the private folder of the engine stays private also under a shared parent.
- One rule of the device names of Windows, such as `COM0` and `NUL.tar.gz`, covers the names of new projects on each system, the names of files on Windows, and the names of copies of remote files ([External apps and file managers](architecture/files.md#external-apps-and-file-managers)).
- **Open in external terminal** opens only the projects root or a folder of an open worktree, after the local engine checks the folder ([External terminal](architecture/workbench.md#external-terminal)).
- The [Linux user service](architecture/engine.md#linux-user-service) keeps `~/.local/bin/vvorkflow-server` on the installed release for archives and Debian packages.
- The Linux user command also installs in a home folder on NFS or FUSE, where the file system cannot exchange two links in one step ([Linux user service](architecture/engine.md#linux-user-service)).
- **New text file** (`mod+N`) and a double-click on the empty part of a tab strip open an untitled tab, such as `Untitled-1`, with plain text ([Untitled files](architecture/workbench.md#untitled-files)).\
  The workspace keeps its text as a draft, and its save asks for the path in the save dialog of the system in a window of the local engine, or in the name dialog of the app in a window of a remote engine.\
  As in VS Code, `mod+N` is now the key of **New text file**, and **New project** has no default key; it stays in the File menu, the command palette and the Welcome tab.
- The default keys of the window are the keys of VS Code on each system ([Commands and input](architecture/workbench.md#commands-and-input)).\
  **Reopen closed tab** is `mod+Shift+T`, **New terminal** is `Ctrl+Shift+~` (Shift with the key of `` ` ``), **Split editor right** is `mod+\`, and **Focus editor group 1** to **Focus editor group 9** are `Ctrl+1` to `Ctrl+9`, with `Ctrl+Shift+1` to `Ctrl+Shift+9` as second keys on Windows and Linux, and `Cmd+1` to `Cmd+9` on macOS.\
  **Go back** and **Go forward** are `Alt+Left` and `Alt+Right` on Windows, `Ctrl+Alt+-` and `Ctrl+Shift+_` on Linux, and `Ctrl+-` and `Ctrl+Shift+_` on macOS.\
  **Open folder…** is `Ctrl+K Ctrl+O` on Windows and Linux and stays `Cmd+O` on macOS, **Switch workspace…** is `Ctrl+R`, and **Show the line history** has no default key.\
  The new chords are **Close all tabs** (`mod+K mod+W`), **Copy path** (`mod+K P`), **Reveal in file manager** (`mod+K R`) and **Keep tab open** (`mod+K Enter`), and the status bar shows that a chord waits for its second key.\
  A key that the user set in Hotkeys stays the key of the user.\
  A terminal on Windows and Linux gives Ctrl+Shift with the key of `` ` `` to the workbench, so **New terminal** also runs from a terminal.\
  On Windows, a workbench window has no browser keys of WebView2, so F5 and Ctrl+R no longer reload it.

The [milestone table](#existing-milestones) gives the status of each milestone.

### Checks of version 0.19

CI runs the screen tests in Chromium and WebKit.\
It runs the app tests on Windows, Linux and macOS, and the Android check on an emulator.\
It builds the Linux engine on x64 and ARM64.\
It writes the third-party notices of each package and checks their licenses.\
After the release, the [update check](../.github/workflows/update-check.yml) updates the installed Windows app of version 0.18 to version 0.19 through the status bar of the app.

These checks are still open:

- The [text size](architecture/android.md#text-size) and the soft keyboard of the [terminals](architecture/android.md#terminals-and-recovery) on a physical Android phone.
- The [Linux user command](architecture/engine.md#linux-user-service) in a home folder on NFS on a real server.

## Version 0.18

Version 0.18 adds these changes to [version 0.17](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.17.0):

- A headless engine for Linux: a user service, signed packages for x64 and ARM64, and verified updates from the server CLI ([M37](#m37-linux-headless-engine)).
- Workspace sharing: other devices see only the projects root and the workspaces that the owner opened or shared, and the owner can hide, show and share each workspace ([M38](#m38-workspace-sharing)).
- Remote engines by host name, the workspaces of saved remote engines in the Workspaces view, and remote access from the server CLI ([M39](#m39-remote-engines)).
- Scopes for the agent and room notices of the Pager ([M40](#m40-pager-notice-scopes)).\
  Agent notices report the contacts of a run by default, and room notices report the joined rooms.
- Local files and terminal links that open in other apps, checked copies of remote files, and **Open with** for these copies ([M41](#m41-files-in-other-apps)).
- Android opens checked copies of PC files in other apps, and a tap on a terminal opens the keyboard ([M36](#m36-android)).
- A build label for each development build in About, Settings and the server CLI ([M42](#m42-build-labels)).
- **Toggle Markdown preview** switches a saved Markdown file in the same panel ([Tabs](architecture/workbench.md#tabs)).
- Each list of files shows the icon of the type of each file: the Explorer, the tabs, Quick Open, Search, Source Control and the Android file lists ([File icons](conventions/design.md#file-icons)).
- Each package carries the license texts of its third-party software, which the build writes, and the build stops on a license outside the accepted list ([Third-party notices](conventions/release.md#third-party-notices)).\
  **Help > About vvorkflow** and the screen of the PCs on Android show them.

The [milestone table](#existing-milestones) gives the status of each milestone.

### Checks of version 0.18

CI runs the screen tests in Chromium and WebKit.\
It runs the app tests on Windows, Linux and macOS, and the Android check on an emulator.\
It builds the Linux engine on x64 and ARM64.\
It writes the third-party notices of each package and checks their licenses.\
After the release, the [update check](../.github/workflows/update-check.yml) updates the installed Windows app of version 0.17 to version 0.18 through the status bar of the app.

These checks are still open:

- The end-to-end check of [direct access](architecture/peers.md#direct-remote-access-m31) and [peer connections](#m35-peer-connections) between a Mac and a Windows PC with the protocol of the release.\
  The same check covers workspace sharing and copies of remote files between two computers.
- [Agent registration](#settings-and-agent-requirements) with the default daemon and Remote Control on macOS and Windows, and [notices in Antigravity](#m33-pager-distribution) during a live task.
- A [physical Android phone](#m36-android) with a Windows PC on a private network.
- An [update of the Linux engine](#m37-linux-headless-engine) between two published releases.

### Earlier releases

- [Version 0.17](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.17.0) adds the Workspaces view, About vvorkflow, Explorer keys, find in a terminal, the tray of the local engines, the agent actions of the IDE and the Android release APK.
- [Version 0.16](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.16.0) adds the Pager view, an encrypted history for each agent and room, and the rebuilt Agents view.
- [Version 0.15](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.15.0) adds WebGL terminals on macOS and Windows, usage meters, and agent IDs that stay the same after a resume.
- [Version 0.14](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.14.0) adds agent rooms, the `vv` CLI, the engine handover and images in a terminal.
- [Version 0.13](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.13.0) installs the Pager plugin for the selected agents in one terminal and keeps the usage reports between views.
- [Version 0.12](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.12.0) adds the changes to Agents, workspace windows and peer connections.\
  [Version 0.12.1](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.12.1) corrects a late Codex notice after the last acknowledgment.

### M33 Pager distribution

- Each IDE package MUST include its own mail plugin.\
  Each agent MUST load a single copy of the skill.\
  Limit the shared skill to commands, arguments, results and the steps to use them.\
  Keep [installation and updates](guides/pager.md#install-the-pager-plugin) in the app and the Pager guide.\
  See [workspace messages](architecture/mail.md#workspace-messages) for registration and delivery.
- **Agents** MUST show the installed version and the actions to install, switch or remove the plugin.\
  Each action MUST run the bundled CLI in a new local terminal.\
  The app MUST NOT approve hooks, install a separate skill or automatically replace a previous registration.
- Validate upgrades from an existing `vvorkflow-mail` installation on macOS and Windows.\
  Verify that a changed skill invalidates the build cache and requires a version change for each agent.\
  Check registration, notices during long tasks, acknowledgment and cleanup for each supported host.

When the IDE first included Pager, the public catalog still listed the old plugin for existing installations.\
Tests in separate macOS and Windows profiles covered a new installation and an upgrade for all three agents.\
Each profile had one active copy after the upgrade.\
On both systems, updating the Codex mail plugin left the other installed plugin and its files unchanged.

The [Windows Antigravity check](https://github.com/vulpes-facility/vvorkflow/actions/runs/49648173689) used the published 0.12.1 engine and Antigravity CLI 1.5.31.\
It installed mail plugin 1.1.3 in a new account and upgraded the plugin from 1.1.1 to 1.1.3.\
To check installation, removal and reinstallation of the bundled Pager plugin, run **Update check** on `develop` and select the Antigravity option.\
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
Engines on a Mac and a Windows PC exchanged workspace mail in an earlier check with protocol 12.\
The end-to-end check with the protocol of the release on both computers is still open for M31 and M35.

For this check, [pair the Mac and Windows PC](guides/remote-engines.md#pair-two-computers) with only **Pager** on both sides.\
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

The Android job of CI builds the debug APK and runs it on an Android 17 emulator with a disposable PC engine for each change that reaches the Android app ([Checks](architecture/android.md#checks)).\
The check covers pairing and a tap that opens the keyboard on a terminal.\
It changes between a narrow window and [two panes](architecture/android.md#window-width-and-input) during an edit and a terminal session.\
It covers the end of a PC shell, and recovery after the PC comes back and after a process restart.\
It covers a draft that stays when the PC withdraws write access.\
It also checks the button of a copy of a PC file: **Open copy** is off for a program and on for a text file ([Workspaces and files](architecture/android.md#workspaces-and-files)).\
A separate check, not in CI, opened a copy in a disposable viewer app.\
Version 0.17 added the [release APK](architecture/android.md#release-apk) and its update notice.\
Before a mobile release, repeat the connection, keyboard and recovery checks on a physical Android phone with a Windows PC on a private network.\
On a tablet, check rotation, split screen, keyboard connection and removal, Korean composition, handwriting, pen selection and a palm on the screen.

### M37 Linux headless engine

- The engine MUST run without the desktop app on Linux as a systemd user service, from a folder for its release ([Linux user service](architecture/engine.md#linux-user-service)).\
  A service switch MUST keep the live terminals of the previous service until it has no sessions.
- Each release MUST publish signed packages for x64 and ARM64: a tar archive, a versioned Debian package and a metapackage, with a signed manifest and checksums ([Linux engine packages](conventions/release.md#linux-engine-packages)).
- The server CLI MUST verify a release with the updater key before it installs it ([Linux engine updates](architecture/engine.md#linux-engine-updates)).\
  An update MUST keep the device identity, the permissions and the routes.

CI builds both targets on native runners and starts each archive in an isolated container.\
Disposable Ubuntu 24.04 ARM64 systems with systemd checked the installation, a live handover, an archive update with a live terminal and the staged Debian packages, with a test key.\
Version 0.18 is the first release with a signed engine manifest, so an update between two published releases is still open.

### M38 Workspace sharing

- Another device MUST see only the projects root and the workspaces that the owner opened or shared on the computer of the engine ([Shared workspaces](architecture/peers.md#shared-workspaces)).\
  The start of the app MUST NOT share a workspace.
- The owner MUST be able to hide, show and share each recent workspace in Settings, in the Workspaces view and in the [server CLI](guides/linux-engine.md#manage-workspace-visibility).\
  A hide MUST end the connections of the other devices to that workspace.
- The engine MUST refuse remote access to a shared workspace on a network volume.

Engine tests with real folders, server tests of the hidden list and screen tests of Settings and the Workspaces view cover these rules.\
The workspace commands run against a disposable engine.\
The live check between two computers is still open ([M35](#m35-peer-connections)).

### M39 Remote engines

- A saved remote engine MAY have a DNS name, an IPv4 address or an IPv6 address ([Connection manager](architecture/peers.md#connection-manager)).\
  The resolver of the system finds a name, and the client MUST NOT connect to an unspecified or multicast address.
- When remote connections are on, the [Workspaces view](architecture/workbench.md#workspaces-view) MUST list the recent workspaces of each saved remote engine.\
  The remote engine MUST check the **Read files** permission of this device before it lists them.
- The server CLI MUST manage the listener, pairing and permissions through the local access client of the app ([Local administration](architecture/peers.md#local-administration)).\
  Only the primary engine of the profile MAY change them.

### M40 Pager notice scopes

- `agent.online` and `agent.offline` MUST report only the agents in the scopes of the subscription ([Event subscriptions](architecture/mail.md#event-subscriptions)).\
  Their default scope is the contacts of the run.\
  A subscription to them MAY name agents, rooms or workspaces, or all agents.
- `room.join`, `room.leave` and `room.describe` report the joined rooms of the run by default.\
  A subscription to them MAY name only rooms.\
  `room.message` and `dm.received` take no scope.
- A subscription with scopes is a new request, which an earlier engine refuses.
- After a short loss of the link to a peer, the engine keeps the runs of that peer present for agent notices for up to 60 seconds ([Pager between engines](architecture/mail.md#pager-between-engines)).

### M41 Files in other apps

- **Open in default app** and **Open with…** MUST open a local file with an app of the system ([External apps](architecture/files.md#external-apps-and-file-managers)).\
  The file comes from the Explorer or from a terminal link ([Links](architecture/terminals.md#links)).\
  This applies on Windows, macOS and Linux.\
  On Linux, **Open with…** needs version 3 or later of the OpenURI portal; without it, the menu turns the action off and tells the reason.
- A file of a remote engine MUST open only as a checked copy ([Copies of remote files](architecture/files.md#copies-of-remote-files)).\
  The app core reads the copy through the engine, refuses programs, marks the origin of the copy on Windows and macOS, and checks the file again at each launch.
- Android MUST use the same classification, limits and cache ([M36](#m36-android)).

### M42 Build labels

- A development build with a reachable release tag MUST show a label with the next minor version, the count of commits since that tag and the short commit ID, such as `0.18.0-dev.12+a1b2c3d` ([Version labels](conventions/release.md#version-labels)).\
  Without Git or a reachable release tag, the label is the configured version followed by `-dev`.\
  A release build shows its release.
- **About vvorkflow** and its **Copy** action MUST show the label of the app and the label of the connected engine.\
  An older engine shows only its release, and with no engine, About shows **Not connected**.\
  **Settings > Engine** and `vvorkflow-server --version` show the label of the engine.
- The label MUST NOT change the version files, the protocol checks, the handover or the updates.

## Existing milestones

| Step                                                                | Scope                                                                                                                                                          | Status                |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| M1 Shell                                                            | The design tokens, the window shell, accessibility, the tabs and the menus, and the icon.                                                                      | Done                  |
| M2 Engine base                                                      | The protocol, the roots, the folders, git, and the Explorer on real folders.                                                                                   | Done                  |
| M3 Engine process                                                   | The protocol envelope with the version check, the projects root and the project list, the engine as a daemon, and the local socket.                            | Done                  |
| M4 Terminals                                                        | The sessions of the engine: the pseudo-terminal, the screen state, attach and detach, and the terminal tabs on real sessions.                                  | Done                  |
| M5 Editor and viewers                                               | Open, edit, and save files, the diff, the Markdown preview, the media viewer, the file watch, and the Explorer menus.                                          | Done                  |
| M6 Remote                                                           | The headless install of `vvorkflow-server`, WebSocket, the token, and the connection manager.                                                                  | Done                  |
| M7 Tools                                                            | Search, the command palette, the settings, and the browser panel.                                                                                              | Done                  |
| M8 Release                                                          | Signing, updates, the packages of each platform, and the checks on macOS and Windows.                                                                          | Done                  |
| M9 Workspaces                                                       | The workspaces with their tabs and their settings, the project settings, and the engines of two versions at the same time, so that an update ends no session.  | Done                  |
| M10 Explorer actions                                                | [Open a file in its default app and show a file or folder in the system file manager](architecture/files.md#external-apps-and-file-managers).                  | Done                  |
| M11 Workspace lifetime                                              | [Workspace backups](architecture/workspaces.md#workspace-backups), draft recovery, tab layout, isolated search and terminal sessions across workspace changes. | Done                  |
| M12 Markdown and keys                                               | Live Markdown preview, split view, code block colors and configurable shortcuts.                                                                               | Done                  |
| M13 Editor languages                                                | Language detection, manual selection and file associations.                                                                                                    | Done                  |
| M14 PDF                                                             | Read PDF files in a tab with navigation, zoom and text search.                                                                                                 | Done                  |
| M15 Office                                                          | View presentations, documents and spreadsheets in read-only tabs.                                                                                              | Done                  |
| M16 Quick Open                                                      | Find and open a file by name or path in the current workspace.                                                                                                 | Done                  |
| M17 Advanced search                                                 | Filter files, search across lines and replace confirmed matches.                                                                                               | Done                  |
| M18 Source Control                                                  | Review changes and history, stage, unstage and commit. Show the current branch and line attribution.                                                           | Done                  |
| M19 Git review                                                      | Open working and staged diffs in editor tabs and browse recent commits in Source Control.                                                                      | Done                  |
| M20 Partial staging                                                 | Stage or unstage selected lines and hunks and inspect changes from the editor gutter.                                                                          | Done                  |
| M21 Line history                                                    | Navigate from inline blame to commit details, line history and file revisions.                                                                                 | Done                  |
| M22 Commit graph                                                    | Explore branches, merges, commit details and comparisons across revisions.                                                                                     | Done                  |
| M23 Git operations                                                  | Use external Git tools to manage branches, create or remove worktrees, fetch, pull, push, sync, and manage remotes, stashes and tags.                          | External              |
| M24 Linked worktrees                                                | Discover verified checkouts, hide and order rows in Explorer, and keep nested checkouts separate in Search and file watches.                                   | Done                  |
| M25 Workspace mail                                                  | Deliver messages between active Claude Code, Codex and Antigravity runs in one workspace on one engine.                                                        | Done                  |
| M26 Settings layout                                                 | Group settings by category, search across categories and show which terminal profile each layer inherits.                                                      | Done                  |
| M27 Agents tab                                                      | Find Claude Code, Codex and Antigravity on the active engine and configure them in Settings > Agents.                                                          | Done                  |
| M28 Agent files                                                     | Find and edit agent instructions and configuration files in the active workspace.                                                                              | Done                  |
| [M29 Agent plugins](#settings-and-agent-requirements)               | Register Claude Code, Codex and Antigravity from a workspace terminal.                                                                                         | In testing            |
| [M30 Cross-engine mail](#settings-and-agent-requirements)           | Exchange mail across workspaces on trusted engines.                                                                                                            | Done                  |
| [M31 Direct access](architecture/peers.md#direct-remote-access-m31) | Connect over WSS with device authentication and permissions on a network the owner controls.                                                                   | In testing            |
| [M32 Agent usage](#agent-usage-m32)                                 | Show the remaining allowance and the next reset for each supported agent in the Agents tab.                                                                    | Done                  |
| [M33 Pager distribution](#m33-pager-distribution)                   | Ship Pager in each IDE package and keep one skill for all three agents.                                                                                        | Published, in testing |
| [M34 Workspace windows](#m34-workspace-windows)                     | Open more than one workspace in separate native windows.                                                                                                       | Done                  |
| [M35 Peer connections](#m35-peer-connections)                       | Control all remote connections with one switch and grant access independently.                                                                                 | In testing            |
| [M36 Android](#m36-android)                                         | Use PC workspaces, files and terminals from Android.                                                                                                           | Preview, in testing   |
| [M37 Linux headless engine](#m37-linux-headless-engine)             | Run the engine as a Linux user service from signed x64 and ARM64 packages, with verified updates.                                                              | In testing            |
| [M38 Workspace sharing](#m38-workspace-sharing)                     | Share only the workspaces that the owner opened or shared, and hide, show and share each one.                                                                  | In testing            |
| [M39 Remote engines](#m39-remote-engines)                           | Connect by host name, list the workspaces of saved remote engines and manage remote access from the server CLI.                                                | Done                  |
| [M40 Pager notice scopes](#m40-pager-notice-scopes)                 | Limit agent notices to the contacts of a run or to named agents, rooms and workspaces, and room notices to joined or named rooms.                              | Done                  |
| [M41 Files in other apps](#m41-files-in-other-apps)                 | Open local files and terminal links in other apps, and remote files as checked copies.                                                                         | Done                  |
| [M42 Build labels](#m42-build-labels)                               | Show the label of each development build for the app and the engine.                                                                                           | Done                  |

## Agent usage (M32)

- The Agents tab SHOULD show the remaining allowance and the next local reset time for each available window.\
  Identify the engine and account scope without exposing credentials.\
  Keep token counts and cost in details when the provider supplies them.
- Prefer supported sources on the active engine.\
  Check Codex `account/rateLimits/read` and `account/rateLimits/updated`, [Claude Code status line data](https://code.claude.com/docs/en/statusline) and [Antigravity quota output](https://antigravity.google/docs/cli/commands/usage/).\
  Preserve the user's status line and settings.
- Keep the last report for each agent across window, engine and computer restarts and refresh it on provider events.\
  Refresh expired reports when the view opens and allow a manual refresh for one agent or all agents.\
  Do not poll in the background, start a paid turn or infer a limit from a token count.\
  Show the last update time and distinguish unavailable or stale data from a zero balance.

The [usage view](architecture/workbench.md#agents) reads active Codex and Antigravity accounts on the engine.\
Claude Code can report status through the [optional adapter](guides/agents.md#show-the-usage-of-claude-code).\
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
See [the launch instructions](guides/pager.md#codex-conversations) for this case.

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
  The [Pager view](architecture/workbench.md#pager-view) MUST let the owner inspect current registrations and the history of each agent and room without consuming an agent's messages.\
  Check local history in a read-only remote workspace and the selection of another engine with admin access.\
  Disconnect the selected engine with a clear dialog open and check that both histories stay intact.

The Agents tab does not include enable switches, session management or task coordination.\
The [terminal session](architecture/terminals.md#terminal-sessions) determines how long an agent can run.

## Editor and viewer requirements

- **M12** The Markdown preview MUST use the available width with small side margins.\
  Cmd+Shift+V on macOS and Ctrl+Shift+V on Windows and Linux MUST switch between the source and its preview without saving the file or losing edits.\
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

In a Markdown tab, press Cmd+Shift+V on macOS or Ctrl+Shift+V on Windows and Linux to open the preview.\
Press the same keys again to return to the source.\
The file tab menu also has **Open Markdown preview to the side**.\
In **Settings**, select **Hotkeys** and search for a command or key combination.\
Focus the hotkey field in the command's row and press the keys.\
The app keeps the overrides in `settings.json`.\
The editor, terminal and system shortcuts keep their own bindings.

The desktop app reads a document through the engine in ranges of one revision.
It limits the document to 64 MiB.
The page reader shows one page or two pages side by side.
The arrow keys scroll a large page before they turn the page.
A workbook has a sheet selector and a search of its visible sheets.
Search checks the text of each page.
It cannot read text from a scanned image without a text layer.

The app previews PPT, PPTX, DOC, DOCX, XLS and XLSX files directly.
To see a converted PDF, the user can select **Preview with LibreOffice**.
Only this command MAY start the local converter.
Restoring a workspace or receiving a file change MUST NOT start it.
The desktop app gives LibreOffice a temporary copy and a separate profile with macros disabled.
It removes the copy, the profile and the PDF after it reads the result.
The viewer restores its page, zoom and scroll position when the user requests the preview again.
LibreOffice can lay out a document differently if a font is missing.
Password-protected files are unsupported.
