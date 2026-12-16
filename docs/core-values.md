# Core values

These values decide the design of vvorkflow.\
Read them before you make a design decision.\
When a proposal breaks a value, change the proposal, or ask the owner to change the value.

The owner confirmed these values on 2026-11-09, and changed the scope on the same day.\
They are in priority order.\
When two values conflict, the value with the lower number has priority.

## Quality bar

vvorkflow MUST be a masterpiece of fantastic quality.\
It MUST be a clean IDE for developers.\
This bar applies to each value and each decision in this file.

## Purpose

vvorkflow is a light IDE that does four things:

1. Its front end and its engine are separate.
2. The user opens folders, as in VS Code, to see and edit them.
3. The user opens terminals, to run commands and agents.
4. The user reaches a headless install on a remote machine from the app.

[`architecture.md`](architecture.md) tells how the parts do these things.

## Values

1. **The IDE is the product, and it is light.**\
   Each part keeps its memory in a limit, and reads only what the screen shows.\
   The mobile apps come later.
2. **The front end and the engine are separate, with one protocol.**\
   Each IDE feature is a request, a response, or an event of one Rust engine.\
   The engine is a process apart from the app.\
   The front end does not know if the engine is local or remote, so each feature also works remotely.\
   The headless engine on a remote machine is a primary use, not a later addition.
3. **Agents are programs in terminals.**\
   An agent, such as Claude Code or Codex, runs as its real TUI in a terminal tab.\
   The app does not read the state of an agent, and it does not coordinate agents.\
   The user can start an agent with a mailbox in one workspace.\
   The engine delivers messages between these programs.\
   The user and the programs decide what work to do.
4. **The design follows the real workflow.**\
   A project is a folder in the projects root.\
   The worktrees of one repository are in one group in the Explorer.\
   Git status shows as decorations in the Explorer, not in a separate panel.\
   A terminal session continues when the app closes or another workspace opens, until the user ends it; the close of its tab ends it, after a question.
5. **A fixed shell, in the style of VS Code.**\
   The activity bar and the side bar take the full height, and the header is only above the editor area.\
   There is no bottom panel.\
   Free docking is only in the editor area.\
   The terminals, the viewers, and the Welcome page are editor tabs.\
   There are no floating toolbars: actions open from context menus and commands.
6. **The user is in control.**\
   The user presses Enter to run a suggested command.\
   For the mail plugin, the user can select **Install** or **Uninstall** to run the agent's command directly in a new terminal.\
   Remote access is off by default, listens only on 127.0.0.1, and MUST require a token.\
   A request can reach only the projects root, the folders that the user opened, and the worktrees of their repositories.
7. **A predictable codebase.**\
   Follow known structures, for example Feature-Sliced Design, a Cargo workspace, and Turborepo.\
   Document only the parts that are different from them.

## Decisions

The owner confirmed these decisions on 2026-11-09.

- **Users:** vvorkflow is for its owner alone, for now.
- **Accessibility:** The app MUST conform to WCAG 2.2 Level AA.
- **Platforms:** The desktop app on macOS, Windows, and Linux comes first, with the headless engine on Linux.\
  [Android](architecture/android.md) is the first mobile client for PC workspaces.\
  iOS is outside the current roadmap (value 1).
- **Webview:** The app uses Tauri 2 with the system webview of each platform.\
  These are WebView2 on Windows, WKWebView on macOS and iOS, WebKitGTK on Linux, and Android System WebView on Android.\
  The app is not limited to Chromium, so check the UI on both Chromium and WebKit.
- **Browser panel:** The IDE has a browser panel, which is a child webview of Tauri 2 multiwebview.\
  Multiwebview needs the `unstable` feature of the `tauri` crate.\
  Until it is stable, follow its API changes at each Tauri update.
- **No agent graph:** The app has no agent graph. The mailbox cannot assign work, execute a message, or start another agent (value 3).
- **Headless engine:** Its name is `vvorkflow-server`.
- **Projects root:** It is `~/vvorkflow`, or the folder in the environment variable `VVORKFLOW_ROOT`.\
  The engine checks it at start, and stops when it is not correct.\
  The desktop app can also open other folders on its own computer, as in VS Code.
- **Terminal sessions:** The engine keeps each session itself, on each platform: the pseudo-terminal, the screen state, and a scrollback with a limit.\
  It uses ConPTY on Windows, and no external terminal multiplexer.\
  To close a tab detaches the tab from its session.\
  Only the Kill action of a menu, or the end of its program, ends a session.
- **Code editor:** CodeMirror 6, because it is light and accessible.
- **Viewers:** A Markdown preview, with GitHub Flavored Markdown and footnotes, and a media viewer for images, video, and audio, as in VS Code.
- **Remote connection:** The owner controls network access with the host firewall, router and private network.\
  We recommend a WireGuard network such as Tailscale.\
  The app MUST NOT require a specific VPN or manage SSH, firewall rules or router ports.\
  The engine MUST authenticate devices and enforce their permissions for [direct connections](architecture/peers.md#direct-remote-access-m31).
- **Terminal privileges:** A shell runs with the user and groups of the engine process.\
  The user handles elevated commands in the terminal.\
  The engine MUST NOT run `sudo` on the user's behalf or store administrator passwords.
- **Terminal screen reader mode:** A setting turns it on.

The owner confirmed these decisions on 2026-12-11.

- **Terminal tabs:** The close of a terminal tab ends its terminal, after a question with two choices: End terminal and Cancel (2026. 12. 11.).\
  A tab with unsaved edits asks with three choices: Save, Do not save, and Cancel.\
  On macOS, `Cmd+W` closes the active tab, and `Cmd+Shift+W` closes the window.
- **Menus:** The window has a menu bar with the commands of the window: the menu bar of the system on macOS, and a menu bar in the title bar on Windows and Linux, as VS Code has (2026. 12. 11.).
- **Updates:** An update of the app does not end a terminal session.\
  The latest compatible engine takes new work and owns the desktop listener.\
  The user sees one engine because the primary routes each terminal request directly to the engine that started that session.\
  Each earlier engine keeps its sessions until they end.
- **Workspaces:** A workspace is a group of projects, as a workspace of VS Code or a solution of Visual Studio.\
  A project that the user opens alone is a workspace of one project.\
  The window shows one workspace at a time.\
  Each tab and each terminal belongs to a workspace, except the Welcome tab and the Settings tab, and comes back when its workspace opens again.
- **Workspace files:** A workspace file keeps the projects and the settings of a workspace, and the user saves it where they like, as a `.code-workspace` file of VS Code.\
  The engine keeps the tabs of each workspace in the projects root, so that they are the same on each computer that connects to the engine.
- **Settings:** The settings come from three layers: the app, the workspace, and the project.\
  A project keeps its settings in `.vvorkflow/settings.json` in its folder, which goes into its repository.
