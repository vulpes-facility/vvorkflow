# Workbench

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

## Workspace windows

**File > New window**, the palette command and the configurable `mod+Shift+N` shortcut open a native window.\
The first window can restore the last workspace.\
It opens on the engine that a window moved to last, and the folders of the command line always open on the local engine ([Workspace](workspaces.md#workspace), rule 7).\
Each additional window starts on Welcome with the local engine.\
The app MUST run one process for each settings folder and engine.\
A second start of the app with the same settings folder MUST open a new window in the running app, as New window does, with the folders of its command line, and then stop.\
When a window owns the workspace of its first folder, that window MUST get the focus instead, and no new window opens.\
The running app MUST take the foreground only as the operating system allows, and MUST NOT press a key to take it, because a pressed key can end a composition of the IME in the window of another program.\
On Windows, the second start lets the running app take the foreground, which works only when the second start can take it, for example when the program in the foreground started it.\
Else Windows decides: it gives the app the foreground, for example when its foreground lock has run out, or it refuses, and the taskbar button of the window flashes while the program in the foreground keeps the keyboard focus (`apps/desktop/e2e-app/foreground.test.ts`).\
An app with another settings folder, such as a test or a check build, runs alone, and so does a build with its own engine, such as another version or a debug build.\
The running app listens beside the engine endpoint of the user, with the same checks of the user (`apps/desktop/src-tauri/src/instance.rs`).\
The window owns its router, terminal stream, media listener, child browser views and workspace claim.\
The claim holds the workspace of the window and the workspaces that it continues ([Terminals of a workspace](workspaces.md#terminals-of-a-workspace)).\
The operating system menu sends actions to the focused window.\
Each window hears only the events that the app core sends to it, such as a menu command, a new address of one of its browser pages and a change of the peers, and not the events of the other windows.\
A second claim for the same engine and canonical workspace key MUST focus the first window.\
Before writing a workspace file or backup, the app MUST reject a request for a workspace that another window owns on that engine.\
This check also applies when **Add project to workspace** opens a save dialog before the new workspace has a claim.\
Closing a window releases its claim and connections.\
A close of tabs or of the window with unsaved edits asks one question at a time: a new question gets the answer Cancel for the open one, so that each question gets one answer.\
Only the first answer to the open question acts: a second answer, such as a second click on Save, and an answer to a question that a new one replaced do nothing.\
For the answer Save, a tab whose edits reached the disk since the question counts as saved, and a save that fails keeps its tab and the window open, with the error as a notice in the status bar.\
The engine keeps the running terminals.\
The title bar and the title of the native window, which the taskbar and the window switcher show, MUST show the name of the workspace of the window.\
While the window restores its connection to the engine ([Protocol](protocol.md#protocol), rule 14), the status bar shows one notice, "Reconnecting…", from the first probe that does not reach the engine until a probe reaches it.\
A first probe that reaches the engine shows no notice.\
The notice follows the rule of the notices ([Design](../conventions/design.md), "Shell", item 8), so it never moves the layout.

## Status bar notices

1. The status bar MUST keep the order, actions and live regions of the [notice rules](../conventions/design.md#shell), item 8.\
   Each window keeps its latest 100 notices in memory, newest first.\
   A notice goes in the list even when another notice has priority or the tab of the notice is inactive.\
   A new failed action can repeat a message.\
   A redraw of the same state MUST NOT add it again.\
   A failed Git action also goes in the list and keeps its message in Source Control.
2. The **Notifications** button at the right end of the bar shows the count of unseen errors.\
   Information goes in the list but does not add to the count.\
   The button keeps the same width for each count.\
   It opens the list over the content of the window.\
   The current notice opens the same list with the focus on its entry.\
   If the entry is absent, selecting the notice adds it to the list again.\
   The list MUST NOT move or resize the editor or the status bar.
3. Each entry shows its source, local time and full message.\
   **Copy** writes the message to the clipboard with its line breaks.\
   Opening the list marks its entries as seen, including entries that arrive while it is open.\
   This MUST NOT dismiss a notice or run its actions.\
   Dismissing a notice leaves its entry in the list.\
   Closing the window discards the list.
4. Work that runs, such as a [switch of the workspace](workspaces.md#workspace-switches), shows in the place of the notice with an indeterminate progress mark.\
   It is the result of the last action, so a notice that can lose edits comes first.\
   As the wait of a chord, it has no entry in the list.
5. The **Remove** button (X) of an entry removes only that entry.\
   Its name and tooltip give the source and the position in the list.\
   The focus moves to the next entry, or to the previous entry if the user removes the last one.\
   **Clear all** in the header clears the list of this window without confirmation.\
   When the list becomes empty, the focus moves to the message "No notifications yet." and the header hides **Clear all**.\
   Neither action dismisses a current notice or changes its actions.\
   A new failure with the same message has its own entry and counts as unseen when the list is closed.

## Tray

1. The app shows a tray icon while at least one local engine in the runtime folder of the user runs ([Engine status](engine.md#engine-status)).
   - On Windows, the notification area shows the color icon of the app.\
     Its tooltip tells the release and the sessions of the engine, such as `vvorkflow · Engine v0.9.0 · 2 sessions`, or the count of the engines and their sessions.
   - On macOS, the menu bar shows a monochrome template of the app mark.\
     The app uses the Accessory activation policy while it stays with no window.\
     The Dock icon is hidden until a window opens and the app restores the Regular policy.\
     To open a window during this time, use the menu bar icon or start the app again from Finder or Spotlight.
   - On Linux, the app uses AppIndicator only when the session D-Bus watcher `org.kde.StatusNotifierWatcher` reports `IsStatusNotifierHostRegistered` as true.\
     A background poll connects to the session bus.\
     When the last window closes, the app checks the host again with this connection.\
     If the connection is not ready, the app exits.\
     GNOME can require the AppIndicator extension.\
     If the host or indicator library is missing, or the icon cannot be created, the last window MUST close the app.\
     If the host goes away while the app has no window, the app ends at the next check.
2. The tray reads the lock and the status file of each engine every 2 seconds, and again when the system asks the app to exit.\
   It never keeps a connection to an engine or polls it, and it never starts an engine.
3. When the last window closes while the tray shows, the app stays, with the tray and no window.\
   The last window releases the [base connection](engine.md#desktop-base-engine).\
   The engines keep their sessions, and stop by the idle rule ([Engine process](engine.md#engine-process), rule 8).\
   Only a window that opens ends this stay, by any path, such as the tray or a later start of the app: a window that fails to open keeps the stay.\
   When no local engine runs and no window is open, the app hides the tray and ends.
4. On Windows, a left click on the icon gives the focus to the window that had it last, or opens a window as a start of the app does when no window is open.\
   A right click opens the menu on Windows.\
   On macOS, clicking the icon opens the menu and MUST NOT open or focus a window.\
   On Linux, the desktop host handles the click.\
   The menu has these rows.
   - **Open window**, which opens a window as a start of the app does; while a window is open, the row is **New window**, and opens a new window.
   - A row for each engine, which only tells its release and its sessions, such as **Engine v0.9.0 · 2 sessions**.\
     When more than one engine runs, each row also tells **(primary)** or **(earlier)** ([Engine versions](engine.md#engine-versions)).\
     An engine of a release before the status files shows only its release.
   - **Stop engine…**, or **Stop all engines…** when more than one engine runs.
   - **Quit**.
5. A stop reads the sessions of each engine, from its status file, or through one connection for an engine of an earlier release.\
   When no engine has a session, the app sends `shutdown` without `force`, and asks nothing.\
   Else a dialog of the system asks first, with the count of the sessions, such as "The engine has 2 terminal sessions. Stopping it ends each session."\
   Only **Stop engine** or **Stop all engines** in that dialog sends `shutdown` with `force` ([Engine stop with sessions](terminals.md#engine-stop-with-sessions)).\
   An engine where a session starts after the read refuses `shutdown` without `force`, and the app shows its message.\
   An open window whose engine stops starts that engine again with its next request.
6. **Quit** in the tray, **Quit vvorkflow** on macOS, and **File > Exit** on Windows and Linux close each window, with the question about its unsaved edits, and end the app after the last window.\
   When a window stays after its question, the quit stops there, and a later close of the last window keeps the app for the tray again.\
   The engines and their sessions keep running.\
   An update also ends the app with no tray, from the end of its download, because the installer closes the windows; an update that fails keeps the tray again.
7. The model of the tray has the rules of the rows, the question and the exit, with no Tauri (`apps/desktop/src-tauri/src/tray/model.rs`).\
   The controller runs them with Tauri, and each system adds its icon and its behavior in `apps/desktop/src-tauri/src/tray/platform.rs`.

Status: done on Windows, macOS and Linux, with the unit tests of the model in `apps/desktop/src-tauri/src/tray/model.rs`.\
`apps/desktop/e2e-app/app.test.ts` checks the tray on Windows.\
On Linux with no tray host, it checks that the app exits after its last window and that its engine keeps running.\
`apps/desktop/e2e-app/macos.test.ts` checks that the app leaves the Dock after its last window and comes back when a second start opens a window.

## First render of a desktop window

Before React mounts the page, the window calls `bootstrap` once.\
The app core gives the app settings, the engine catalog with the active engine of the window, and the last side bar view and open state of that window.\
The app keeps the side bar state in memory across a change of engine and discards it when the window closes.\
The page applies the theme, puts the settings and the catalog in the query cache, and keeps the display values in a store before the first render ([Query keys](#query-keys)).

The app core allows up to 500 ms for the local display read and the counts of drafts in local backups.\
It asks no remote engine and reads no credentials for this step.\
It adds the current window claims to the answer for this page.\
The [first answer](limits.md#desktop-display-values) contains only the lists for the open engines and the base, and facts and terminal profiles for the current engine.\
An open Workspaces view can also request the saved sections and sharing.
An open local Agents view can request local inventory.\
Each local window also gets the last available allowance reports so that the first frame of **Agents** has the meters even if the window opens in Explorer.\
This step does not start an agent program.\
Opening Workspaces or Engine settings later requests the display values for that view from the local engine.
The app checks the catalog again before it gives the window these values.\
When the base fails, Settings still opens and the status bar reports the problem.\
The same call subscribes to changes of the base connection, including recovery and retirement.

The page keeps the [display values](protocol.md#desktop-display-values) separate from the answers to live requests.\
The status bar can show the last engine version and the terminal menu can show the last profile names before the active engine answers.\
The page MUST check a profile from this list with the active engine before it starts a terminal with that profile.\
A refresh or a failed read MUST keep the last successful values visible when the user reopens a view on the same page.\
An engine that the user removed or can no longer access supplies no display values.

## Query keys

The web UI keeps the answers of the app core and of the engines in the query cache of the page (TanStack Query).\
Each piece of data has one key.

1. Each key starts with its scope.\
   `['base']` is the scope of the data of the app core and the base engine, such as the settings, the engine catalog, the access of the local engine, the sharing list, and the inventory of the local agents and plugins.\
   `['engine', id]` is the scope of the data of one engine, such as the files, the folders, the git state, the sessions, the search, and the Pager.\
   The id is the id of the engine in the catalog, or `local` for the local engine.\
   The [Pager view](#pager-view) uses the selected engine ID and the workspace key for its data.\
   Its list of available engines has the key `['base', 'pager-engines']`.\
   On Android, the id is the id of the PC of the connection.
2. The active engine of a window supplies the content of its workspace.\
   The page reads the id of the active engine from the catalog and gives it to its views with `ActiveEngine` in `apps/desktop/src/shared/lib/state/query-scope.ts`.\
   The data of two engines MUST NOT share a key, also as the start of a key, so that an invalidation for one engine never reads the data of another engine again.\
   `apps/desktop/tests/query-keys.test.ts` checks this rule.
3. A factory of each domain gives the key and the options of each query with `queryOptions`, such as `directoryQuery` in `apps/desktop/src/pages/workbench/model/explorer.ts`.\
   Each `useQuery`, `setQueryData`, and invalidation MUST take its key from a factory.\
   The keys of the workbench are in `apps/desktop/src/pages/workbench/model/query-keys.ts`, the keys of the Android app are in `apps/desktop/src/pages/android/model/queries.ts`, and the keys that more than one page uses are in `apps/desktop/src/shared/api/queries.ts`.\
   Code MUST NOT write a key as an array literal outside these files.
4. The query cache keeps only the answers of the app core and the engines.\
   A value that the page keeps for itself, such as the state of the base connection, the display values, or the count of the changes of the workspace, MUST be in a store of `createStore` in `apps/desktop/src/shared/lib/state/emitter.ts`.\
   A set of listeners MUST be an emitter of `createEmitter` in the same file.

## Ports of the page

The workbench page reads the engine, the app core and the system only through its ports (`apps/desktop/src/pages/workbench/ui/ports.ts`).

1. The ports are in groups: the app and its window, the connection, the engines, the workspaces, the files, the terminals, the agents, and the settings.\
   A component MUST take only the group that it uses.\
   A port that is missing, as in a browser, turns its feature off.
2. `apps/desktop/src/pages/workbench/ui/workbench.tsx` builds each group once, from the hooks of the engine and from `nativePorts` in `apps/desktop/src/pages/workbench/api/ports.ts`.\
   `nativePorts` gives the ports of the app core and the system, and none in a browser, such as the stories, so `workbench.tsx` has no check of its own for the app core.
3. Each group has its own context, so that a panel of the editor area renders again only when a group that it reads changes.\
   The state of the page that the panels read, such as the appearance and the zoom of the terminals, is in `PanelState`.
4. The stories keep one argument for each port, and `apps/desktop/fixtures/workbench-ports.ts` puts the arguments in the groups.\
   `apps/desktop/tests/workbench-ports.test.ts` checks that each argument reaches one group.
5. The page puts each concern of its state in a hook of `apps/desktop/src/pages/workbench/model/`, such as the notices, the settings of the window, the font tokens, the status of the engine, and the update of the app.\
   A hook takes only the ports and the values of its concern.\
   The editor dock is `useEditorDock` in `apps/desktop/src/pages/workbench/ui/editor-area/use-editor-dock.ts`, because it drives dockview.\
   It keeps the active tab, the groups, and the tabs of the workspace and of its terminals, and it opens each tab that a command asks for.
6. `commandTable` in `apps/desktop/src/pages/workbench/model/command-table.ts` makes the commands of the window from the facts of the page and its actions, with no state of its own.\
   An action that the ports do not give is absent.\
   The table decides from the facts, such as the kind of the active tab, which of the other commands can run now.\
   `apps/desktop/tests/command-table.test.ts` checks these rules with no window.\
   `tabContent` in `apps/desktop/src/pages/workbench/model/tab-content.ts` finds what the active tab shows, and `activeTabCommands` in `apps/desktop/src/pages/workbench/ui/editor-area/active-tab-commands.ts` gives the facts and the actions of the active tab and the groups to the table.\
   `useCommandTable` in `apps/desktop/src/pages/workbench/model/use-command-table.ts` makes the table, its keys, the menus of the window and of the system, and the notice of a chord.
7. Each view of the side bar is a section component next to the view, such as `apps/desktop/src/pages/workbench/ui/explorer/explorer-section.tsx`.\
   A section takes only the values and the actions of its view, and opens tabs through `TabOpener` in `apps/desktop/src/pages/workbench/ui/editor-area/tab-opener.ts`, with no access to dockview.
8. `paletteSource` and `statusItems` in `apps/desktop/src/pages/workbench/model/` make the lists of the command palette and the items of the status bar from the facts of the page.\
   The status bar draws the icon that each item names.\
   `apps/desktop/tests/palette-source.test.ts` and `apps/desktop/tests/status-items.test.ts` check them with no window.
9. `WorkbenchLayout` in `apps/desktop/src/pages/workbench/ui/workbench-layout.tsx` is the window shell, which places the activity bar, the side bar or its drawer, the title bar, the editor area, and the status bar.\
   `WorkbenchProviders` in `apps/desktop/src/pages/workbench/ui/workbench-providers.tsx` gives the contexts of rule 3 and the other contexts of the panels.
10. A flow of the page that changes state in more than one part is a hook next to the part that starts it, and it takes only the ports and the values of the flow:
    - `useFileLinks` in `apps/desktop/src/pages/workbench/ui/file/use-file-links.ts` gives the file links of the terminals and of the Markdown documents, and the question for a file outside the worktrees, and opens their tabs through `TabOpener`.
    - `useProjectRemoval` in `apps/desktop/src/pages/workbench/ui/explorer/use-project-removal.ts` is Remove from workspace.\
      `apps/desktop/tests/project-removal.test.ts` checks which tabs and terminals go, and that a refusal of the engine changes nothing.
    - `usePageActions` in `apps/desktop/src/pages/workbench/ui/page-actions.ts` gives the actions of the Welcome and Settings tabs, with the availability of their commands.\
      `apps/desktop/tests/page-actions.test.ts` checks it with no window.

## Workspaces view

1. **Workspaces** in the activity bar, after **Explorer**, and **Show Workspaces** in the command palette open the view.\
   The view shows one section per engine, with the local engine first.\
   In the view, the local engine always has a section, so the sections do not move when a window leaves it.\
   The app core asks the base engine for its local rows, including when all windows use remote engines.\
   The base keeps each successful list and its terminal counts in [display memory](protocol.md#desktop-display-values).\
   The app core adds the claims of the windows and counts of drafts in local backups for each caller.\
   Only a successful read with no rows means **No recent workspaces**.\
   A section with no answer yet has one fixed row that says **Reading workspaces…**.\
   When the page opens, the view uses the last answers from the [first render](#first-render-of-a-desktop-window).\
   The same page keeps the rows, counts, selection and scroll position when the view closes.\
   During a refresh, a section with an answer MUST keep its rows and count without a spinner, loading message or busy state.\
   Each engine has its own read with a 3-second deadline.\
   A slow peer MUST NOT delay the other sections.\
   On a connection failure, keep the last successful rows and count, show **Offline** in the header and offer **Retry** in the status bar.\
   A first failure shows its reason and **Retry**.\
   A read refusal or missing credential clears the rows and offers **Engine settings**.\
   A removed engine or disabled remote connection MUST NOT contribute saved rows.
2. A row shows the name and the path of a workspace.\
   Under them, the row tells in words the running terminals of the workspace, the unsaved edits of its last backup, and the window that shows it: this window or another window of the app.\
   A workspace that another window shows or continues ([Terminals of a workspace](workspaces.md#terminals-of-a-workspace)) is in another window.\
   A workspace that this window only continues names no window, so that the user can switch back to it.\
   The unsaved edits are the drafts of the backups of this app ([Workspace](workspaces.md#workspace), rule 10).\
   A remote engine that does not list its terminals to this device gives no terminal counts.
3. A click on a row or Enter shows the workspace, with no question.\
   When another window shows the workspace, that window gets the focus, and this window stays as it is, with no backup before.\
   Else this window writes its backup and opens the workspace; the workspace before keeps its running terminals, and its backup keeps its tabs and its edits.\
   For a workspace of another engine, the app core releases the claims of this window, moves the window to that engine, and loads the window again, which then opens the workspace.\
   When the app core cannot reach that engine, the window stays on its engine with its workspace.\
   A row of a section that shows its last answer waits for the new answer first (rule 4), in the progress of the switch ([Workspace switches](workspaces.md#workspace-switches)).\
   The wait, the backup, and the open are one switch: a newer switch replaces it, and an answer that comes after that starts nothing.
4. The menu of a row opens with a right click, the Menu key, or Shift+F10.\
   It has **Switch to workspace**, **Open in new window**, and **Remove from recent**.\
   For a workspace of the local engine, it also has the action that changes what the other devices see of it: **Hide from other devices** for a shared workspace, **Show to other devices** for a hidden one, and **Share with other devices** for one that is not shared ([Shared workspaces](peers.md#shared-workspaces), rule 13).\
   A hidden workspace tells **hidden from other devices** under its name.\
   **Open in new window** opens the workspace in a new window on its engine, or gives the focus to the window that shows it.\
   **Remove from recent** takes the workspace out of the recent workspaces of its engine, and the engine keeps its state ([Workspace](workspaces.md#workspace), rule 11).\
   When this action uses a temporary connection, the app waits up to 3 seconds for the answer.\
   While a window shows the workspace, while a terminal of it runs, or while it has unsaved edits, that item is disabled and tells the reason.\
   The error of an action shows as a notice in the status bar.\
   An action on a row of a section that shows its last answer (rule 1) waits for the new answer of that section, with no other request, and then acts on the row of the same workspace, with the windows of now.\
   A menu that stays open while a new answer comes acts on the row of the same workspace in the new answer, and shows its items and their reasons for that row.\
   When the workspace left the list, or the engine gives an error, the action does nothing and tells it in the status bar.\
   An action that finds no read of the view for its section, as after the view closed, also does nothing and tells it in the status bar.\
   A view that closes starts no other request, and an action that already waits for a read of the view can still act on its answer.
5. The rows of a section follow the listbox pattern of the WAI-ARIA Authoring Practices, with one tab stop in each section.\
   The arrow keys, Home, and End move between the rows, as in the Explorer.\
   A section folds only as a whole ([Side bar views](../conventions/design.md#side-bar-views)).\
   When a new answer takes away the row with the focus, the focus goes to the first row of its section, or to the header of the section when no row stays.
6. **Switch workspace…** (`Ctrl+R`, also on macOS, the key of **Open Recent** of VS Code) in the command palette and **File → Open Recent → More…** open the same list in the palette.\
   Each choice tells its engine when the app uses more than one engine, and its window.\
   A terminal gives Ctrl+R to its program, such as the history search of a shell.
7. The view, the list, **Open Recent**, and the **Recent** section of the Welcome tab read one list of the app core.\
   The window reads it again when the view or the list opens, when a window of the app shows another workspace or closes, when the window opens a workspace, after **Remove from recent**, and when a terminal on the engine of the window starts or ends.\
   When a visible window gets the focus, it refreshes the local section and engines of open windows.\
   An open Workspaces view or list can also refresh saved engines in parallel.\
   A window reuses an open connection when possible and otherwise opens a temporary one for a saved engine.\
   The app MUST NOT poll or discover additional peers in the background.\
   Selecting a saved row in Welcome or the system menu can request that source when the view has no live read.\
   On removal, loss of access or a change of identity, the app invalidates the affected display values and rejects older answers.\
   On Windows and Linux, the window also reads the list when the File menu opens.\
   On macOS, the window with the focus updates the system menu when the list changes.\
   The Android app does not have this view.
8. **Open Recent** shows at most 10 workspaces in list order.\
   For one engine, it shows the workspace names, with the parent folder for names that occur more than once.\
   For more engines, each nonempty group has a disabled engine name above the entries, with a separator between groups.\
   The local engine comes first. Each group gets one place, then a second if possible, before the first groups take the remaining places.\
   The workspace of this window is disabled. Each other entry has the same action as in **Switch workspace…**.\
   An empty list shows **No recent workspaces** disabled. A separator and **More…** always end the submenu.\
   The window maps the command IDs `open-recent:0` to `open-recent:9` to the current entries. The native menu returns only the ID.\
   Open Recent includes the local rows even when the active engine is remote.
9. The [base connection](engine.md#desktop-base-engine) keeps the local engine available while windows are open.\
   The user can retry a failed read without changing the engine of the window.
10. The header of the section of an engine that answers has **New workspace** and **Open folder**, whose names name the engine, such as **New workspace on Build box**.\
    **New workspace** asks for a name, makes a project of that name in the projects root of that engine, and shows it, as a click on a row does.\
    A refusal of the engine, such as a name that the root has already, stays in the dialog with the name.\
    **Open folder** of the local engine picks a folder of this computer.\
    **Open folder** of a remote engine opens the [folder picker](#open-folder) for that engine.\
    The folder then shows, as a click on a row does: the window that shows it gets the focus with no question and no backup, or this window writes its backup and moves to that engine.\
    **Open folder** of the Welcome tab follows the availability of **Open folder…**.\
    **Open folder…** (`Ctrl+K Ctrl+O`; `Cmd+O` on macOS) of a window on a remote engine opens the same dialog for that engine, and such a window has no **Open workspace…**, because a workspace file is a file of this computer.\
    The buttons are 24 by 24 pixels, and keep their names when the drawer of a window 320 pixels wide truncates the name of the engine.
11. The workspace item and the engine item of the status bar show the view in each window, with the focus on their target.\
    They open the side bar when it is hidden and never close it, open the folded section of their target, and move the focus into the view, also with Enter or Space.\
    The workspace item shows the name of the workspace of the window, or **No workspace**, and its tooltip names its action, **Reveal workspace in Workspaces**.\
    It gives the focus to the row of the workspace of the window, in the section of the engine of the window.\
    With no workspace, or when the list has no row of it, the focus goes to the header of that section.\
    When the last answer lacks that row while the section waits for its new answer (rule 1), the header has the focus, and the row takes the focus when the new answer brings it; a blur of the header ends that wait.\
    The engine item, **Reveal engine in Workspaces**, shows the name of the engine of the window and gives the focus to the header of its section.\
    Its tooltip and accessible name give the release of that engine, such as `Engine v0.20.0`.\
    While the active tab is a terminal of an earlier engine ([Engine versions](engine.md#engine-versions), rule 7), the item also shows the release of that earlier engine, such as `Local engine · v0.19.0`, and its tooltip gives that release, such as `Engine v0.19.0`.\
    Then the item changes its width, as the language item does when the active tab changes; this is not a notice.\
    When the remote engine of the window is older than the app, an up arrow replaces the engine icon without moving the label.\
    The tooltip and accessible name then give the engine release first, then **Server update available** and the Linux user service commands.
12. When the remote engine of the window is older than the app, the header of its section has **Server update available**, the button of [Settings > Engine](peers.md#connection-manager) (rule 7), which opens the same Linux update commands.

Status: done.\
The list of the app core is in `apps/desktop/src-tauri/src/workspace_list.rs`, the switch to a workspace, the new window, **New workspace**, and **Open folder** of an engine in `apps/desktop/src-tauri/src/desktop.rs`, and the owners of the workspaces in `apps/desktop/src-tauri/src/workbenches.rs`.\
Only a workspace or a folder of another engine moves a window there, from the Workspaces view, **Switch workspace…**, or **Open Recent**: Settings > Engine has no such action ([Connection manager](peers.md#connection-manager), rule 4).\
The web UI part is in `apps/desktop/src/pages/workbench/api/engine-workspaces.ts`, `apps/desktop/src/pages/workbench/model/workspace-list.ts`, `apps/desktop/src/pages/workbench/model/workspace-display.ts`, and `apps/desktop/src/pages/workbench/ui/workspaces/workspaces-view.tsx`.\
`apps/desktop/e2e/workbench.spec.ts` checks the keys, the switch, the menu, **New workspace** and **Open folder** of an engine, the items of the status bar, and **Server update available** in a section.

## Open folder

1. The Workspaces view, the Welcome tab, the menu and the command use the same folder picker for a remote engine.\
   Start at the current folder workspace of that engine in this window.\
   Start at the projects root for another engine, a workspace file or a window with no folder, or if the current folder is missing or outside the reach.\
   A local engine keeps the system dialog.
2. Type or paste an absolute path in **Path** and press Enter to go there.\
   On Windows, type a drive path such as `D:\` to change drives.\
   **Up** goes to the parent when the engine supplies one.\
   **Projects root** returns to the root.\
   **New workspace** asks for a name on the same engine, also when the folder is empty.
3. A click, the arrow keys, Home, End or typing in **Subfolders** selects a row and puts its path in **Path**.\
   Typing includes characters from AltGr and from Option on macOS.\
   Enter or a double-click goes into that folder.\
   **OK** opens the folder in **Path** after the engine has checked it.\
   When a selected link leads to another path or the selection would start a share without a warning, show the checked path and ask for **OK** again.\
   Before a share, show “Each paired device with Read files can see this folder and its files.”\
   **Cancel** or Escape closes the picker and returns the focus.\
   The [keyboard rule](#keyboard) applies to the keys of the dialog, including Escape during an IME composition.
4. The picker reads through a folder source bound to the selected engine.\
   Each [folder read](protocol.md#folder-picker) has a three-second limit, including the connection.\
   Ignore late answers after a path change or close.\
   Tell the user when the list is incomplete.\
   A failed request keeps the path for correction or **Retry** and gives a notice in the status bar.
5. The picker shows the path and uses the workspace key from the engine for the focus check and the open.\
   After the focus and backup checks of rule 10, the picker sends the folder identity with the open.\
   Only a [share](peers.md#shared-workspaces) sends approval with that identity.\
   For another engine, the app core MUST open the folder on that engine before the window moves.\
   The window starts with the path from that open, without the identity or another request to share it.

## Commands and input

The application layer owns the commands of the workbench.
An input adapter MUST translate a deliberate shortcut, a menu selection or a button activation to a command.
The workbench model MUST check that the command is available for the current target when it runs.
A delayed palette selection MUST expire if the workspace or the target tab changes.
A modal dialog MUST keep the commands of the window from changing the workbench behind it.

One table in `apps/desktop/src/pages/workbench/model/shortcuts.ts` has the name and the keys of each command of the workbench and of the editor, with the keys that the system and text fields keep.\
Two commands MUST NOT have the same key on a platform, and a test checks each platform.\
A command MAY have more than one key, and each key runs it.\
Its first key MUST be a key of each platform, because the menus, the palette and the tooltips show only the first key.\
A key with `cmd` is a key of macOS only.\
The default keys are the keys of VS Code on each system, from its keymaps for Windows, Linux and macOS.\
A command that VS Code does not have keeps its own key, unless a key of VS Code takes that key.\
A key that the user set in Hotkeys stays the key of the user, also when a later version of the table gives the same key to another command: that command then does not have the key, and a chord that starts with the key of the user has no key either.\
A command whose keys differ by system has the keys of macOS and the keys of the other systems (`platformKeys`) in the place of its keys, and each place shows the first key of its system.\
The keys that the system keeps are keys of their system only: Command+H hides the app on macOS, so Ctrl+H is **Replace** on Windows and Linux, and **Replace** is Option+Command+F on macOS, as in VS Code.\
A command of the editor (`editor`) runs by its key only in a code editor, and from another place the key goes on to its target; its menu item and the palette run it for the editor of the active tab.\
Alt with no Ctrl and no Command and with a letter, a digit or the comma, such as `alt+z` of **Toggle word wrap**, is a key of a command of the editor only.\
In a code editor, also in its search panel, the command takes the key and prevents its default, so the menu bar of Windows and Linux does not take the Alt.\
From another place, the key goes on to its target: the menu bar, a program in a terminal, or the text of Option on macOS.\
On macOS, the menu of the system has the key of a command of the editor only while a code editor has the focus, because the menu takes its keys before the webview.\
`apps/desktop/e2e/editor-commands.spec.ts` checks Replace, Toggle word wrap and Go forward, and the keys of Alt alone in the editor, the Explorer, the menu bar and a terminal.

The mouse in a code editor follows VS Code with its default modifier of the cursors, Alt.\
Alt+click, or Option+click on macOS, adds a cursor, and a drag with it adds a selection.\
Shift+Alt with a drag selects a column, one selection on each line, in the place of the selection.\
Ctrl+click and Command+click put one cursor, as a click does.\
`editorExtensions` in `apps/desktop/src/pages/workbench/ui/editor/editor-kit.ts` sets these modifiers, Keyboard shortcuts lists them with the other pointer gestures, and `apps/desktop/e2e/editor-text.spec.ts` checks them.

The key of [Clear terminal](terminals.md#clear-terminal) runs only with focus in a terminal.
The default is Cmd+K on macOS and Ctrl+Shift+K on Windows.
Linux has no default key.
The macOS Edit menu has the accelerator only while a terminal has focus.
The editor keeps its key for Delete line.

A chord is a key of two presses, such as `mod+k mod+o` (Ctrl+K Ctrl+O), as in VS Code.\
In the table, a space separates the two presses, and the first press has Ctrl or Command.\
The second press can be a key with no modifier, such as `p` or `Enter`.\
One step of the window keys (`chordStep` in `apps/desktop/src/pages/workbench/model/chords.ts`) runs each chord of the table, and no command has code of its own for its chord.

1. A press that is the first press of a chord MUST wait for the second press, unless it is a key of a command that runs from the target of the key.\
   The window takes the press.\
   Thus a key of the terminal only, such as Command+K of **Clear terminal** on macOS, runs in a terminal and starts a chord in another place.
2. While a chord waits, the status bar MUST show the first press and ask for the second press, in the place of the status notice and with no layout shift ([Status bar notices](#status-bar-notices)).
3. The next press ends the wait, and the window takes it.\
   The second press of a chord runs the command of the chord.\
   Escape, or a press of no chord, runs nothing.\
   A modifier alone and a repeat of the first press do not end the wait.\
   A key of an IME composition ends the wait and stays with the IME.
4. A press of the pointer and a blur of the window end the wait with no command.
5. The menus, the palette, the tooltips, the Keyboard shortcuts reference and Hotkeys show the two presses with a space between them, such as `Ctrl+K Ctrl+O` and `⌘K ⌘O`, and a screen reader reads them as "Control + K, then Control + O".\
   The menu of the system on macOS shows no chord, because each of its accelerators has one press.\
   While a chord waits on macOS, a command of that menu, whose key the menu takes before the webview, is the second press with the key of the command when that key ends a chord: Command+K and then Command+W runs **Close all tabs**, not **Close tab**.\
   Another command of the menu ends the wait and runs, also after a click, because the menu does not tell a click from a key.
6. Hotkeys records one press only.\
   The user can set one press in the place of a chord, and cannot record a chord.\
   A recorded key that is the first press of a chord of the table is reserved for that chord.

`apps/desktop/tests/chords.test.ts` checks the steps of a chord, and `apps/desktop/e2e/chords.spec.ts` checks the wait in the status bar, the end of the wait, a chord, its text in the reference, and keys of VS Code in the app.

In a terminal, a key that the terminal gives to a program still goes to the program ([Terminal](../conventions/design.md#terminal)).\
This differs from the defaults of VS Code, whose terminal gives keys such as Ctrl+1 to Ctrl+8 of the editor groups to the workbench (`terminal.integrated.commandsToSkipShell`) and starts a chord with Ctrl+K (`terminal.integrated.allowChords`).\
Here a terminal on Windows and Linux gives Ctrl with a digit and Ctrl+K to its program, as the standard terminals of the systems do, and Ctrl+Shift with a digit focuses an editor group from a terminal.\
On Windows, the webview of a workbench window has no browser keys of WebView2 (`AreBrowserAcceleratorKeysEnabled` is off): F5 and Ctrl+R do not reload the page, and Ctrl+F, Ctrl+P, F12, Alt+Left and Alt+Right run no function of the browser, so the page gets each of these keys for its commands.\
The keys of the text, such as Ctrl+C, Ctrl+V, Ctrl+A and Ctrl+Z, and the keys of an IME stay, and the page has its own zoom keys ([Zoom](#zoom)).\
A page of a [browser tab](#browser-panel) keeps the browser keys, and a debug build opens DevTools with each window when `VVORKFLOW_DEVTOOLS` is set.\
`apps/desktop/e2e-app/system-input.test.ts` presses F5 and Ctrl+R with the real keys of Windows and checks that the page stays.\
The menus, the palette, the tooltips, the editor, and Hotkeys read their keys from this table, and a key of the window runs the command of the table that has the key.\
A command has one name: the menus, the palette, the buttons, and Hotkeys read it from this table, and no other list keeps a copy.\
Only a command of a terminal profile or of a terminal session has a name of its own, from its profile or its title.

A control MUST keep the input it owns.
A key that an input method or another control handled MUST NOT trigger an application command.
The [keyboard rule](#keyboard) gives the key of a keydown.
Holding a key MAY repeat navigation or text input.
It MUST NOT repeat a command that closes a tab or accepts a dialog.
Only a command that the table marks (`repeats`), such as **Zoom in** and **Zoom out**, runs again at each repeat of its key.
An editor, a terminal and the Explorer each have commands local to their focus and selection.

The end of a session, a file change and a workspace switch are separate events.
They MUST NOT imply consent to discard edits or stop a running terminal.
The API adapter sends requests to the engine.
The engine MUST check the worktree boundary and the expected file revision independently of the UI.

### Keyboard

One rule gives the key of each keydown for the shortcuts of the workbench, the Hotkeys recorder and the keys of the terminal.\
`shortcutKey` in `apps/desktop/src/pages/workbench/model/shortcuts.ts` has the rule.\
CodeMirror reads its key bindings in the same order: the character first, and the position only when the character does not match.

The W3C UI Events specification gives the attributes of the rule.\
`key` is the character of the key in the current layout, and the specification uses it for shortcuts.\
With Control held, `key` is the character without Control, with Shift and AltGr.\
`code` is the physical position of the key, with the name of the key at that position on a US layout.\
`getModifierState('AltGraph')` tells AltGr, and `isComposing` is true for the keys of an IME composition.\
`keyCode` is a legacy attribute: on Windows, Chromium gives in it the virtual-key code of the current layout.\
Only the win32 input records of a terminal use it ([Keys on Windows](terminals.md#keys-on-windows)).

A shortcut follows the character that the current layout prints, as the native menus of macOS, Windows and GTK and CodeMirror do.\
The position is only the fallback.

1. A key of an IME composition (`isComposing`, or the key code 229) MUST NOT run a command or reach a program as a key.\
   The IME owns its keys until the composition ends, as in the editors of each system.
2. AltGr makes text, never a shortcut: a key with `getModifierState('AltGraph')`.\
   Windows can give AltGr as Ctrl+Alt, also without the AltGraph state.\
   Thus on Windows with Ctrl+Alt, only an ASCII character in `key` gives a key, and the position gives no key.\
   Each key binding of the editor and of its search panel also checks the AltGraph state, because CodeMirror reads a Ctrl+Alt letter by its key code on macOS and Linux.
3. A key of the number row (`Digit0` to `Digit9`) is its digit, also on a layout that needs Shift for the digits, such as French AZERTY.
4. A key with one ASCII character in `key` is that character, with a letter in lower case.\
   Thus a shortcut follows the letter that the layout prints, such as Z on German QWERTZ, and A, Z, W and the comma on French AZERTY.\
   The character `+` is the key `Plus`, because `+` joins the parts of a key, and the menus show it as `+`.
5. Another writing key (a letter, digit or punctuation position, such as `KeyA`, `Comma` or `Backquote`) is the US character of its position.\
   This applies to a character of a layout that is not Latin, such as Hangul or Cyrillic, and to a dead key.\
   Thus a layout that is not Latin keeps the shortcuts in their places.
6. Each other key is its name, such as `F1`, `Enter` or `Insert`.

A shortcut is Ctrl or Command with a letter, a digit, the comma, or a key with a name that the table uses, such as `Tab`.\
For a command of the editor, a shortcut can also be Alt with no Ctrl and no Command and with a letter, a digit or the comma (see "Commands and input").\
Alt with no Ctrl and no Command and with a key with a name that the table uses, such as `alt+ArrowLeft` of **Go back** on Windows, is a shortcut of each command.\
The second press of a chord needs no modifier, such as `p` or `Enter`.\
When `key` is `Unidentified`, the rule also accepts `code` for the named keys `Tab`, `PageUp` and `PageDown`.\
Another name, such as `Shift`, `Dead` or `Process`, makes no shortcut.\
Another ASCII character, such as `]`, makes a shortcut only when `key` has the character and Alt is not down, because Alt with a character makes text: AltGr on Windows, and Option on macOS.\
On Linux, Ctrl and Alt with such a character, such as `ctrl+alt+-` of **Go back**, is a shortcut too, because AltGr has its own modifier there.\
Thus the position of a dead key makes no shortcut.\
The character is the value of `key` as the webview of the system gives it, and the rule has no case for a webview.\
In the app on macOS, WKWebView gives Command+Shift+] as `key` `]` with `shiftKey` and `metaKey` (`code` `BracketRight`), and Command+Shift+[ as `[`, so their shortcuts are `cmd+shift+]` and `cmd+shift+[`.\
It gives Control+Tab as `key` `Tab` with `ctrlKey`.\
Chromium gives `}` and `{` for the same keys with Shift.\
On Linux, GTK gives Ctrl+Shift+Tab as `ISO_Left_Tab`.\
With a text area in focus, WebKitGTK 2.54.3 gives the page `key` `Unidentified`, `code` `Tab`, `ctrlKey` and `shiftKey`.\
For Ctrl+Tab, Ctrl+PageUp and Ctrl+PageDown, both `key` and `code` are `Tab`, `PageUp` and `PageDown`, respectively.

`apps/desktop/tests/keyboard-layouts.test.ts` checks the rule with one layout for each class: Korean (not Latin, with an IME), English (US), English (US, international) with dead keys, German (AltGr text), French AZERTY (moved Latin letters) and Russian (not Latin, with no Latin letters).

Known limit: a key of VS Code that a layout does not print has no default key on that layout, and the user can set a key in Hotkeys.\
Korean and English (US) print each key of the table.

| Command and key                                             | Layouts with no default key                                                  |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------- |
| New terminal, `ctrl+shift+~`: Shift with the key of `` ` `` | English (US, international), English (UK), German, French AZERTY and Russian |
| Split editor right, `mod+\`                                 | German and French AZERTY, where `\` needs AltGr                              |
| Go back and Go forward on Linux and macOS, with `-` and `_` | French AZERTY, where `-` and `_` are on the keys of 6 and 8                  |

A key goes to the window, that is, to its shortcuts, to `F6` and to the keys of the menu bar, only when no control and no IME has it, no modal dialog is open, and the focus is not in a key recorder, a menu or an inert part.\
An open menu keeps its keys, and on Windows and Linux, `F10` and `Alt` close it (see "Menus").\
A terminal keeps each key that `terminalKeyTarget` does not give to the workbench.\
`keyOwner` in `apps/desktop/src/pages/workbench/model/command-input.ts` has this rule.

### Tabs

1. **Next tab** and **Previous tab** move to the next and the previous tab of the active group, in the order of its tab strip.\
   After the last tab, the next tab is the first tab, and before the first tab, the previous tab is the last tab, as in Windows Terminal.\
   The order is the order of the strip, not the order of the last use.
2. Their keys are the keys of the tabs of the terminals of each system:

   | Command      | Windows and Linux               | macOS                                                |
   | ------------ | ------------------------------- | ---------------------------------------------------- |
   | Next tab     | `Ctrl+Tab`, `Ctrl+PageDown`     | `Control+Tab`, `Control+PageDown`, `Cmd+Shift+]`     |
   | Previous tab | `Ctrl+Shift+Tab`, `Ctrl+PageUp` | `Control+Shift+Tab`, `Control+PageUp`, `Cmd+Shift+[` |

   On macOS, the key of Command+Shift+] and Command+Shift+[ is the character that WKWebView gives with Command and Shift, `]` and `[` on a US layout, by the [keyboard rule](#keyboard).\
   The user can change the keys in Hotkeys ([Settings](#settings), item 8).

3. The keys MUST work from each tab, also from a terminal tab: the terminal gives them to the workbench ([Terminal](../conventions/design.md#terminal)).\
   The page of a browser tab is a separate webview, which keeps its keys.
4. The content of the new tab MUST get the keyboard focus in the event of the key, as at a press on a tab: the input of a terminal or of an editor, or else the first control of the content.\
   Thus the keys after the key go to the new tab.\
   From the command palette, the content gets the focus when the palette closes.
5. **Move tab left** and **Move tab right** move the active tab one place in the tab strip of its group, with `Ctrl+Shift+PageUp` and `Ctrl+Shift+PageDown` on each system, as in VS Code and the browsers.\
   They stop at the ends of the strip and do not wrap.\
   The tab stays active, and its content keeps the keyboard focus.\
   A terminal gives these keys to the workbench too.
6. A drag of a tab with the mouse MUST move the tab in its strip and to another group, on each system.\
   The tab drags use the pointer events of dockview (`dndStrategy: 'pointer'`), not HTML5 drag and drop.\
   A press on a tab gives the focus to its content in the event of the press, and a webview starts no HTML5 drag after a focus that moves in that event, in Chromium and in WebKit.\
   A drag of pointer events needs no drop handler of the system, so the drop handler of Tauri stays for the files that the user drags from the system into the window ([Drops from the system](#drops-from-the-system)).
   The empty part of a group header, after the last tab, starts no drag of its group, as in VS Code: a group moves by its tabs, and each press there ends with its click, so a double-click there opens an untitled tab ([Untitled files](#untitled-files)).\
   A press there gives the keyboard focus to the content of the active tab of the group, as a press on a tab does, and not to the element of the group, so a composition of the IME in a terminal that has the focus stays there.\
   Dockview ends a press on a tab, and the drag that it can start, only at a release of the same pointer.\
   So a press whose release the page does not get MUST end at a move with no button down, at a blur of the window or at Escape (`endLostPresses`), and Escape also ends a drag of a tab.
7. The order after a move or a drag goes to the state of the workspace, as each other change of the tabs ([Workspaces](workspaces.md#workspaces)).
8. A single click on a file in the Explorer, on a match in Search, or on a changed path in Source Control opens a preview tab in the active group.\
   A changed path opens its comparison, which is read-only ([Source Control](tools.md#source-control)).\
   The keyboard does the same with Enter in Search, Source Control and Quick Open, and with Cmd+Down on macOS or Enter on Windows and Linux in the Explorer.\
   A preview tab has an italic title, its name ends with `, preview` for assistive technology, and its tooltip says **Preview**.\
   A group has at most one preview tab.
9. The next file that opens in preview takes the place of the preview tab of its group, at the same place in the tab strip.\
   The new tab opens before the old tab closes, so that a split group with only the preview tab stays.\
   A file that is open already shows in its tab, and an open in preview never makes a normal tab a preview tab.\
   A switch to another tab keeps the preview tab.
10. A preview tab becomes a normal tab, which the next preview does not replace, when:
    - the user edits its file in the IDE: the first unsaved edit makes it a normal tab, and a change of the file on the disk does not,
    - the user double-clicks the tab, the row of the file in the Explorer, a match of the Search, or a changed path in Source Control,
    - the user drags the tab or moves it, with the keys or with the menu of the tab,
    - the user selects **Keep open** in the menu of the tab, or **Keep tab open** (`mod+K Enter`) in the command palette,
    - an open that is not a preview, such as a file link of a terminal, opens the same file.
11. The state of the workspace keeps the preview tab of each group for a file with no draft, including the Markdown view of that file, and for a comparison ([Workspaces](workspaces.md#workspaces)).\
    A state with more than one preview tab in a group keeps the first one as a preview tab, and the other ones as normal tabs.
12. With the setting **Preview tabs** off ([Settings](#settings)), each open gives a normal tab, and each preview tab becomes a normal tab.
13. **Pin tab** in the menu of a tab and **Toggle pin tab** in the command palette pin a tab, and **Unpin tab** and the pin on the tab unpin it.\
    The pinned tabs of a group are the start of its tab strip: a pin moves the tab to the end of the pinned tabs, and an unpin to the start of the other tabs.\
    A pinned tab is no preview tab.\
    A new tab, a moved tab and a dropped tab stay on their side of the pinned tabs, and a drop in another group keeps the pin.\
    The middle button leaves a pinned tab open, and **Close** and the close key close it.\
    The name of a pinned tab ends with `, pinned` for assistive technology, and its tooltip says **Pinned**.\
    The state of the workspace keeps the pin of each tab, and a state of another writer gets its pinned tabs first; Welcome, Settings and Pager keep their pins only while the window shows them.
14. **Close others**, **Close to the right**, **Close saved** and **Close all** in the menu of a tab, and **Close other tabs**, **Close tabs to the right**, **Close saved tabs** and **Close all tabs** in the command palette, close tabs of the group of the tab, with one question for their edits and terminals.\
    None of them closes a pinned tab.\
    **Close saved** closes only the tabs with no unsaved edits, and no terminal tab.\
    The menu shows a batch close only when it closes another tab than the tab of the menu.\
    **Close all tabs** has the chord of VS Code, `mod+K mod+W`; the other commands have no default key, because Ctrl+Shift+K and Command+Shift+K delete a line in the editor, and the user can give them keys in Hotkeys.
15. **Reopen closed tab** (`mod+Shift+T`, in the File menu) opens again the last tab that the user closed in the workspace of the window, in its group and at its place on its side of the pinned tabs, or in the active group when its group is gone.\
    The window keeps the last 20 closed tabs of a file, a diff, a preview, a review and a browser page; a terminal tab, an [untitled tab](#untitled-files), Welcome, Settings and Pager do not come back.\
    A closed tab keeps its place in the file, its scroll, its language, its viewer and its pin; it does not keep unsaved text, which the user saved or dropped at the close, and a preview tab comes back as a normal tab.\
    A browser tab comes back with its address in a new page.\
    A tab of a worktree that the window no longer shows does not come back, and a tab that is open shows.\
    A tab of a [file outside the worktrees](files.md#files-outside-the-worktrees) does not come back either.\
    A rename in the Explorer gives the closed tabs of the file their new path, and a switch to another workspace starts a new list.\
    Only a close by the user adds a tab: a replace of a preview tab, a rename, a removed project and a workspace switch do not.
16. The menu of a tab of a file, a diff, a preview or a review has **Copy path**, **Copy relative path**, **Reveal in Explorer** and the action of the file manager of the system (**Reveal in Finder**, **Show in File Explorer** or **Show in File Manager**), and the command palette has them for the active tab.\
    **Copy path** (`mod+K P`) copies the path of the file as the tooltip shows it, and **Copy relative path** its path in its worktree.\
    **Reveal in Explorer** shows the Explorer, opens each folder above the file, and gives its row the focus.\
    The file manager shows only a file of a local engine, and its command **Reveal in file manager** has the chord `mod+K R`.\
    A user instruction and a [file outside the worktrees](files.md#files-outside-the-worktrees), which have no worktree, have only **Copy path**, because the engine resolves an entry only in an open worktree.\
    A copy that the clipboard refuses shows its error in the status bar.
17. **Split editor right** (`mod+\`), **Split editor down**, **Split editor left** and **Split editor up**, in the View menu, the command palette and Hotkeys, and **Split right** in the menu of a tab, open the file, the diff, the preview or the review of the tab in a new pane, in a new group on that side of its group, also for the only tab of a group.\
    The new pane starts at the cursor, the scroll and the word wrap of the tab, is not pinned and no preview tab, and gets the keyboard focus.\
    A terminal, a browser page, Welcome, Settings and Pager have one tab each: Split moves the tab to the new group when its group has other tabs, and does nothing for the only tab of a group.\
    A terminal on Windows and Linux gives `Ctrl+\` to its program, which reads it as SIGQUIT.
18. The panes of a file and its diff show one text: each edit of a pane and **Use disk version** go to the other panes.\
    The panes share one undo history, as in VS Code: an undo or a redo in a pane undoes or redoes the last edit of the file, whichever pane made it, and the cursor of the pane goes to that edit.\
    One pane of the file keeps the history, as in the split view of CodeMirror, and the next pane takes it when that pane closes.\
    A pane with a [draft](workspaces.md#workspace-backups) can finish its first read after a pane without edits.\
    The panes MUST take the draft and its undo history together, in either order.\
    A second pane of the same backup MUST NOT repeat an edit that the user has undone.\
    Each pane keeps its own cursor, scroll and search.\
    A new pane of a file with unsaved edits shows them, and no pane takes a new text of the disk while another pane composes text with an input method.\
    The question before a close counts the panes of a file as one: a pane closes with no question while another pane of its file stays open, and the close of the last panes asks once and saves once.\
    An open of a file shows its pane in the active group, or else its first pane.\
    The state of the workspace keeps a pane of a file in each group, with at most one in a group, and a rename in the Explorer gives each pane the new path in its group.
19. **Focus editor group 1** to **Focus editor group 9** (`Ctrl+1` to `Ctrl+9`, and also `Ctrl+Shift+1` to `Ctrl+Shift+9`, on Windows and Linux; `Cmd+1` to `Cmd+9` on macOS) show the active tab of a group, in the order of the groups from the top, and from the left in a row.\
    The content of the tab gets the keyboard focus in the event of the key, as after Next tab, and a group that is not there changes nothing.\
    **Focus next editor group** and **Focus previous editor group**, in the View menu, go to the first group after the last one, and to the last group before the first one.\
    A double-click on a regular tab or **Toggle maximized editor group** maximizes or restores the group.\
    A switch to another group also restores the split.\
    If the window changed size while a group was maximized, the groups MUST keep their proportions in each split, within their minimum sizes.\
    A double-click on the divider between two groups gives the two parts at its sides equal sizes, and the other parts of that split keep their sizes; a part that is a split of more groups changes size as one part.\
    **Reset editor group sizes**, in the command palette, restores a maximized group, and then gives equal sizes to the parts of each split.\
    A terminal on Windows and Linux gives Ctrl+1 to Ctrl+9 to its program and Ctrl+Shift with a digit to the workbench ([Terminal](../conventions/design.md#terminal)), so the second keys focus a group from a terminal; a page of a browser tab keeps its keys.
20. **Toggle Markdown preview** (`mod+Shift+V`) MUST switch a saved Markdown file between its editor and its rendered view in the same panel.\
    The default key is `Cmd+Shift+V` on macOS and `Ctrl+Shift+V` on Windows and Linux.\
    In the editor and the preview, the command MUST take the key once and prevent a paste.\
    Other text fields keep the key. On macOS, a focused [terminal](../conventions/design.md#terminal) keeps `Cmd+Shift+V` to paste its selection.\
    The tab keeps its group, position, pin and preview tab state. The new view gets the keyboard focus.\
    The editor stays open with its selection, scroll position and undo history. The switch does not read the file again.\
    The workspace keeps the current view of the tab and restores it with the workspace.\
    When the editor has unsaved changes, the command opens a separate live preview. The next toggle there returns to the source tab and closes the separate preview.\
    **Open Markdown preview to the side** keeps the editor visible in its group and shows the preview in another group.
21. A click with Alt, or Option on macOS, on a file in the Explorer, on a match in Search or on a changed path in Source Control opens a normal tab to the side, as in VS Code, and so does **Open to the side** in the menu of the row.\
    For several selected files in the Explorer, the first file opens to the side and the other files open in its group, which stays active; a file that is open in another group gets a new pane there ([Tabs](#tabs), rule 18).\
    The side is the next group on the right of the active group, which shares a part of its height, or else a new group on its right.\
    A file that is open in that group shows in its tab, and becomes a normal tab.\
    A maximized group goes back to its size first.\
    The second click of a double-click with Alt opens nothing more, because each open to the side from the last group on the right adds a group.

`adjacentTab`, `movedIndex`, `placedIndex` and `closingTabs` in `apps/desktop/src/pages/workbench/model/tab-order.ts` have the order, the pins and the batch closes, and `ClosedTabHistory` in `apps/desktop/src/pages/workbench/model/closed-tabs.ts` keeps the closed tabs.\
`EditorDocumentHub` in `apps/desktop/src/pages/workbench/model/editor-documents.ts` gives the edits of a pane to the other panes of its file, `shareDocument` in `apps/desktop/src/pages/workbench/ui/editor/shared-document.ts` joins an editor to it, and `splitTab`, `focusGroupAt` and `stepGroup` in `apps/desktop/src/pages/workbench/ui/editor-area/tabs.ts` apply the split and the group focus to dockview.\
`replaceTarget` and `normalizeGroupPreviews` in `apps/desktop/src/pages/workbench/model/preview-tab.ts` have the rules of the preview tabs, and `openFile`, `openReview` and `keepTab` in `apps/desktop/src/pages/workbench/ui/editor-area/tabs.ts` apply them to dockview.\
`clickOpen` in `apps/desktop/src/pages/workbench/model/row-open.ts` has the opens of a row, and `rightNeighbor` in `apps/desktop/src/pages/workbench/model/side-group.ts` the group of an open to the side.\
`toggleGroupSize` and `resetGroupSizes` in `apps/desktop/src/pages/workbench/ui/editor-area/editor-group-sizes.ts` maximize, restore and reset the sizes of the groups.\
`apps/desktop/e2e/preview-tabs.spec.ts` checks the preview tabs, and `apps/desktop/e2e/tab-pins.spec.ts` the pins, the batch closes, Reopen closed tab and the paths of a tab.\
`apps/desktop/e2e/editor-groups.spec.ts` checks the split, the text of the panes, their close, the group keys, the maximize and the double-click on a divider.\
`apps/desktop/e2e/tab-switch.spec.ts` and `apps/desktop/e2e/tab-move.spec.ts` check the keys from a terminal tab and from an editor tab, the drags, and the state of the workspace.\
`apps/desktop/e2e-app/system-input.test.ts` checks a real drag of the mouse and real keys of the keyboard in the app on Windows, only on a runner of CI.

### Untitled files

1. **New text file**, in the File menu and the command palette, opens an untitled tab in the active group.\
   A double-click on the empty part of the header of a group opens one in that group, as in VS Code: each point of the header that is not a tab, an action of a tab or of the header, or the scroll bar of the tabs.\
   A double-click on a tab opens none: it keeps a preview tab open ([Tabs](#tabs), rule 10).\
   **New text file** has the key of VS Code, `mod+N`, and **New project** has no default key; the user can give each of them another key in Hotkeys, and Keyboard shortcuts lists the double-click with the other pointer gestures.\
   In a terminal on Windows and Linux, `Ctrl+N` goes to the program, which reads it as the next line of its history, as in VS Code ([Terminal](../conventions/design.md#terminal)); on macOS, `Cmd+N` goes to the workbench, as each other Command key.
2. The name of the tab is `Untitled-1`, or the lowest `Untitled-N` that no untitled tab of the window has, as in VS Code.\
   Its editor gets the keyboard focus, and shows plain text until the save.
3. Each text but the empty text is an unsaved edit.\
   The state of the workspace keeps the tab, with its text as a draft, in the state of the local engine and in the backup of a remote workspace ([Workspace backups](workspaces.md#workspace-backups)).\
   So a close of the window, a switch of the workspace and a restart bring the tab and its text back, and the counts of the drafts include it.
4. A close of an untitled tab with text asks the question before a close, with **Save**, **Do not save** and **Cancel**; an empty untitled tab closes with no question.\
   **Reopen closed tab** does not open an untitled tab again ([Tabs](#tabs), rule 15).
5. `mod+S` and **Save** on an untitled tab ask where to save the text:
   - A window of the local engine shows the save dialog of the system at `Untitled-N.txt` in the suggested folder.\
     The dialog asks before it replaces a file that is there.
   - A window of a remote engine cannot browse the folders of that engine with a dialog of the system.\
     It shows the name dialog of the app, with the path of the new file in the worktree of the suggested folder, and refuses the path of a file that is there.

   The suggested folder is the folder of the Explorer row that the user selected last: the folder of the row, the folder of a file, or the root of a worktree.\
   With no selected row, it is the root of the worktree where a new terminal starts.\
   A window of a remote engine with no open folder cannot save an untitled tab, and tells it in the status bar.

6. The save writes the file by the rules of the engine:
   - A path in an open worktree is a new file of `file.write` with no `expected` version, or, after the question of the save dialog, the file that is there, with the version of a new read.
   - A path outside the worktrees, only in a window of the local engine, takes `entry.locate`, `entry.openLoose` and `file.writeLoose` for a file that is there, and `file.createLoose` for a new file ([Files outside the worktrees](files.md#files-outside-the-worktrees), rule 9).
7. After the save, a file tab of the saved file takes the place of the untitled tab, with its cursor and its scroll, and a tab of that file that is open shows instead.\
   After **Save** in the question before a close, the tab closes.\
   A save that does not go through keeps the tab and its text, and shows its error in the status bar, or in the name dialog.

`untitledName`, `folderOfRow` and `saveUntitled` in `apps/desktop/src/pages/workbench/model/untitled.ts` have the names, the suggested folder and the writes, and `useUntitledSaves` in `apps/desktop/src/pages/workbench/ui/editor-area/use-untitled-saves.tsx` asks for the path.\
`openUntitled` and `replaceUntitled` in `apps/desktop/src/pages/workbench/ui/editor-area/tabs.ts` apply the tabs to dockview, and `chooseSavePath` in `apps/desktop/src/pages/workbench/api/save-dialog.ts` shows the save dialog of the system.\
`apps/desktop/tests/untitled.test.ts` checks the names and the writes, and `apps/desktop/e2e/untitled.spec.ts` checks the double-click, the close question and the name dialog.

## Zoom

1. **Zoom in**, **Zoom out** and **Reset zoom** have the keys of the [zoom of a terminal](terminals.md#zoom): `mod+=` and `mod++`, `mod+-`, and `mod+0`, also on the number pad.\
   The View menu, the palette and Hotkeys have them.
2. A zoom command zooms the terminal that has the focus when it runs.\
   With the focus in another place, it zooms the windows, as VS Code does.\
   The menu bar of Windows and Linux and the palette take the focus, so they zoom the windows; the menu of macOS keeps the focus, so it zooms a terminal that has the focus.
3. The zoom of the windows has the levels -4 to 5, and each level is 1.2 times the level below it: from 48% to 249%.\
   The app settings keep the level (`windowZoom`) for each window of the app, and the app core drops a level outside the range when it reads the file.\
   No request of the engine changes.
4. The app core sets the zoom of the webview of each workbench window when it keeps a new level, and the zoom of a new window when it builds the window, before its page loads, so that the page does not show at another zoom first.\
   The pages of the browser tabs keep their own zoom.
5. The webview has no zoom of its own: `zoomHotkeysEnabled` is false in `tauri.conf.json`.\
   On Windows, this turns off the zoom keys, Ctrl with the wheel and the pinch of WebView2 (`IsZoomControlEnabled` and `IsPinchZoomEnabled`); on macOS and Linux, Tauri then adds no zoom script, and WKWebView allows no magnification by default.\
   The window list in `tauri.macos.conf.json` replaces the base list, so it MUST also set `zoomHotkeysEnabled` to false.\
   The page adds no wheel listener that can cancel the wheel on the whole page, because Chromium then waits for the page before each scroll.\
   The scroll area of the image viewer has one, which takes Ctrl with the wheel and the pinch to zoom the image ([Design](../conventions/design.md#markdown-preview-and-media-viewer), rule 7).\
   On Linux, WebKitGTK can scale the visual viewport on a touchpad pinch without sending a wheel event to the page.
   The GTK widget of each workbench stops only `TouchpadPinch` events before WebKitGTK handles them.
   Scrolling and the separate webviews of browser tabs keep their normal behavior.
6. A browser tab gives the app core the area of its page in CSS pixels of the web UI, and the app core multiplies it by the zoom factor of the settings.\
   A new zoom places the visible pages again.
7. While the level is not 0, the end of the status bar shows the zoom, such as `120%`, and a press on it resets the zoom.\
   The status bar keeps its height, so the layout does not move.
8. `apps/desktop/tests/zoom.test.ts` checks the levels, `apps/desktop/e2e/zoom.spec.ts` checks the zoom of the windows by a key, the menu bar, the palette and the status bar, `apps/desktop/src-tauri/src/settings.rs` checks the range of the level, and `apps/desktop/e2e-app/app.test.ts` checks on Windows and Linux that a key zooms the window and that the next start keeps the zoom.

## Drops from the system

1. The user can drag files and folders from the file manager of the system into a window.\
   The drop handler of Tauri stays on (`dragDropEnabled`), and `watchFileDrop` in `apps/desktop/src/shared/api/window.ts` gives each drag with its position in CSS pixels.\
   Tauri calls each position physical, but Wry gives physical client pixels only on Windows.\
   On macOS and Linux, Wry gives AppKit points and GTK widget coordinates, respectively.\
   The adapter MUST divide Windows coordinates by the device pixel ratio.\
   For the other systems, it MUST first remove the display scale from that ratio to keep only the page zoom.
2. In a local window, the zone under the pointer (`data-drop-zone`) sets the action of the drop.

   | Zone                              | Action                                                                                                                                                                                                                                                                        |
   | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Terminal                          | Pastes the paths in the quotes of the shell of the session, in the order of the other pastes ([Dropped paths](terminals.md#dropped-paths)).                                                                                                                                   |
   | Row of a worktree, folder or file | Asks one question, and then copies the files and folders into the folder of the row, or into the folder of the file.                                                                                                                                                          |
   | The rest of the Explorer          | Adds each dropped folder to the workspace, or opens the first one when the window shows no workspace. A file does nothing.                                                                                                                                                    |
   | Editor area                       | Opens each file of an open worktree in the group under the pointer. A file in no open worktree shows a notice with **Add folder**, which adds its folder to the workspace. A folder opens in the window, as **Open folder…** does, and the workspace backup keeps the drafts. |

3. While the drag moves, a border on a zone or a ring on a row shows where the drop goes.\
   The words of the highlight depend only on the zone and the workspace, even when the system gives no paths until the drop.\
   The highlight is over the layout and never moves it ([Shell](../conventions/design.md#shell)).
4. In a remote window, only a row of a worktree, folder or file can accept an [upload](#remote-explorer-transfers).\
   A drop in the rest of the Explorer, in the editor or on a terminal shows `To upload, drop files on a worktree, folder or file row in the Explorer.`
5. Only after a native drop does the app core read the paths of that window ([Files](files.md#drops-from-the-system)).\
   The app core copies with `import_dropped_entries` only into a folder that the local engine resolves in an open worktree (`resolveEntry`), and `inspect_dropped_paths` gives the real path and the kind of each dropped path.\
   It checks the whole tree of each dropped path first, and copies nothing when a name exists in the folder, also in another letter case on Windows and macOS, when a folder would go into itself, or when the tree has a link, a special file such as a FIFO, or an entry named `.git` in any letter case.\
   A drop copies at most 100,000 entries, at most 64 folders deep.\
   Each folder and file of the copy comes through a handle of the target folder (`cap_std::fs::Dir`), so no path of it is read again between the check and the copy, and nothing replaces an entry.

`planDrop` in `apps/desktop/src/pages/workbench/model/os-drop.ts` and `pastePaths` in `apps/desktop/src/pages/workbench/model/paste-paths.ts` have the rules, with no access to the system, and `FileDrop` in `apps/desktop/src/pages/workbench/ui/file-drop/file-drop.tsx` applies them.\
`apps/desktop/e2e/os-drop.spec.ts` checks the zones with the drags of the stories, and the tests of `apps/desktop/src-tauri/src/dropped.rs` check the copy.\
`apps/desktop/e2e-app/system-input.test.ts` drags a file from another program onto a row of the Explorer in the app on Windows, only on a runner of CI (`file-drag.ps1`), so a real drop checks the position in CSS pixels.\
Known limit: CI does not check a real drag of the system on macOS and Linux.

## Remote Explorer transfers

Only the app core can use the [transfer connection](peers.md#transfer-connections) of a remote window.\
The generic request of the web UI MUST refuse transfer methods.\
A transfer MUST NOT send a local system path from the page to the file system.\
The engine reads transfer sources separately from the [copies that other apps open](files.md#copies-of-remote-files).

1. In a remote desktop window, **Download…** on an Explorer row takes the selected files and folders in tree order.\
   A selected folder includes all its descendants once.\
   One regular file opens the system **Save** dialog.\
   The app uses the row type to choose the dialog and checks the type again with the engine when the job starts.\
   For folders or multiple entries the system asks for the destination folder.
2. **Upload files…**, **Upload folder…** and a system drop use the folder of the row.\
   A worktree row uses the root of that worktree.\
   A file row uses its parent.\
   A ring and the name of the destination show where a drop will go.\
   The app MUST disable an action without its grant and show the reason in the menu.\
   Only a current greeting can enable the actions.\
   An earlier protocol needs an update ([Explorer transfers](protocol.md#explorer-transfers)).
3. For a name in use or an invalid name at the top level, the name dialog offers a suggested name, **Skip** and **Cancel**.\
   The receiver checks each new name again, also after the transfer of the last part.\
   It MUST NOT merge folders.\
   It skips a conflicting or invalid name below a selected folder.\
   This includes two names that differ only in case on a volume that treats them as the same name.\
   Only the system **Save** dialog can authorize [replacement](files.md#transfer-destinations).
4. A command MUST open the system picker immediately, also while a transfer runs.\
   A selection joins the queue after confirmation.\
   Closing the picker without a selection adds no job and no notice.\
   The first job in the window runs until it finishes, fails or stops.\
   Later jobs wait in order.\
   The status bar shows the direction, completed files and folders, transferred size, waiting jobs, current path and **Cancel**.\
   For a file it shows how much of that file has moved and its size in decimal units, for example `1.2 GB of 5.0 GB`.\
   A folder needs no estimate of its total size.\
   Progress MUST NOT move the editor or add a notification on each change.\
   A notice about unsaved edits keeps its priority and the user can still cancel the transfer.
5. The final notice gives the counts of saved, skipped and failed entries.\
   Its history entry lists each skipped or failed path and the reason.\
   **Copy** takes every page of the report.\
   A stop keeps the completed entries.\
   These controls are for the desktop only.\
   The app does not drag remote items out of the window or paste dropped paths into a remote terminal.

Explorer shows the [incomplete file](files.md#transfer-destinations) with its `.part` suffix.\
If the receiver cannot remove it, the report tells the user which file to check.\
If a final name is in use, the client can give a new name in the same folder or abort.\
If the decision time ends, the client MUST explain that the file needs a new transfer and offer **Retry**, **Skip** and **Cancel**.\
If the connection ends before the commit answer arrives, the file can be complete at the destination.\
The client MUST report the result as unconfirmed and MUST NOT retry automatically.

## Worktree visibility and order

1. The desktop MUST start with the projects and checkouts that the engine opened.\
   The path of a checkout identifies its row, even for a detached HEAD or two branches with the same name.\
   The [Explorer controls](../conventions/design.md#explorer) can hide any worktree, including the current or last one.\
   Each project stays in the tree.
2. **Show hidden worktrees** on a project displays the hidden rows in place until the user hides them again or leaves the view.\
   The rows MUST NOT load children or start status reads.\
   **Show in Explorer** restores one row.\
   A request to reveal a file in a hidden checkout shows its worktree row.\
   Search, Quick Open and the worktree list of Source Control MUST omit hidden checkouts, even while Explorer shows their rows.
3. These choices change no file in the checkout and no Git registration or grant.\
   An open editor, a draft, a review, a terminal and its links keep their roots and watches.\
   The app MUST NOT use saved paths to open folders.
4. The app core keeps `explorerViews` in the app [settings](#settings), by engine, workspace key and repository ID.\
   For a plain folder the first path identifies the project.\
   Each change names the scope and an action.\
   Under the settings lock, the app core appends new paths in discovery order, changes one hidden flag or puts one row before or after a sibling.\
   When the target is gone, the closest remaining neighbors of the requested position determine the gap.\
   A missing source makes no change.\
   A path that comes back takes its old position and visibility.\
   The app keeps at most 64 missing paths per project, 128 views and 16,384 rows in total, and removes the oldest first.\
   Forgetting a workspace or removing an engine clears its views.
5. The project order belongs to the [workspace file](workspaces.md#workspace-file-changes).\
   The desktop MUST offer a project move only for a complete, writable project list.\
   Project rows of the same repository move together.\
   A worktree action MUST NOT write or create a workspace file.

## Explorer drags

1. The user can drag entries of the Explorer with the mouse, as in VS Code.\
   A drag of a selected file or folder takes each selected file and folder once, with a selected folder for its whole subtree, and a drag of another row, such as a row that is not selected or a worktree, takes that row alone.\
   A project or worktree row can move beside another row of the same parent.\
   The top half of the target places the row before it, and the bottom half places it after it.\
   A line shows this position.\
   A worktree MUST stay in its project.\
   A visible worktree can still supply its path to a terminal.
2. The drag uses pointer events with a capture on the tree, as the tab drags do ([Tabs](#tabs), rule 6), and no HTML drag and drop, so the drop handler of Tauri stays for the drops of the system ([Drops from the system](#drops-from-the-system)).\
   The drag starts after the pointer moves 6 CSS pixels with the button down.\
   So a click with a modifier still selects, and the click after a drag selects and opens nothing.
3. For file and folder drags, the target under the pointer sets the action of the drop.

   | Target                            | Action                                                                                                                                                                    |
   | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Row of a worktree, folder or file | Moves the entries into the folder of the row, or into the folder of the file. Ctrl on Windows and Linux, and Option on macOS, copy them in the place of a move.           |
   | Editor group or its tab strip     | Opens each dragged file as a normal tab in the group. The outer quarter of each side of the group opens the files in a new group on that side.                            |
   | Terminal                          | Pastes the paths in the quotes of the shell of the session, in the order of the other pastes, as a drop of the system does ([Dropped paths](terminals.md#dropped-paths)). |

4. A move and a copy follow the rule of a paste: no question, unless a name is in use ([Files](files.md#entries), rule 6).\
   Entries move and copy only inside one worktree, and a drop on another worktree tells why.\
   A move into the folder of the entries and a folder into itself do nothing.
5. A rest of 800 ms on a closed folder or worktree opens it, so a drop can reach a folder deep in the tree.
6. The held key changes a move to a copy and back during the drag.\
   A badge at the pointer names the entries, shows **Copy** in words for a copy of entries, and names the action of the target, such as **Move into desktop**, or the reason that the target takes no drop.\
   A paste and an open show no **Copy**, also with the copy key held.\
   The badge stays in the window: near the right or the bottom edge, it goes before the pointer, and a long name ends with an ellipsis.\
   A ring on a row, a border on a terminal, and a border on the half of a group or on the whole group show where the drop goes, and the cursor tells a move, a copy, or a target that takes no drop.\
   The highlight is over the layout and never moves it ([Shell](../conventions/design.md#shell)).
7. Escape, a blur or a resize of the window, a modal dialog, a drag of the system over the window and a cancel of the pointer end the drag with no change: the drag stops its timer, gives back the pointer, and the release then does nothing.\
   As in a drag of the system, the page gets no key during the drag apart from Escape and the copy key, so a key such as Enter or F2 opens no rename.
8. Each drag has an action with no drag (WCAG 2.2 SC 2.5.7): **Cut**, **Copy** and **Paste** in the menu and with their keys move and copy, **Open**, **Open to the side** and **Split editor right** open and split, and **Copy path** with a paste gives a terminal the paths.
9. A drag works in a window of a remote engine too, because the entries and the folder are in the worktrees of that engine.

`planExplorerDrop`, `groupZone` and `isCopyDrag` in `apps/desktop/src/pages/workbench/model/explorer-drag.ts` have the rules, with no access to the page, and `useExplorerDrag` in `apps/desktop/src/pages/workbench/ui/explorer/use-explorer-drag.tsx` applies them.\
`apps/desktop/tests/explorer-drag.test.ts` checks the rules, and `apps/desktop/e2e/explorer-drag.spec.ts` checks the drops on a folder, an editor group and a terminal with the mouse of the browser.\
`apps/desktop/e2e-app/system-input.test.ts` drags a file with the mouse of the system in the app on Windows, with and without Ctrl, only on a runner of CI.

## Command palette

1. `mod+Shift+P` and `F1` open the command palette: a dialog with a combobox and the list of the commands of the window, each with its shortcut.
2. The commands are the actions of the window that have a handler: the same actions as its menus and its shortcuts.\
   A command that the window cannot do now, for example New terminal with no engine, is not in the list.
3. The text of the combobox filters the commands: each word of the text is the start of a word of the name of the command.\
   The arrow keys move in the list, Enter runs the command, and Escape closes the palette and gives the focus back.
4. The palette follows the combobox pattern of the WAI-ARIA Authoring Practices, with `aria-activedescendant`, and the focus stays in the combobox.
5. The workbench SHOULD use this palette for lists of choices.\
   The language mode, file associations, terminal profiles, external terminal apps, Git worktrees and search scopes use it.\
   In a list of choices, the choices whose name or alias is the text come first, and then the choices whose names contain each word of the text.\
   The letter case does not count.
6. The language indicator in the status bar and **Change language mode** open the same list for the active editor.\
   The user can search for a language by name, alias or extension.\
   **Automatic** shows the language from file associations or the filename.\
   Selecting a language MUST preserve edits and return focus to the editor.
7. **Quick Open** (`mod+P`) uses the same dialog for the files of the workspace ([Tools](tools.md), rule 9).\
   Each option shows the icon of the type of its file, its name, and its folder after it ([File icons](../conventions/design.md#file-icons)).
8. **Keyboard shortcuts** in the palette and the Help menu opens the same dialog.\
   The dialog MUST show the first shortcut of each bound command in menu order, even when the command is disabled.\
   It MUST use the keys of the current system and the changes in Settings > Hotkeys.\
   Other commands and pointer gestures follow the menus.\
   The gestures for terminal links MUST agree with the notice for a link outside the workspace.\
   The filter matches words of the group, command or key names and accepts key combinations such as `Ctrl+P` or `⌘,`.\
   The filter takes the focus when the dialog opens.\
   Tab stays in the dialog and Escape closes it and returns the focus.

## Menus

1. The window has a menu bar with the commands of the window: on macOS, the menu bar of the system; on Windows and Linux, a menu bar at the start of the title bar, as the custom title bar of VS Code has.
2. The menus and their items:

   | Menu      | Items                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
   | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | vvorkflow | macOS only: About vvorkflow, Settings (`mod+,`), Check for updates, Services, Hide vvorkflow, Hide others, Show all, Quit vvorkflow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
   | File      | New window (`mod+Shift+N`), New text file (`mod+N`), New project…, Quick Open (`mod+P`), Open folder… (`Ctrl+K Ctrl+O`; `Cmd+O` on macOS), Open workspace…, Open Recent, Add project to workspace…, New terminal (`Ctrl+Shift+~`), New browser tab, Open in external terminal, Save (`mod+S`), Close tab (`mod+W`), Reopen closed tab (`mod+Shift+T`), and Close window (`Cmd+Shift+W`) on macOS; on Windows and Linux, also Settings (`mod+,`) and Exit                                                                                                                                                                                                                                                                                            |
   | Edit      | Undo, Redo, Cut, Copy, Paste, Select all, Clear terminal, Find (`mod+F`; in a terminal tab, the [find of the terminal](terminals.md#find)), Replace (`Ctrl+H`; `Option+Cmd+F` on macOS), Replace in files (`mod+Shift+H`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
   | View      | Command palette (`mod+Shift+P`), Show Explorer (`mod+Shift+E`), Show Workspaces, Show Search (`mod+Shift+F`), Show Source Control (`Ctrl+Shift+G`), Show Agents, Show Pager, Toggle side bar (`mod+B`), [Toggle Markdown preview](#tabs) (`mod+Shift+V`), Open Markdown preview to the side, Change language mode, Toggle word wrap (`Alt+Z`), Go back (`Alt+Left` on Windows, `Ctrl+Alt+-` on Linux, `Ctrl+-` on macOS), Go forward (`Alt+Right` on Windows, `Ctrl+Shift+_` on Linux and macOS), Split editor right (`mod+\`), Split editor down, Split editor left, Split editor up, Focus next editor group, Focus previous editor group, Zoom in (`mod+=`), Zoom out (`mod+-`), Reset zoom (`mod+0`), Engine settings, and Full screen on macOS |
   | Window    | macOS only: Minimize, Zoom, Close window                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
   | Help      | Keyboard shortcuts on all systems. On Windows and Linux, also Check for updates and then, after a separator, About vvorkflow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

3. One list of the web UI defines the menus.\
   An item can be a command, an edit action, a system item, a separator, or a submenu.\
   An item whose command the window cannot do now is disabled, not hidden, so that each menu keeps its place for each item.
4. On macOS, the web UI gives the app core the menus, with the name, the shortcut, and the state of each item, again after each change, and the app core builds the menu of the system from them.\
   The shortcut of an item is its key equivalent, so the menu takes the key, and the app core sends the web UI the id of the command; Save, Close tab, and Find then act on the active tab, as their keys did.\
   The edit items are the items of the system, which act on the element of the focus in the webview.
5. On Windows and Linux, the menu bar follows the menubar pattern of the WAI-ARIA Authoring Practices: `F10`, or `Alt` pressed and released alone, gives it the focus, the arrow keys move in it, and Escape gives the focus back.\
   `Alt` with another key is not `Alt` alone, also when a command takes the other key, such as `Alt+Z` in the editor.\
   A press of the pointer with `Alt` held is not `Alt` alone either, such as Alt+click, which opens a file to the side or adds a cursor in the editor.\
   In an open menu, `F10` and `Alt` close the menu and give the focus back to the element where the menu opened, as in the menus of Windows and GTK.\
   They do not give the focus to the menu bar.\
   In **Open Recent**, Escape closes the submenu first, then File, then the menu bar.\
   A menu stays open while the focus is in it or in one of its submenus, also when the web view runs queued keys before its timers.\
   In the menu bar with no open menu, `F10` and `Alt` leave the menu bar and give the focus back to the element that had it before.\
   On macOS, they do nothing in a menu, and `F6` does nothing in an open menu on each system.\
   A terminal and a modal dialog keep `F10` and `Alt`, by the rule of the window keys in "Keyboard".\
   The shortcuts stay with the web UI, and the menus show them.\
   The edit items act on the element of the focus: Paste reads the clipboard through the Clipboard API, which the app core allows only for the webview `main`.\
   A terminal gets the text as a paste event, so that it applies the rules of its [paste](terminals.md#paste-warnings).
6. **About vvorkflow** opens a modal dialog.\
   It shows the build label of the app ([Version labels](../conventions/release.md#version-labels)), and `debug build` for a build with debug assertions (`cfg!(debug_assertions)`).\
   It shows the build label of the engine of the window and its protocol.\
   An older engine shows its release in the place of the label, and with no engine, the dialog shows **Not connected**.\
   It shows the name, the version and the architecture of the system, and the web view and its version (WebView2 on Windows, WebKitGTK on Linux).\
   It shows the license, **GNU Affero General Public License v3.0**, with the copyright line of the repository.\
   **Source code of this version** opens the source of the build on GitHub outside the app: the tag of a release, such as `v0.19.0`, the commit of a development build, or the repository for a build with neither.\
   The app core reads these facts on the computer, with no network.\
   **Third-party licenses** opens a second modal dialog over About, with the [third-party notices](../conventions/release.md#third-party-notices) of the build.\
   The app core reads them from the web bundle in its executable, with no network.\
   That dialog has a fixed size, so it keeps its size while it reads.\
   The notices are read-only text in a scroll area, which Tab focuses and the keys scroll.\
   A build without notices, such as a development build, shows a note in their place.\
   **Close** or Escape closes that dialog, gives the focus back to **Third-party licenses**, and keeps About open.\
   **Copy** copies them as plain text for a bug report, and **OK** or Escape closes the dialog.\
   **Copy** MUST start the clipboard write in the handler for the press because WebKit can refuse a later write.\
   When the dialog closes, it MUST discard the result of each pending copy, even if the copy ends after the dialog opens again.\
   A copy that the clipboard refuses shows its error, and never the mark of an earlier copy.\
   The dialog opens with its facts, so that it never changes its size, and gives the focus back to the element that had it before the menu or the command palette.\
   On macOS, the app menu keeps the About panel of the system, and **About vvorkflow** in the command palette opens this dialog, which adds the engine and **Copy**.

## Agents

The Agents view and Settings share the result of `agent.list` for the connected engine.\
Only a local window gets the last inventory from the base engine at the [first render](#first-render-of-a-desktop-window).\
Concurrent local reads share one scan.\
The page MUST wait for current answers before it opens a user file, starts an agent or changes a plugin.\
The inventory cannot confirm hook approval or tell which sessions need a restart.\
**Refresh** in the header of the Agents view requests the programs, the user files and the usage reports again.\
The engine checks absolute folders from PATH and common installation folders for `claude`, `codex` and `agy`.\
It does not start a shell or run an agent to detect it.\
The Agents view shows the allowance of each agent and the instruction files that the agents read.\
The user configures and starts agents in **Settings > Agents**.\
The app stores the program and its arguments by engine and agent.\
The app stores the argument line as entered and can read older lists of separate arguments.\
The protocol owns the form of a command (`AgentCommand` in `vvorkflow-protocol`).\
The app core sends the commands of the local engine to that engine with `agent.setCommands` at each connection of the base engine and after each change ([IDE actions of agents](#ide-actions-of-agents), rule 6).\
Saving or resetting a command updates the Agents view and Settings without starting a terminal.\
A project file cannot change these commands.

For each detected agent with its default command, the view also calls `agent.usage` on the active engine.\
The engine resolves the built-in provider name again and uses its own working directory.\
Direct peers MUST have the terminal grant.\
The engine restores one [private report](limits.md#agent-launches) per agent at startup.\
Clients of the same engine share these reports.\
The answer to `agent.list` can include the last `usage` report for each program.\
After a remote engine grants terminal access, the window requests this list in the background.\
The local window can show its reports from the [first answer](#first-render-of-a-desktop-window) before the list arrives.\
The view MUST keep the last figures and their original time visible during a read.\
These display values MUST NOT make a live query fresh or prevent its first subscription.

The engine MUST read Codex and Antigravity again on the first request after a limit resets or after 15 minutes, whichever comes first.\
A missing timestamp or a stale report also requires another read.\
Concurrent requests share one provider read with a ten-second deadline.\
A failed read keeps the last report and marks it stale.\
A Codex answer with only a token count MUST NOT replace a report with limits.\
Repeated failures MUST NOT send the same change again.

A request MAY set `refresh` to `true` to read a provider before the report expires.\
The default is `false`.\
**Refresh** in **Agents** requests fresh reports for active Codex and Antigravity rows.\
Claude Code supplies reports through its status line and ignores this flag.\
The client uses the time of the report to show its age and to request a report again when the view opens after expiry.

After a connection reads an agent, `agent.usageChanged` tells it when that report changes.\
The event carries only the agent name.\
The engine waits for outstanding reads of that agent on that connection before comparing versions.\
It sends no event for a version that the connection already received.\
One event covers all changes until the next read.\
An active view reads the report again on the event.\
A closed view waits until it opens again.

- Codex reads [account limits](https://developers.openai.com/codex/app-server/) and optional lifetime tokens from a short-lived app server over standard input and output.\
  The app server MUST run with plugins disabled so that a usage check cannot update a marketplace or replace a cached plugin.\
  A metered response supersedes the legacy single limit.\
  Other conversations use different servers, so this client cannot depend on their `account/rateLimits/updated` events.
- Antigravity uses [`agy usage --json`](https://antigravity.google/docs/cli/commands/usage/).\
  The adapter MUST ignore the token counts of the usage command.
- The optional [Claude Code adapter](../guides/agents.md#show-the-usage-of-claude-code) sends only numerical status fields from an authenticated workspace terminal on this engine.\
  This adapter also works with a custom start command because the engine only reads the report.\
  The most recent report with limits supplies the balance and session totals.\
  Until the first such report, the view can show the latest session totals alone.\
  Later reports without limits MUST NOT erase a balance or change its timestamp.

The view MUST distinguish missing data from zero.\
It MUST NOT poll, start a model turn, read a provider credential file or run user-configured commands to get usage.\
The engine keeps no usage history on disk.

In an open workspace, **Start** opens a terminal in the current worktree with the default shell of the connected engine.\
The app quotes the configured or detected executable for that shell, appends the single line of arguments and sends Enter once.\
The shell interprets the argument line.\
Project files and workspace settings cannot supply that line or select the shell for this action.

Codex uses the same **Start** action as the other agents.\
**Start** MUST NOT set or clear `KITTY_WINDOW_ID` in the shell or the agent process.\
The app MUST NOT override the Codex daemon settings.\
[Pager](mail.md) can register after the first prompt.\
The engine uses the calling console when available and the conversation's working directory for detached hooks.

The picker of the **Workspace** section selects one open worktree.\
The view uses the watched Explorer directories for root instructions and known configuration folders.\
It opens a selected file in the existing editor and keeps its unsaved edits.

On the local engine, the **User** section shows known Markdown files in the home folder and the Claude Code, Codex and Antigravity configuration folders.\
These are candidates. The agent decides which files it loads.\
The main webview opens a listed file of up to 1 MiB in a read-only editor tab.\
The tab has no worktree and MUST stay out of saved workspace state.\
The app MUST resolve the label against the current inventory and MUST NOT grant workspace access to the home folder.\
Neither operation is available on the remote protocol.\
On a remote engine, the **User** section says that only the local engine shows user instructions.

The **Allowance**, **Workspace** and **User** sections fold as a whole ([Side bar views](../conventions/design.md#side-bar-views)).\
The meter for each period shows the percentage left and the local reset time.\
The row of an agent opens its usage details in a popover: the status, the source, the engine, the update time, the token counts and the cost when available.\
The view shows no setup text: **Settings > Plugins** shows the state of the usage sources and of Pager.

On the local engine, **Settings > Plugins** shows the usage sources and the latest Claude Code report.\
The app MUST change the Claude Code status line only with the user's consent in this section.\
The dialog shows the file and the command before the user confirms.\
The desktop resolves the server executable and the user settings path.\
It accepts no path or command from the webview.\
On Windows, the command starts the server from Windows PowerShell without a pipeline, so that the JSON input from Git Bash or PowerShell reaches the server unchanged.\
It adds `statusLine` only when the field is absent and records the command and whether it created the file.\
Removal MUST restore the previous state only if the record and the field still match.\
Other edits MUST survive removal.\
If a status line already exists, the app leaves the file unchanged.\
It shows a read-only prompt for `/statusline` of Claude Code with **Copy prompt**: the prompt asks Claude Code to keep that status line and to pipe its input through the command with `--passthrough` first, which the prompt has as the engine gives it.\
The command displays the model, context and available limits outside the IDE as well.\
Only an authenticated workspace terminal can send a report to the local engine.

The Settings dot summarizes plugin problems.\
The icon for each affected agent shows the versions, the action and any affected sessions.\
For the bundled Pager, the desktop queries Codex `hooks/list` with a temporary `CODEX_HOME`.\
It includes only the verified Pager files, registration, relevant feature flags and the hook state for that registration.\
It MUST NOT start this check with the user's plugin cache or marketplace sources.\
The desktop removes the temporary folder when Codex and its child processes release it.\
The desktop returns only a status to the webview.\
It checks the default user configuration, which cannot confirm overrides in a specific running session.\
The approval notice stays until Codex reports all seven expected events exactly once with enabled and trusted hooks.\
A hook that Codex reports as modified needs a new approval in `/hooks`.\
Check again when the window gets focus or the user opens **Settings** or **Plugins**.\
The app MUST NOT start Codex on a timer to check the hooks.\
**Refresh plugins** also requests a check.\
A failed check shows the reason and the action in `/hooks`.\
The local mail inventory identifies the local Codex runs by public ID.\
It does not record the plugin version at startup.\
The app MUST explain this limit and recommend a restart only for sessions that predate a change of the registration or the version of Pager in Codex.\
When the app sees such a change, it records the Codex runs that are alive at that moment in local webview storage.\
When the change happened while the app was closed, or no record exists, it records the runs of the first session list that it reads.\
If the session list is unavailable, the notice says that the app cannot tell which sessions to restart and gives the reason.\
A run leaves the record when it ends.\
A run that starts after the change never enters the record.\
All windows share the record, and only a newer inventory can replace it.\
Without a change, running sessions cause no notice.

**Pager** shows the registration and the version for each local agent.\
A cache alone does not establish registration.\
If two sources are active, resolve the conflict in the agent.\
Only a detected default command in a local workspace can run the [install or uninstall command](../guides/pager.md#install-the-pager-plugin).\
Before installation, the desktop checks the [requirements in the IDE](../../crates/vvorkflow-server/mail/compatibility.json).\
If the check fails, the app shows the error on hover and keyboard focus and keeps the terminal closed.\
Uninstall does not require this check.

The app starts a new terminal at the projects root and sends the fixed `vv plugin` command.\
The CLI MUST request confirmation before it changes an installation.\
It accepts only an operation and an agent name.\
The agent CLI MUST use the same terminal for its prompts, output, errors and Ctrl+C.\
The server executable includes the plugin files and builds a versioned local marketplace for Claude Code and Codex.\
It verifies the files before use and refuses a different source with the same name.\
A path in a different form for the same folder, such as `\\?\C:\...` on Windows, is the same source.\
The Claude Code CLI disables the previous user registration and installs from the local folder.\
Codex switches the registration in one configuration file write and retains other plugins, cached versions and hook approvals.\
The Antigravity CLI disables `vvorkflow-mail` before it installs Pager from the local folder.\
The user MUST review and approve the seven `vpager` hooks in Codex `/hooks` after the switch from `vvorkflow-mail`.\
An older or newer installed version can switch to the IDE version with the same command.\
The app MUST NOT approve hooks or accept an installation source from a project.\
While the view is open it checks for a change for up to 30 seconds.\
Closing the terminal or selecting **Refresh** also updates the inventory.

### IDE actions of agents

An agent uses a few IDE actions through `vv ide`, on the local mail endpoint of its engine only (`crates/vvorkflow-server/src/ide/commands.rs`).\
A peer engine and a remote client never reach them.

1. The caller MUST be one verified terminal: the terminal that its registration captured, which the processes of the command also name.
2. A command reaches only the workspace of the caller and its open worktrees: the open folders that are its projects or in them, and the open worktrees of the repository of an open project.
3. `vv ide terminals` lists the terminals of the workspace, also those of an earlier engine during a handover, with `launchedBy`, `profile`, `model`, `effort`, `promptBytes` and `depth`.\
   A first prompt contributes only its size in UTF-8 bytes.
4. `vv ide agents` lists the agents of the workspace, and the profiles, models, efforts and defaults that the launch policy allows the caller.
5. `vv ide open <path> [--line N] [--col N] [--diff]` reads the path forms of terminal links ([Links](terminals.md)): absolute and relative paths, file URLs, and a line and a column after the path.\
   `vv` joins a relative path to its own folder, and the engine finds the file as for each link ([Paths of links](files.md#paths-of-links)).\
   It refuses a path outside the open worktrees, Git data, the private folder `.vvorkflow`, a link out of a worktree, a folder, a file that is not UTF-8 text, and `--diff` outside Git.\
   It sends `ide.open` to the workbenches that watch the workspace, which open the file or its diff in a background tab (rule 9), and returns `opened`, `worktree`, `path`, `diff`, `line`, `column` and `reason`.
6. `vv ide launch <claude|codex|agy|shell> [--prompt <text>|-] [--worktree <path>] [--profile <shell>] [--model <id>] [--effort <level>]` starts a terminal as the launch policy allows ([Limits](limits.md#agent-launches)).\
   An agent launch MUST include `--prompt <text>` or `--prompt -` to read the first prompt from standard input.\
   A shell launch takes no prompt and starts the named shell profile or the default one.\
   **Start** in the Agents view is a separate user action.\
   For an agent the selected shell runs the private CLI as its only command.\
   On macOS the login shell uses `-l -c` and on Linux the shell uses `-c`.\
   On Windows `cmd /d /v:off /s /c` expands one variable for the helper command without outer quotes, and PowerShell uses `-NoLogo -Command`.\
   The engine takes the program and arguments that it keeps (`agent.setCommands`), or the program it finds.\
   It keeps them in the private file `agent-commands.json` beside `listener.json` ([Limits](limits.md#agent-launches)), so a launch takes them also with no app open, and it MUST NOT read the settings file of an app.\
   On a computer with no desktop app, such as a headless Linux engine, the owner MAY write that file: a JSON object with `claude`, `codex` or `agy`, each with `program` and `args`, mode 0600.\
   A file that the engine cannot use, such as one that does not decode or that other users can read, loads as no file: the engine writes the reason to its error output and starts the programs that it finds.\
   It splits an argument line into words with quotes for a value with spaces and keeps a list of words from old settings.\
   It MUST NOT evaluate shell commands in the line.\
   The launch MUST fail if the arguments already give a positional prompt or an option that sets a prompt or selects print mode.\
   The model and the effort follow the arguments of the owner, as `--model` and `--effort` for Claude Code and Antigravity or `-m` and `-c model_reasoning_effort=<level>` for Codex.\
   The helper reads the program and its arguments from the launch environment.\
   It passes the first prompt as one argument after `--` for Claude Code and Codex, or after `--prompt-interactive` for Antigravity.\
   It replaces itself with the program on Unix and waits for it and returns its exit code on Windows.\
   A program can refuse a flag twice, as Codex refuses a second `-m`, so the launch never sets a model or an effort that the arguments of the owner set: `--model`, `-m`, `--effort`, their `--flag=value` forms, and the Codex settings `model` and `model_reasoning_effort` after `-c` or `--config`.\
   Such a launch fails before any start, with a reason that names the flag and **Settings > Agents**.\
   For the same reason, the engine refuses a policy that is on and approves such a profile with models or efforts ([Protocol](protocol.md#ide-actions-of-agents), rule 1).\
   The launch never types into a terminal, and the terminal closes when the agent exits, which frees its place.
7. A launched agent gets the private `vv` and `VVORKFLOW_CLI` as each workspace terminal does, so its startup hook registers it, and `MailRun.launchedBy` names the agent that launched it.\
   It never gets the session variables of an agent that started the engine or `CLAUDE_CODE_EFFORT_LEVEL`.\
   The engine MUST NOT set or clear `KITTY_WINDOW_ID` for a launch.\
   The ledger of the agent that launched it keeps a `launch` record.
8. `agent.catalog` reads the models and the efforts of the programs in the background with no window, each at most 10 seconds, the three at once ([Protocol](protocol.md#ide-actions-of-agents)).\
   Codex answers `model/list` of its app server with its plugins off, at most 10 pages and 256 models, without the hidden ones.\
   Antigravity answers `agy models` and the choices of `--effort` in `agy --help`, which prints its help on its errors: a help takes its errors, at most 64 KiB, when only they have the option.\
   Claude Code answers the choices of `--effort` in `claude --help`, and the catalog adds the model aliases of its documentation with the source `aliases`.\
   The choices are in the line of the option or in the more indented lines after it, up to the next option: `(a, b)`, `(a|b)`, `{a,b}`, and `possible values:`, `choices:` or `one of:` before them.\
   Only a refresh reads a program first; later, a read of the catalog reads a program again when its `--version` changed, which it checks at most once a minute.
9. Each workbench window sends `ide.watch` for the workspace that it shows on its own connection, and again after a reconnection or an engine handover ([Protocol](protocol.md#ide-actions-of-agents)).\
   A window that shows no workspace, such as the Welcome tab alone, watches none: when it leaves a workspace, it sends `ide.watch` without a workspace, so that `vv ide open` answers that no workbench shows it.\
   An engine that refuses the watch leaves the window with no IDE events and no error.
10. `ide.open` opens the file, or its diff, in a new tab behind the active tab of the active group, at the line and the column.\
    It never changes the active tab, never moves the keyboard focus, and never raises or focuses the window.\
    An open tab of the file keeps its place, and its editor shows the line and the column when the tab shows next.
11. `session.created` with `launched` adds the session to the terminals of the window, which open its tab behind the active tab, with the profile as its title until the program sets one ([Terminals of a workspace](workspaces.md#terminals-of-a-workspace)).\
    The tab of a launched session comes to the front only when the user shows it.
12. Each of rules 10 and 11 shows an information notice in the status bar, such as `codex opened src/main.rs` or `claude started a terminal`, with Show, which brings the tab to the front with the keyboard focus.\
    The notice goes when its tab becomes the active tab or closes, or when the workspace changes; it never moves the layout ([Shell](../conventions/design.md#shell), rule 8).\
    `apps/desktop/e2e/agent-actions.spec.ts` checks these rules on the workbench, and the `app` jobs of CI check them with a real agent terminal.

## Pager view

The side bar and the tab start on the local base engine in each workspace, also in a remote window.\
**Engine** changes only the Pager view.\
The app core offers each remote engine with an open admin connection in a workbench window once.\
For a paired device, the greeting MUST include `admin`.\
The local forward uses the full access of its token.\
The app core MUST NOT open a remote connection for Pager or replace the stream of a window.

The app core accepts only `mail.read`, `mail.history` and `mail.clear` on this route.\
It checks the connection again for each request.\
The engine checks its grant.\
A change of the source resets the selection, both filters, the pages of records and the clear dialog.\
When the last admin connection to the selected engine closes, the view returns to the local engine.\
The app MUST NOT send a failed clear to another engine.

1. **Pager** in the activity bar and **Show Pager** in the command palette open a read-only view.\
   **Rooms** and **Agents** show the live state: the runs in all local workspaces, the runs advertised by direct peers, and their rooms.\
   They also show each agent ledger and room log of the history index that has no live run or room, as ended.\
   Thus the owner can read the history of an agent or a room after it ends.\
   The **Rooms** section stays visible when there are no rooms.\
   The details button of a room row opens its full description and its members in a popover.\
   **Group agents by** sets the app setting `pagerAgentGrouping` to `workspace`, `machine` or `none`.\
   Each window reads the saved setting again after a change ([Settings](#settings), rule 2).\
   Workspace groups use the engine and the workspace label of the run.\
   The label is the last part of the workspace key, up to 128 characters, so workspaces with the same label on one engine share a group.\
   The group of the current workspace comes first.\
   Machine groups use the engine ID even when two machines have the same name.\
   The name filter applies to live and ended agents.\
   The last group, **Ended**, keeps agents that have only a ledger, also with **No groups**.\
   Selecting a room or an agent opens its log or ledger in the **Pager** tab of the editor area.\
   Each window has at most one such tab and keeps its own selection for the side bar and the tab.\
   Selecting another row reuses the tab in its group.\
   **Room member** filters the log by sender or recipient without changing the list of agents or the room membership.\
   **Clear selection**, the loss of the selected item, a change of engine or workspace and closing the tab clear the selection.\
   Without a selection, the tab shows a hint.\
   When the engine could not save changes of the selected ledger or log, the tab shows their count above the records.\
   The row of an agent in a terminal that an agent launched names that agent, the profile, the model and the effort of the launch (`MailRun.launch`).\
   The launch record in the ledger of the agent that launched it shows these details, the folder, the terminal and the new agent.\
   **First prompt** shows the prompt, when present, as selectable, read-only text with line breaks, wrapping and vertical scrolling.\
   Each message shows its full body, the delivery and the acknowledgment of each recipient.\
   **Show older** reads the next page only on an action of the user.\
   **Clear history** asks for a confirmation in a modal dialog, which names the scope and the engine, and then calls `mail.clear` for the room, the agent or the whole history that it named.\
   A member filter does not limit a clear of a room log.\
   When the selection or the engine changes, the dialog closes and clears nothing.\
   The view MUST show message bodies as plain text and MUST NOT acknowledge messages.
2. The workbench reads the live state with `mail.read` on the app connection, and the messages with `mail.history`.\
   The response of `mail.read` has no message, and it MUST omit credentials, retry keys and native conversation IDs.\
   This interface has the same trust boundary as the app connection.
3. A read of `mail.read` or `mail.history` arms one `mail.changed` event on the app connection.\
   A registration, membership, description or peer roster change invalidates the snapshot, and so does each change of a history shard: a delivery, a failed delivery, an acknowledgment, a room record, a clear or an expiry.\
   A read that changes no shard sends no event, so a read after the event does not start a loop.\
   The event contains no mail data.\
   The app core sends only the engine ID to the windows on a change of mail or connection.\
   When the Pager side bar or the Pager tab is visible, the window reads the next snapshot of its selected engine after a change or reconnection without polling.
4. `mail.history` reads the [mail history](mail.md#history) of the engine for its owner.\
   Without a target, it answers the index: each agent ledger and each room log, with no message body, and the count of its changes that the engine could not save in the last day ([History](mail.md#history), rule 5).\
   With a target, an agent or a room, it answers one page of records, newest first, and the `nextCursor` of the next page.\
   A page has 1–100 records, 50 by default. An expired or unknown cursor returns an error.\
   A record of a message has the sender, each recipient with its delivery and its acknowledgment, the room, the reply reference and the body.\
   A room log also has the joins, the leaves and the description changes.\
   Each engine answers only for its own history. The app reads each connected engine on its own connection.
5. `mail.clear` clears one agent ledger or room log, or without a target the whole history.\
   It keeps each message that a recipient has not acknowledged or whose receipt is pending.\
   It also keeps the rooms and the loss notice of each ledger, because the next registration of the agent needs them.\
   A clear leaves no record.
6. `mail.read`, `mail.history` and `mail.clear` require the `admin` grant.\
   Neither the agent CLI nor the engine-to-engine mail protocol provides them.

## Settings

1. The settings come from three layers: the app, the workspace, and the project ([Decisions](../core-values.md#decisions)).\
   A setting of a lower layer takes the place of the same setting of a layer above it: the project over the workspace, and the workspace over the app.
2. The app core keeps the app settings in `settings.json` in the config folder of the app, on each computer, and the web UI reads and changes them through it.\
   A file that is missing or that the app cannot read gives the defaults.\
   A window sends [worktree view actions](#worktree-visibility-and-order) and a JSON Merge Patch (RFC 7396) for the other settings that it changes.\
   A map such as `agentCommands` has only its changed entries, and `null` gives a setting its default or takes an entry away.\
   The app core applies each change to the settings of now under one lock, which the removal of an engine or a device also uses, so a window with an older copy never writes back a setting or an entry that it did not change.\
   It refuses a setting that it does not know, and a value out of its range.\
   After each change, the app core sends `settings-changed`, with no settings in it, to each workbench window but the one that made the change, and to each window after a change of its own, such as the removal of an engine; the window then reads the settings again.
3. The workspace file keeps the workspace settings in its `settings` ([Workspace](workspaces.md#workspace)).
4. A project keeps its settings in `.vvorkflow/settings.json` in the folder of each worktree, which goes into its repository, as `.vscode/settings.json` of VS Code does.\
   The file is there only when the project has a setting.\
   The web UI reads and writes it with `file.read` and `file.write`.
5. The Settings tab is a tab of the editor area, which `mod+,` and the Settings button of the activity bar open.\
   The tab groups settings by category and lets the user [search across categories](../conventions/design.md#settings).\
   **Engine settings** opens the same tab at [Engine](peers.md#connection-manager).\
   The tab clears the search and reveals the connection controls.\
   Leaving the connection controls cancels a pending pairing and discards temporary credentials.\
   Each setting has a name, a description, and controls for the layers that it supports.
6. Each setting allows these layers, and has this default:

   | Setting                             | Layers                  | Default                                                                           |
   | ----------------------------------- | ----------------------- | --------------------------------------------------------------------------------- |
   | Color theme: System, Light, or Dark | App                     | System                                                                            |
   | Preview tabs ([Tabs](#tabs))        | App                     | On                                                                                |
   | [Pager](#pager-view) agent groups   | App                     | Workspace, set in the **Agents** header of Pager                                  |
   | Editor and terminal font families   | App                     | The monospace font of the app                                                     |
   | Editor and terminal font sizes      | App                     | 13 pixels each                                                                    |
   | Editor and terminal line heights    | App                     | 1.5385 and 1.2 times the font size, respectively                                  |
   | Word wrap                           | App, workspace, project | Off                                                                               |
   | Tab size                            | App, workspace, project | Detect the indentation of the file                                                |
   | Show whitespace                     | App, workspace, project | None                                                                              |
   | Terminal scrollback                 | App                     | 5000 lines                                                                        |
   | Terminal cursor style               | App                     | A steady block                                                                    |
   | Open terminal links in default app  | App                     | `html`, `htm` ([Links](terminals.md#links), rule 11)                              |
   | File associations                   | App                     | Built-in language detection                                                       |
   | Stop the local engine when idle     | App                     | Off                                                                               |
   | Screen reader mode of the terminals | App                     | Off                                                                               |
   | Terminal profile                    | App, workspace, project | The default profile of the engine ([Profiles](terminals.md#profiles))             |
   | External terminal                   | App                     | The default app of the operating system ([External terminal](#external-terminal)) |
   | Hotkeys                             | App                     | Built-in shortcuts for the platform                                               |
   | Window zoom ([Zoom](#zoom))         | App                     | 100%, which the zoom commands change; the tab has no control for it               |

   A change applies at once, and stays after a new start.
   **Toggle word wrap** (`Alt+Z`) sets the word wrap of the editors of one tab, both sides of a diff included, in the place of the setting, until the tab closes; the workspace does not keep it.
   The editor can mark the whitespace in the selection, the trailing whitespace or all spaces and tabs.
   A tab width of 1 to 8 columns keeps the choice of tabs or spaces of the file.
   A running terminal keeps its session when its appearance changes.
   A smaller scrollback limit can discard older lines.
   **Open terminal links in default app** keeps a list of extensions in `terminalDefaultAppExtensions`.
   Separate them with commas in Settings > Terminal.
   An empty list turns this action off. **Reset** restores the default list.

7. Unless the user selects a profile when opening a terminal, the app checks the project of the folder, the current workspace, and the app in that order.\
   The terminal uses the first profile that the engine has, or the default profile of the engine if none is available.
8. **Hotkeys** lists each command that accepts a user shortcut.\
   The search above the table filters the rows by command name or key combination.\
   The user can change or reset a hotkey in its row.\
   The user can give a command Ctrl or Command with a letter, a digit or the comma, and a command of the editor also Alt alone with one of them.\
   The key that the user gives a command takes the place of each key of the command in the table.\
   The app MUST check for conflicts with all commands, including those that the search hides.
9. **Agent launches** in **Settings > Agents** shows the launch policy of the engine of the window ([Limits](limits.md#agent-launches)), which only the engine keeps: the switch of the policy, off by default, and the launched terminals at once, 1 to 4, 2 by default.\
   Each profile has a switch that approves it: Claude Code, Codex, Antigravity and Shell.\
   An agent profile also has its models and its efforts, each with a default, which is **CLI default** when the profile sets none; Shell has none of them.\
   **Add model** picks from the catalog of the program (`agent.catalog`): each model with its label and its ID, the default model of the program marked, and without the models that the profile has.\
   **Add effort** picks from the efforts of the program and of its models.\
   A field also takes a model ID or an effort by hand.\
   **Refresh models** reads the programs again, and shows the time of the last good read.\
   When the last read of a program failed, its profile shows a warning icon with the error in a tooltip, and its last good choices stay.\
   A model or an effort of a profile that the last read of its program did not list has the mark **Not listed by CLI**: an icon with a tooltip and the text for assistive technology.\
   The mark of a model needs a read that the program answered with its models (`source` `cli`) and that is not stale, so the model aliases of Claude Code never have it.\
   The mark of an effort needs a read that is not stale and that listed efforts: those of the program, and for Codex those of its models, which the program gives also when the models are aliases.\
   Removing the model or the effort that is the default of its list also sets the default back to **CLI default**, in the same save.\
   Each change goes to the engine at once with `agent.setLaunchPolicy`, and the controls show the policy of its answer.\
   A remote engine can answer an older change after a newer one, so only the answer of the last change MUST show.\
   The changes, the refusals and the failures of one engine MUST NOT show for another engine after the window moves to it.\
   The engine is the only check: the app shows each problem of the answer as an error icon at its field, and keeps a refused entry in its field; a problem never moves the layout.\
   A change of the policy or of the catalog on another connection shows at once (`agent.launchPolicyChanged`, `agent.catalogChanged`).

Status: the app settings are done (M7), and the workspace and the project layers (M9), in `apps/desktop/src/pages/workbench/api/settings-layers.ts`.\
The workspace layer has a control only for a workspace file; a workspace of one project has no workspace settings.\
The project layer of a project is its file in the worktree that the window works on.

## External terminal

1. Open in external terminal opens a folder of the local engine in a terminal app of the computer, as in VS Code.\
   The command palette opens the folder of a new terminal: the current worktree of the first project of the current workspace, or the projects root.\
   The menu of a worktree or a folder of the Explorer opens that folder.
2. Only the local engine has this action.\
   The app core MUST get the projects root from the engine or ask it to resolve an entry of an open worktree.\
   The web UI supplies the worktree and the path in it.\
   The app core MUST NOT accept a launch path directly from the web UI.\
   If the window changes its engine or workspace during the check, the app core MUST refuse the launch.
3. Each platform supplies the installed apps and a launch command to the app core.
   - macOS: the apps that Launch Services names to run a program (`public.unix-executable` in the shell role), and its default one, which the user picks, for example with the default terminal setting of iTerm2.
     The app gets the folder as `open -b <bundle id> <folder>` gives it.
   - Linux: the desktop files of the category `TerminalEmulator` in the data folders of the XDG Base Directory Specification.
     The default app is the one that `x-terminal-emulator` leads to, where the system has that alternative.
     The app core MUST use an absolute executable path or search only the absolute folders of `PATH`.\
     It reads the [string escapes](https://specifications.freedesktop.org/desktop-entry/latest/value-types.html) before the [quotes and field codes of `Exec`](https://specifications.freedesktop.org/desktop-entry/latest/exec-variables.html).\
     It omits the file and URL arguments and skips an invalid command.
     The app starts with the folder as its working folder.
   - Windows: the default opens a new console of the command interpreter.\
     The user can also select Windows Terminal or a shell installed on the local computer.\
     The desktop uses local discovery even when the engine is remote.
4. The setting of the external terminal names one of those apps.\
   With no setting, or with an app that the computer does not have, the action uses the default app.\
   With no default app, the action fails, and tells the user to pick an app (`failedPrecondition`).
5. The app core starts the app with the folder as one argument, never through a shell.\
   It refuses a path that is not a folder (`invalidArgument`).\
   On Windows the app gets the plain form of the folder by the path rule of the engine ([Normalize paths at each boundary](../conventions/engineering.md#normalize-paths-at-each-boundary), rule 4), and the app core refuses a folder with no plain form, because `cmd.exe` would start in another folder (`invalidArgument`).

## Browser panel

The browser panel is a child webview of Tauri 2 multiwebview, with the `unstable` feature of the `tauri` crate ([Decisions](../core-values.md#decisions)).

1. A browser tab is a tab of the editor area, which the command New browser tab opens.\
   It has an address bar, with the address, Back, Forward, and Reload, and under it the page: a child webview of the window, which the app core places over the area of the tab.
2. A webview stays over the web UI, so the app core hides the page while its tab does not show, and while a layer of the window covers the page: a dialog, a menu, a list, a popover, a tooltip, or the drawer of a narrow window whose box overlaps the box of the page.\
   A layer at the side of the page, such as the tooltip of the activity bar, leaves the page shown, and a layer that moves into or out of the page, as a popup does when it gets its place, changes the cover.\
   A tab that does not show reads no layout of its area and watches nothing until it shows again.\
   The tab that shows reads its area at most once a frame after the web UI changes.
3. The address is a URL with `http` or `https`.\
   A text with no scheme gets `http` for `localhost`, `127.0.0.1`, and `[::1]`, and `https` for each other host.\
   One navigation boundary applies to the first address of a page, the address bar, a link, a redirect, and a new window: a web page with `http` or `https` and a host, outside the app.\
   The app core refuses each other scheme, because the system gives another scheme to another app.\
   It also refuses the origin of the web UI, and each scheme that the app serves (`tauri`, `ipc`, `asset`, `isolation`, and `vvfile`) in each form of its host, with any case, port, or final dot, so that a page never shares the origin of the web UI.\
   A page opens no new window: when the address of the new window is in the boundary, it opens in the page.
4. The page gets no permission of the app: each capability names only the webview `main` of the web UI, and not the window, whose capabilities each webview in it would get.\
   The scheme `vvfile` answers only the webview `main`, so a page cannot read a file of a worktree.
5. The app core tells the web UI each new address of a page, and the address bar shows it.\
   As in Chrome and Firefox, the address bar keeps what the user types: an address of the page that comes during an edit waits for the end of the edit.\
   Escape, a focus that leaves the field, and an address that opens end the edit, and the address bar then shows the address of the page.\
   A refused address stays with its error until Escape or a change, so that its warning mark can tell why.\
   The close of a tab closes its page.
6. A tab that comes back with its workspace opens its page when the tab first shows, as a browser restores its tabs.\
   Thus a tab that does not show loads no page.\
   The requests of a page go to the app core one after another, so the close of a tab closes its page also after an open that has not ended.\
   While a request has not ended, Enter in the address bar does nothing.

Status: the search (`crates/vvorkflow-engine/src/search.rs`, `apps/desktop/src/pages/workbench/ui/search/`) the command palette (`apps/desktop/src/pages/workbench/ui/command-palette/`), the settings (`apps/desktop/src-tauri/src/settings.rs`, `apps/desktop/src/pages/workbench/ui/settings/`), and the browser panel (`apps/desktop/src-tauri/src/browser.rs`, `apps/desktop/src/pages/workbench/ui/browser/`) are done (M7).\
The `app` and `app-windows` jobs of CI check on Linux and Windows that a page of the browser panel has the size of the area of its tab, and hides while the command palette is open; on Linux, Tauri 2.13 places the pages at their bounds.\
On macOS, the `app-macos` job opens a page of the browser panel at known bounds with the app core built with a page of the check: the page has the size of its bounds, screen captures show it at its place in the window, and it hides and shows again.
