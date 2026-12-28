# Architecture

The [core values](core-values.md) explain the goals of vvorkflow.\
The [roadmap](roadmap.md) lists current work, acceptance checks and past milestones.

## Parts

```text
Workbench windows  ── Tauri IPC ──  App core
                                     │
                                Local engine  ◄── mutual TLS ──►  Peer engine
```

- The React workbench shows a workspace and sends requests to the native app.
- The Tauri app manages windows, native commands, credentials and engine connections.
- The Rust engine owns workspaces, file access, terminal sessions and Pager messages.\
  Running terminal sessions keep the engine alive when the app closes.
- The Rust protocol types define the JSON Schema for the TypeScript client.

## Design by topic

### [Android client](architecture/android.md)

Pair an Android device with a PC, open workspaces and recover drafts and terminal sessions.

### [Transport and protocol](architecture/protocol.md)

The IPC and network transports, request envelope, events and limits.\
[Transports](architecture/protocol.md#transports), [Protocol](architecture/protocol.md#protocol).

### [Projects and workspaces](architecture/workspaces.md)

The projects root, workspace files, tabs, backups and terminal ownership.\
[Projects root](architecture/workspaces.md#projects-root), [Workspaces](architecture/workspaces.md#workspaces), [Workspace](architecture/workspaces.md#workspace), [Tabs](architecture/workspaces.md#tabs), [Workspace backups](architecture/workspaces.md#workspace-backups), [Terminals of a workspace](architecture/workspaces.md#terminals-of-a-workspace).

### [Engine lifetime](architecture/engine.md)

Process startup, shutdown and the handover between engine versions.\
[Engine process](architecture/engine.md#engine-process), [Engine versions](architecture/engine.md#engine-versions), [Child processes](architecture/engine.md#child-processes).

### [Terminals](architecture/terminals.md)

Sessions, profiles, terminal screens, input, output and session shutdown.\
[Terminal sessions](architecture/terminals.md#terminal-sessions), [Session](architecture/terminals.md#session), [Profiles](architecture/terminals.md#profiles), [Screen state](architecture/terminals.md#screen-state), [Attach, output, and input](architecture/terminals.md#attach-output-and-input), [Engine stop with sessions](architecture/terminals.md#engine-stop-with-sessions).

### [Pager](architecture/mail.md)

Agent registration, notification hooks and message delivery on one or more engines.\
[Workspace messages](architecture/mail.md#workspace-messages), [Pager between engines](architecture/mail.md#pager-between-engines).

### [File access](architecture/files.md)

File paths, text, byte ranges, changes, directory entries and external apps.\
[Files](architecture/files.md#files), [Paths](architecture/files.md#paths), [Text](architecture/files.md#text), [Ranges](architecture/files.md#ranges), [Changes](architecture/files.md#changes), [Entries](architecture/files.md#entries), [External apps and file managers](architecture/files.md#external-apps-and-file-managers).

### [Engine connections](architecture/peers.md)

Connections between devices, pairing, trust, permissions and remote access.\
[Remote access](architecture/peers.md#remote-access), [Remote engine](architecture/peers.md#remote-engine), [Connection manager](architecture/peers.md#connection-manager), [Direct remote access (M31)](architecture/peers.md#direct-remote-access-m31), [Desktop access and pairing](architecture/peers.md#desktop-access-and-pairing), [How the engine checks permissions](architecture/peers.md#how-the-engine-checks-permissions).

### [Search and Git](architecture/tools.md)

Search, source control, file navigation, editor navigation and Git review.\
[Search](architecture/tools.md#search), [Source Control](architecture/tools.md#source-control), [Editor navigation](architecture/tools.md#editor-navigation), [File navigation, search and source control](architecture/tools.md#file-navigation-search-and-source-control), [Integrated Git review](architecture/tools.md#integrated-git-review).

### [Workbench](architecture/workbench.md)

Commands, input, menus, the palette, Agents, Pager, Settings, the browser, and the query keys and stores of the web UI.\
[Query keys](architecture/workbench.md#query-keys), [Commands and input](architecture/workbench.md#commands-and-input), [Command palette](architecture/workbench.md#command-palette), [Menus](architecture/workbench.md#menus), [Agents](architecture/workbench.md#agents), [Pager view](architecture/workbench.md#pager-view), [Settings](architecture/workbench.md#settings), [External terminal](architecture/workbench.md#external-terminal), [Browser panel](architecture/workbench.md#browser-panel).

### [Resource and security rules](architecture/limits.md)

Memory limits and security rules for the app and the engine.\
[Memory limits](architecture/limits.md#memory-limits), [Security](architecture/limits.md#security).
