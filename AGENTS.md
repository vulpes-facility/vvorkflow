# AGENTS.md

vvorkflow is a light IDE on a Rust engine and Tauri 2.\
The user opens folders to see and edit them, and opens terminals to run commands and agents, such as Claude Code and Codex.\
The engine runs on the user's computer or headless on a remote machine.\
Its owner uses it alone, for now.\
The desktop app has its design tokens, its window shell, the Welcome tab, the terminal tabs on the sessions of the engine, an Explorer that reads real folders and their git status with a menu for their entries, the file tabs with the code editor, the diff, the Markdown preview, and the media viewer, which read again when a file changes, and a connection manager for the local engine and the remote engines.

## Index

- `README.md` - The requirements, the start steps, the tasks, the folder layout, the generator commands, and the branch strategy.
- `docs/core-values.md` - The quality bar, the purpose, the core values in priority order, and the decisions that the owner confirmed.
- `docs/architecture.md` - The parts of the app and the index of the architecture documents.
- `docs/architecture/android.md` - The Android connection, workspace, draft and terminal lifetimes.
- `docs/roadmap.md` - The current work, acceptance checks and status of each milestone.
- `docs/architecture/protocol.md` - The IPC and network transports, request envelope, events and limits.
- `docs/architecture/workspaces.md` - The projects root, workspace files, tabs, backups and terminal ownership.
- `docs/architecture/engine.md` - Process startup, shutdown and the handover between engine versions.
- `docs/architecture/terminals.md` - Sessions, profiles, terminal screens, input, output and session shutdown.
- `docs/architecture/mail.md` - Agent registration, notification hooks and message delivery on one or more engines.
- `docs/architecture/files.md` - File paths, text, byte ranges, changes, directory entries and external apps.
- `docs/architecture/peers.md` - Connections between devices, pairing, trust, permissions and remote access.
- `docs/architecture/tools.md` - Search, source control, file navigation, editor navigation and Git review.
- `docs/architecture/workbench.md` - Commands, input, menus, the palette, Agents, Pager, Settings, the browser, and the query keys and stores of the web UI.
- `docs/architecture/limits.md` - Memory limits and security rules for the app and the engine.
- `docs/conventions/agent-instructions.md` - The rules for `CLAUDE.md`, `AGENTS.md`, `docs/conventions/`, and the format of each index.
- `docs/conventions/writing.md` - How to write the documents: English, ASD-STE100, BCP 14 keywords, and Semantic Line Breaks.
- `docs/conventions/git.md` - Git Flow, branch names, signed Conventional Commits, and release merges.
- `docs/conventions/design.md` - The design rules: the tokens, WCAG 2.2 AA, the window shell, and the stories and screen captures.
- `docs/conventions/engine.md` - The rules that keep each request of the engine in the opened folders, and their known limit.
- `docs/conventions/engineering.md` - The engineering rules for designs and reviews cover dependency inversion, starting programs without a shell, blocking work off the main thread, normalized path types at each boundary, files that take their place at once, a match of each kind of message once, engine errors from their constructors at each boundary to a client, and the recovery of a poisoned lock.
- `docs/conventions/tooling.md` - How to reuse libraries across platforms and apply the project rules for oxlint, shadcn, Node.js, Rust, Turborepo and the `crates/` folder.
- `docs/conventions/release.md` - The release decisions of the owner: the systems, the packages, the signatures, release-please, and the updates through GitHub Releases with their key.
- `docs/conventions/performance.md` - Where the performance baseline of the app runs, its fixed scenarios, and the form of its result.
- `apps/desktop/` - The desktop app: the React web UI in `src/`, and the Tauri 2 shell in `src-tauri/`.
- `apps/desktop/src/app/android.tsx` - The Android entry point, theme and query cache.
- `apps/desktop/src/pages/android/` - PC pairing, workspace navigation, text editing and terminal controls on Android.
- `apps/desktop/src/pages/android/model/ports.ts` - The ports of the Android UI to the PC, the app core and the system, which `api/ports.ts` builds.
- `apps/desktop/src/shared/licenses/` - The read-only view of the third-party notices, which About opens on the desktop and Settings opens on Android.
- `apps/desktop/src-tauri/src/notices.rs` - The reader of the third-party notices in the web bundle of the app, with no network.
- `apps/desktop/src-tauri/src/blocking.rs` - The one way of the app core to run work that can wait, such as files and the credential store, off the main thread and the workers of the async runtime.
- `apps/desktop/src/shared/ui/xterm-internals.ts` - The only module that uses the private parts of xterm.js, with a check of each part.
- `apps/desktop/src/shared/editor/` - The common CodeMirror theme, indentation, line endings, and the diff of the diff views.
- `apps/desktop/src/shared/file-icon/` - The icon and the color of each file type, with the generated icons of the Material Icon Theme and their MIT license.
- `apps/desktop/src-tauri/src/android.rs` - The native commands available to the Android WebView.
- `apps/desktop/src-tauri/src/android/copies.rs` - Checks a PC file and shares a read-only copy with an Android viewer.
- `apps/desktop/src-tauri/src/pc_transfers.rs` - Cancels a pending copy when its Android confirmation sheet closes.
- `apps/desktop/src-tauri/src/pc.rs` - The Android device identity, PC pins and remote connections.
- `apps/desktop/src-tauri/gen/android/` - The Android Gradle project, activity and network permission request, and the license gate and notices of its libraries.
- `apps/desktop/e2e-app/android.test.ts` - The debug WebView check with a disposable PC engine.
- `apps/desktop/src-tauri/src/workbenches.rs` - Native workspace windows, routers and workspace claims.
- `apps/desktop/src-tauri/src/tray/` - The tray of the local engines: its model, its controller with Tauri, and the parts that differ by system.
- `apps/desktop/src-tauri/src/instance.rs` - One app process for each settings folder, which opens the window of a later start.
- `apps/desktop/src-tauri/src/drafts.rs` - Local backups of remote workspaces by device and workspace key.
- `apps/desktop/src-tauri/src/remote_copies/` - The checked copies of the files of remote engines: the classifier, the names, the mark of origin and the cache.
- `apps/desktop/scripts/build-server.mjs` - Builds the engine process `vvorkflow-server` before `tauri dev` and `tauri build`, and copies it as the sidecar of the bundle.
- `apps/desktop/src/app/styles/tokens.css` - The design tokens, the only source of design values, for the light and the dark theme.
- `apps/desktop/src/pages/workbench/` - The window shell: the activity bar, the side bar, the title bar with the menu bar of Windows and Linux, the menus, the editor area with the tabs of the current workspace, the status bar, the Welcome tab with the recent workspaces, the dialog that asks for a name, the connection manager of the engines, the Explorer tree with its menu, the Workspaces view of the recent workspaces of each engine, the Search view, the command palette, the Settings tab, the browser tabs, the terminal tabs, the file tabs with their saves, the code editor with its diff, the Markdown preview, and the media viewer.
- `apps/desktop/src/pages/workbench/ui/ports.ts` - The grouped ports of the workbench page and their contexts, which `ui/workbench.tsx` builds once.
- `apps/desktop/src/pages/workbench/api/` - The connection of the workbench page to the engine and the app core: the projects, the workspaces, the Explorer, the files, the terminals, the settings layers, and the commands of the app core, which `ui/workbench.tsx` gives to the page.
- `apps/desktop/stories/` - The Storybook stories of the screens and the tokens, which the screen capture uses.
- `apps/desktop/fixtures/` - The sample data of the stories, which the code in `src/` never imports.
- `apps/desktop/e2e-app/` - The tests of the real app on Linux and Windows with a small WebDriver client on `fetch`, the check of the Windows update, the checks with real input of the system on a Windows runner of CI, and the check of the app core with WKWebView on macOS.
- `apps/desktop/src/shared/api/engine.ts` - The client of the engine: each request through the Tauri IPC, with its answer parsed by the generated protocol, and the stream of the events and the frames of the terminal sessions.
- `apps/desktop/src/shared/api/sessions.ts` - The client side of the terminal sessions: the routing of the stream to the terminals, the acknowledgments, the order of the requests, and the contract between a session and a terminal tab.
- `apps/desktop/src/shared/api/worktrees.ts` - The watches of the worktrees on the connection of the app core, which watch each worktree before its first read and again when the engine answers after the connection ends.
- `apps/desktop/src/shared/api/stream.ts` - The route of each message of the stream to the terminal sessions, to the watches of the worktrees, to the IDE watch, or to the recovery.
- `apps/desktop/src/shared/api/ide.ts` - The IDE watch of a workbench window, which watches its workspace on each connection and gives the actions of agents to the page.
- `apps/desktop/src/shared/api/recovery.ts` - The restore of the watches, the terminals, the session list, the mail and the workspace when a probe reaches the engine after the connection ends.
- `crates/vvorkflow-protocol/` - The protocol of the engine, as serde types, and its JSON Schema in `schema/`, the source of the TypeScript client.
- `crates/vvorkflow-protocol/src/journal.rs` - The journal of the workspace states and the local backups, which writes only the changes of each save.
- `crates/vvorkflow-server/mail/skills/vpager/SKILL.md` - The Pager instructions in Claude Code, Codex and Antigravity.
- `crates/vvorkflow-server/src/agent_tools/bundle.rs` - The local installer of the Pager plugin that ships with the IDE.
- `crates/vvorkflow-server/src/agent_tools/plugin.rs` - The read-only inventory of Pager plugin registrations and versions on this computer.
- `crates/vvorkflow-server/` - The engine process, the app client and the primary engine that routes terminal requests to the earlier engines on the same computer.
- `crates/vvorkflow-server/src/direct/access/primary.rs` - The local handover of the desktop listener and the recovery of the previous owner if the handover fails.
- `crates/vvorkflow-server/src/atomic_file.rs` - The one way of the engine process and the app core to put a file in its place at once.
- `crates/vvorkflow-engine/src/names.rs` - The one rule of the names `.git` and `.vvorkflow`, which the engine, the engine process and the app core use.
- `crates/vvorkflow-engine/` - The engine: the projects root, the folders, the worktrees, the files and their entries, the watch of the worktrees, and the git status, inside the roots that the user opened, the terminal sessions with the state of their screens and the shells of their profiles, and the workspaces with the state of their tabs.
- `third-party/` - The accepted licenses, the template and the scripts that write the third-party notices of each product, the manifest of the GStreamer plugin of the Linux packages, and the fixtures of the license gates.
- `apps/desktop/scripts/notices.ts` - The Vite plugin that writes the notices of the web packages of a build and refuses a license outside the list.
- `.env.example` - The environment variables of the engine, such as the projects root `VVORKFLOW_ROOT`.
- `package.json` - The root scripts that run each task with Turborepo and check the format of the documents, and the pinned versions of pnpm and Node.js.
- `pnpm-workspace.yaml` - The workspace packages, and the packages that may run install scripts.
- `turbo.json` - The root tasks `build`, `dev`, `lint`, `check-types`, `test`, and `format`, and the root files that change every task.
- `Cargo.toml` - The Cargo workspace and its member crates.
- `rust-toolchain.toml` - The pinned Rust version and its components.
- `commitlint.config.js` - The commit message rules: Conventional Commits, with the pnpm package names as scopes.
- `lefthook.yml` - The git hook that checks each commit message with commitlint.
- `.github/workflows/ci.yml` - The CI checks that run on each pull request, on `develop`, and on `main`, with the format of the documents on each change.
- `.github/workflows/release.yml` - release-please, and the packages of each system that go to its release.
- `.github/actions/android/action.yml` - The JDK, Android SDK packages, NDK and Rust targets of the Android CI job and the Android release job.
- `release-please-config.json` - The release-please settings: one version for the repository, with the tag `v<version>`, written in the configuration of Tauri.
- `LICENSE` - The GNU Affero General Public License, version 3, of the repository from version 0.19, with the copyright line and the notice in `README.md`.
