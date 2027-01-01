# Android client

[Architecture](../architecture.md) / [M36](../roadmap.md#m36-android) / [Install and connect](../guides/android.md) / [Build](../development.md#android-app)

The Android app is a client of a PC engine.\
Use it to check a workspace, change a text file or use a running terminal on the PC.\
The PC owns all files and processes.

## Window insets

The activity keeps the WebView clear of the system bars, the display cutout and the soft keyboard.\
It applies the largest inset on each side once, as padding on the content frame of the app.\
Padding the whole window would move the background of the navigation bar over the WebView.\
All screens and sheets use the resulting viewport without adding the insets again.

## Release APK

The `android:release` script in `apps/desktop` builds an APK for ARM64.\
Gradle reads the version name and code from the `tauri.properties` file that Tauri generates.\
A release build MUST have the [Android signing key](../conventions/release.md#android-signing-key) and its credentials.\
The debug app keeps its own key and the `.debug` application ID suffix.\
For each release, the release workflow builds the signed APK, checks its v2 and v3 signatures, and adds it to the release of the desktop packages as `vvorkflow_<version>_arm64.apk`.\
After the APK, it adds `android.json`, which holds only the version, such as `{"version":"0.17.0"}`.

Only the bundled Android view can call `open_release_page(tag)`.\
Omit the tag to open the [releases page](https://github.com/vulpes-facility/vvorkflow/releases).\
For a specific release, Rust and the Android plugin MUST accept only a tag with a lower-case `v` and three groups of ASCII digits separated by periods, such as `v0.16.0`.\
The plugin adds `/tag/<tag>` to the fixed address and sends `ACTION_VIEW` to Android.\
The WebView cannot supply a URL.

## Settings

Open **Settings** from the top bar of the list of PCs or of **Workspaces**.\
The screen below stays open, hidden and inactive, with its PC connection, watches and drafts.\
The single Back handler closes the top layer first.\
Back or Escape closes the licenses sheet before Settings and returns focus to the button that opened each layer.\
The screen uses the [window insets](#window-insets) of the activity.

1. **Color theme** starts at **System**, which follows the phone.\
   **Light** and **Dark** keep one theme when the system changes.\
   The app reads this choice before it draws the first screen.
2. **Terminal text size** and **File text size** use the same [sizes](#text-size) as a pinch and **Text size**.\
   A step changes the size by one pixel, from 8 to 48 pixels.\
   Press the number to restore the default for that size.
3. **Editor word wrap** starts on.\
   It controls long lines in the code editor.\
   The diff keeps horizontal scrolling and the Markdown preview wraps its prose.\
   The phone still reads the indentation and line endings from the file.
4. **Automatic update checks** starts on.\
   Turn it off to skip automatic requests for the [update notice](#update-notice).\
   A connection failure still shows which side has the older protocol.\
   **Check now** asks for the latest release even after **Dismiss notice**.\
   **Open release** opens the newer release, and **Releases** opens the list, at the [fixed address](#release-apk).
5. The WebView keeps the theme, wrapping and automatic checks in `vvorkflow.android.settings` and the two sizes in the existing [zoom keys](#text-size).\
   A missing or invalid field takes its default.\
   If storage is unavailable, the choices last until the app stops.
6. **Reset settings** asks for confirmation before it clears these three keys.\
   It MUST keep paired PCs, device keys, certificates, unsaved drafts and dismissed notices.\
   Settings on the phone MUST NOT write PC settings, change permissions or send requests to a PC.
7. The last row shows `vvorkflow <version>` with the version from the package information of the app core.\
   The row keeps its height while the version loads, so it MUST NOT move other content.\
   It fits a width of 320 CSS pixels.\
   If the text is too wide for one line, the button moves below the version.
8. **Third-party licenses** opens the [third-party notices](../conventions/release.md#third-party-notices) of the APK as a sheet of the full height of the window.\
   The app core reads them from the web bundle in the APK, with no network.\
   The notices are read-only text in a scroll area.\
   A build without notices, such as a development build, shows a note in their place.\
   **Close** returns focus to **Third-party licenses**.

## Update notice

The screen of the PCs shows one update notice or none.

1. With [automatic checks](#settings) on, the app core reads `android.json` of the latest release until one read succeeds in each start of the app.\
   The release workflow adds this manifest only after the APK, so a release without an APK, or before its APK, shows no notice.\
   The app does not read `latest.json` of the desktop updater, which comes before the APK.\
   It uses HTTPS with the root certificates of the Mozilla program that the app includes, because the certificate verifier of the platform needs a Kotlin part on Android.\
   It compares the version of the manifest with the version of the app by the precedence of semantic versions, and gives the tag of a newer release or none.\
   A manifest without a version of three numbers is not valid.\
   After redirects, HTTP 404 means that no Android release is available yet.\
   If the manifest is invalid or the request fails, the app shows no release and checks again when the list of PCs opens again.
2. A PC of another protocol refuses the connection with both protocol versions ([Connection](#connection), rule 1).\
   A newer protocol on the PC shows **Update this app**, and an older one shows **Update the PC**.\
   Otherwise, a newer release shows **Update available** with its version.\
   The same protocol works with each release, so the notice does not compare the release of the engine.
3. A press on the notice calls `open_release_page` with the tag of the newer release, or with no tag when the app knows no newer release.
4. **Dismiss notice** hides the notice until its release or its protocols change.\
   The WebView keeps this choice when the app stops.
5. The notice has a row below the list of PCs, and below the pairing form.\
   The row keeps its height when it has no notice, so a notice MUST NOT move other content.

## PC preview

The macOS [preview build](../development.md#macos-preview-app) uses a separate Tauri identifier.\
The build command sets `VVORKFLOW_PC_PREVIEW` while compiling the app and the engine.\
The two programs use `vvorkflow-preview` for the engine runtime folder, pairing data, credential store service and default projects root.\
A release build ignores this flag.\
An explicit `VVORKFLOW_ROOT` still selects the projects root, including its workspace state.

## Connection

1. The Tauri app loads a mobile React entry in Android System WebView.\
   The native client uses the same protocol and certificate checks as the desktop app.\
   The phone and the PC MUST use the same protocol version.\
   A PC of another version refuses `hello` with `failedPrecondition` and a message that names both versions, such as `The protocols differ: client 17, engine 18. Update the client.`, and the app core keeps both versions and names the side to update ([Protocol](protocol.md#protocol), rule 3).\
   It MUST NOT start a local engine, listen for peers or expose Pager messages, administration or local OS commands.
2. Start [pairing](peers.md#desktop-access-and-pairing) on the PC.\
   The phone sends port zero to identify a client with no return route.\
   The PC address is a DNS name or an IP address with a port, by the rules of the [connection manager](peers.md#connection-manager), rule 2.\
   The pin keeps the IP that pairing reached, which an earlier version of the app reads, and a name in a separate field, which resolves again at each connection.\
   Each pairing, connection and resume makes one lookup of the address, with a limit of 5 seconds.\
   A cancel of a pairing also stops its lookup.\
   On [Android 17](https://developer.android.com/privacy-and-security/local-network-permission) the app requests nearby device access when one address of that lookup is private or link-local, and the connection then dials the addresses of the same lookup.\
   The wait for the user to allow access does not count against the time of the handshake.
3. Compare all eight digits and approve on both screens.\
   The PC MUST grant **Read files**.\
   The owner MAY also grant **Change files** and **Run terminals**.\
   Terminal access lets the peer run commands as the PC user, so it can also read and change files outside the shared projects.
4. Read the [permissions](protocol.md) again on each connection.\
   Without `files.write`, keep the editor read-only and preserve local drafts.\
   Without `terminal`, disable the terminal view and detach from the session.\
   A missing permission list allows only the read controls.
5. Keep the device key and pinned PC certificates in the app's private storage.\
   Exclude these files and drafts from [Android backup and transfer](https://developer.android.com/identity/data/autobackup).\
   The WebView receives a PC name, address and opaque ID.\
   **Forget PC** removes the local pin and the [local backups](workspaces.md#workspace-backups) of the PC, by the same rule as the desktop app.\
   Its question shows the number of unsaved drafts that go with the PC.\
   Remove the device on the PC to revoke its access.

## Window width and input

- The width of the WebView selects the layout.\
  From `--vv-tablet-min-w` (840 CSS pixels), put the list beside the detail view.\
  In a narrower window, show the detail view in place of the list.\
  Keep the same editor, preview, diff or terminal across a resize.\
  A change of width MUST NOT attach the terminal again or replace a draft.\
  While both panes show, watch the worktrees of both panes.
- The activity reports a physical keyboard from the keyboard type and the position of the keyboard in the Android configuration.\
  Tell the page at document start and when the configuration changes.\
  Hide the soft keyboard and the terminal key bar while the physical keyboard is available.\
  Keep the input connection for composition and handwriting.\
  The [workspace shortcuts](../guides/android.md#use-a-wide-window) leave the keys of the IME, the terminal and open dialogs to them.
- A pen drag selects text by character position in the editor and by cell and scroll position in the terminal.\
  Ignore extra finger contacts during the drag.\
  A pen button or a secondary click opens the actions of the selection.\
  Leave an ordinary right click to a terminal program that requests mouse reports.\
  A single finger keeps its normal tap and scroll, and two fingers can change the [text size](#text-size).

## Workspaces and files

- Show recent workspace files and folders on the PC and the projects under its projects root.\
  A workspace can have multiple projects and worktrees.\
  Use paths from the PC and the protocol's relative paths for entries.\
  Each row, top bar and option shows a path of a PC on Windows in its plain form, without `\\?\` ([Engineering](../conventions/engineering.md#normalize-paths-at-each-boundary), rule 6).
- On selection, the workspace port sends one [workspace resume](protocol.md#workspace-resume) request with the selected path.\
  The app core MUST reject a last-workspace target, workspace approval or picker identity from the phone.\
  It restores the local backup by PC and returned workspace key.\
  Keep project order, list unavailable projects and open only deferred projects separately.\
  A new connection invalidates an unfinished open.
- Watch an open worktree before reading its contents.\
  File changes invalidate the relevant queries.\
  A clean editor takes the new text and line endings.\
  An open IME composition is an unsaved edit, as in the [editor](../conventions/design.md#editor) of the desktop: a new text of the PC does not replace the content, which becomes a draft of the version it came from, and the conflict shows.\
  An edit MUST keep its original version until the PC accepts a save.
- In **Files**, the button beside a file MUST ask before it opens a copy of the saved file in another app.\
  The app core checks the file on the connected PC before it enables **Open copy** and again at launch.\
  The desktop and Android clients share the file classification, size limits and cache policy.\
  Android MUST refuse programs and MAY open macro-capable office files without a provenance mark.\
  Only the private folder for remote copies under the app cache is in the [FileProvider](https://developer.android.com/reference/androidx/core/content/FileProvider) paths.\
  The app sends `ACTION_VIEW` with a content URI, the MIME type and a temporary read grant.\
  A change of access prevents a new open from using a stale copy.\
  Revocation cannot recall bytes that a viewer already read.
- **Quick Open** in the top bar of the files finds a file of the workspace by its name or path, with the request and the order of the desktop ([Tools](tools.md), rule 9).\
  A press on a file opens it in the editor, and Back from the editor goes to the folder of the file.\
  The query takes the text of the input only after the IME commits it, so a Korean syllable counts only when it is whole.\
  A keyboard that keeps a whole word in one composition, such as the Korean layout of Gboard, runs the query when it commits the word: at a space, at Search, or when the focus leaves the input.\
  With more than one worktree, one control limits the list to one worktree, and the list of all the worktrees shows the worktree of each file.\
  A new text replaces the list of the text before, which the PC stops.\
  Back closes Quick Open, and a list that comes after Back opens nothing.\
  The input and the control keep their places, and the state of the list shows in the list.
- **Search** in the top bar of the files finds a text in the files of the workspace, read-only, with the requests and the pages of the Search view of the desktop ([Tools](tools.md#search), rule 1).\
  It has **Match case**, **Match whole word** and **Use regular expression**, and the worktree control of Quick Open, but no replacement and no filters of files.\
  A search of a large workspace takes the processor of the PC for seconds, so a search starts on the submit of the form of the input, and not while the user types.\
  The submit comes from Enter or from the Search key of the soft keyboard, as on the desktop (the implicit submission of HTML), and each submit searches again.\
  A submit during a composition, such as from the Search key of Gboard, which comes before the end of the composition, waits for that end, and searches the committed word once.\
  An Enter that only ends a composition, as on a desktop, gives no submit and does not search.\
  After a search, a toggle or the worktree control runs the query again.\
  The matches of each file come under its name as each page comes, and a status of one height tells the state, so the matches do not move.\
  A press on a match opens the file at the line and the column of the match, in the middle of the editor, without the focus, so the soft keyboard stays closed.\
  Back from that file goes to the matches as they were, and Back from the matches goes to the files.\
  A new search, Back and the end of the view stop the search on the PC at once, also while a page is on its way, and no later worktree starts.\
  While the PC cannot be reached, the matches so far stay, and the search starts again when the PC comes back.
- The files and **Changes** show the git status of each file with the mark and the color of the desktop Explorer.\
  A screen reader hears the status after the name, such as "modified", or "contains modified files" for a folder.\
  **Changes** in the top bar lists the changed files of each worktree, without the ignored files.\
  The first lists of all the worktrees show together, after the last of them comes, so that no list moves the sections below it.\
  A worktree whose list fails shows the failure in its section.\
  Changes watches each worktree, a diff watches only the worktree of its file, and the files watch the worktree of their folder.\
  When the view changes, only the watches that the new view does not use stop.\
  A folder that git reports as a whole, such as an untracked folder, opens in the files.
- A changed file opens its changes since `HEAD` in one read-only column, as the unified diff of the desktop: the lines of `HEAD` that the file no longer has come above the lines that replace them.\
  The column has the line numbers of the file and collapses the unchanged lines far from a change.\
  Long lines scroll sideways.\
  The phone shows a diff of at most 20,000 lines and 2,000,000 characters for its two texts together.\
  The diff makes a small chunk of each group of changed lines, as on the desktop ([Design](../conventions/design.md), "Editor", rule 5).\
  The editor draws all the removed lines of a chunk when a part of the chunk is in sight, so the phone also shows at most 2,000 removed lines.\
  A larger diff shows a message with its size, and stays on the PC.
- The app core sends the PC only the requests of these views (`pc_requests.rs`), such as `search.files`, `search.text`, `search.more`, `search.cancel`, `git.status` and `git.show`.\
  It refuses `search.replace` and each request that changes git.\
  The phone has no folder picker, so it also refuses `folder.browse` and a `workspace.open` with `approve` or `pickedFolderVersion`: a phone never shares a folder of the PC.\
  This list only keeps the views simple; the PC checks the grant of the device for each request ([Engine connections](peers.md#how-the-engine-checks-permissions)).
- **Save** saves the text that the keyboard has delivered: the press on it takes the focus from the editor, which ends an open IME composition before the click.
- Keep unsaved text and its base version in a [local backup](workspaces.md#workspace-backups) for the PC and workspace.\
  Start a backup 400 ms after the first edit and request a flush when the app goes into the background.\
  Finish pending writes before leaving a workspace.\
  An abrupt stop can lose edits since the last completed backup.
- The backup never loses a draft.\
  The app reads each draft of the backup on its own, opens the workspace with the drafts that it can read, and writes each entry that it cannot read back unchanged.\
  It never writes over a backup that it cannot read as a whole, such as one of another version of the app; the edits then stay only in memory.\
  The top of the workspace says so in a note.
- If the PC file changes, keep the draft and block the conflicting save.\
  The owner can copy the draft before discarding it.\
  A successful save MUST retain edits made during the request.

## Markdown preview

**Preview** and **Edit** switch views of the same open Markdown file.\
The preview reads the draft when one exists and the text from the PC otherwise.\
It MUST NOT request the file again, save the draft or change its base version.\
The two clients share the Markdown worker, the renderer and the block worker of the [formulas](../conventions/design.md#formulas) and the [diagrams](../conventions/design.md#diagrams) in `src/shared/markdown/`.\
Tables, code blocks and wide formulas scroll horizontally inside the preview.

- A local image shows its alternative text or its path, also when raw HTML gives it.\
  The phone MUST NOT request local or remote images.
- A heading or footnote link moves within the preview.\
  The engine finds the path of a file link ([Paths of links](files.md#paths-of-links)): a file of an open worktree opens in the editor, and a folder shows in the Explorer.\
  A path outside the open worktrees does not open, and a line above the preview tells the reason.
- A web link opens a confirmation sheet over the preview.\
  Show the host and the full URL before the user selects **Open link**.\
  The app core MUST accept only HTTP and HTTPS URLs with a host and without credentials.\
  It passes its serialization to Android, which MUST match the scheme and host before it sends a browsable intent.\
  **Cancel** and Back close the sheet without opening the link.

## Text size

The terminals and the text views zoom their text with a pinch, with **Text size** or in [Settings](#settings).\
The text views are the editor, the Markdown preview and the read-only diff.\
The app has no image viewer: a copy of an image opens in another app, which zooms it, and a preview shows no image ([Markdown preview](#markdown-preview)).

- A pinch of two fingers changes the font size, as Termux does.\
  Each time the distance of the fingers becomes more than 1.1 times or less than 0.9 times the distance at the last step, the font size changes by one pixel, in the range of the desktop zoom ([Zoom](terminals.md#zoom), rule 5).\
  Termux multiplies the scales of the gesture and starts again from 1 after each step (`TerminalView` and `TermuxTerminalViewClient.onScale`), but its step comes from its own preferences.\
  A pinch MUST NOT scroll the view or count as a tap.\
  From the second finger until the last finger lifts, no other listener of the view gets the moves of the fingers, and the browser does not scroll for them.\
  So xterm.js does not scroll a terminal, and does not send the arrow keys or the wheel reports of a scroll to the program.\
  The fingers that touch and lift still go to the view, and xterm.js tracks each touch from its start to its end.\
  The text views take `touch-action: pan-x pan-y`, so one finger scrolls them and the WebView never zooms the page.
- **Text size** gives the pinch an alternative with one pointer (WCAG 2.2 SC 2.5.1).\
  It shows **Zoom out**, the font size as **Reset zoom**, and **Zoom in** in the bar at the bottom of the view.\
  In a terminal and in a diff, **Text size** is in the top bar.\
  In a terminal, these controls take the place of the keys, in a bar of the same height, so no control moves and the terminal keeps its size.\
  The key bar needs 384 pixels for its eight keys, and three more buttons in the top bar would leave no room for the title at a width of 320 pixels.\
  In a text view, the bar comes at the bottom only after that press, so the top line of the text stays in its place.\
  Each control has a target of 48 by 48 pixels or more.\
  A press of a pointer on **Text size** or on a control of the bar keeps the focus where it is, so the soft keyboard stays open, and Tab still reaches them.\
  When the bar closes with the focus in it, the focus goes to the control that showed the bar, not to the page.
- The top bar of the editor has at most three actions after the title: **Preview** or **Edit** for a Markdown file, **More options** and **Save**.\
  In a window narrower than a common phone, 360 CSS pixels (the token `--vv-phone-min-w`), **Preview** or **Edit** is the first action of **More options** instead, so that the name of the file and **Unsaved changes** stay readable at a width of 320 pixels.\
  The width alone decides the place, so the top bar does not change while the width stays the same.\
  **More options** lists **Text size** and, with a draft, **Discard changes**, which still asks before it discards.\
  **Text size** in the list shows its state with the color of a selection and a check mark, not with a color alone.\
  The list shows under the button, over the view, so nothing moves.\
  A press of a pointer on the button or an action keeps the focus in the editor; Tab reaches the list after the button.\
  An action closes the list, and so do a press outside, Escape, Back and a focus that leaves the list; Back then leaves the file only at the next press.\
  **Save** keeps its width while the file saves, so the title does not move for **Saving…**.
- The device keeps two sizes, as the steps of one pixel from the default size of each view, in the storage of the WebView, as it keeps the dismissed update notice.\
  `vvorkflow.terminal.zoom` is the size of all the terminals, from the token `--vv-terminal-font-size`.\
  `vvorkflow.text.zoom` is the size of all the text views, from the large text of the theme, `--vv-text-lg`.\
  A view that opens later or after a restart takes its size, and each view that shows the same size follows a change at once.\
  **Reset zoom** goes back to the default size and removes the saved steps.
- A new font size of a terminal fits the grid again and sends `session.resize` once, as a rotation does, so it also changes the size of the shared session on the PC.\
  The zoom also works while the PC cannot be reached: the size request fails, and the next attachment sends the new grid, because the restored screen no longer fits.
- The editor and the diff take the new size through the font variables of the editor theme, with the line height as a ratio, 1.5 as for the large text, so the lines never overlap (WCAG 2.2 SC 1.4.4), and then measure their lines again.\
  CodeMirror keeps the line at the top in its place, also in a diff or a read-only file that has the focus.\
  An editor that the preview hid goes back to the line at its top when it shows again, also after a new size.\
  While an editor that the user can change has the focus, a caret that was in view stays in view when the bar shows or the text grows (WCAG 2.2 SC 2.4.11).\
  A caret out of view stays out of view, so the text does not jump to it.\
  A new size scrolls the text for two frames, so a check of the caret in them waits:
  the last check counts when they end, and a new size before then drops it.
  A check that reads a size before the editor takes it does not count, because the text moved under the caret, not the user.
  A scroll of the user in those frames is not lost, and quick sizes, as the steps of a pinch, keep a caret in view.
- The headings of the Markdown preview have sizes of their own, so the preview multiplies each type size of the theme by the new size over the default size, and its line heights become ratios of the font sizes.\
  The spaces, the images and the targets keep their sizes, and the lines wrap again at the width of the preview.\
  The preview does not use CSS `zoom`, which would also scale the targets and the spaces, and which the WebViews before Chromium 128 place wrongly.\
  The block at the top of the preview stays at the top: the preview keeps it in its place itself, the same way in each browser.
- `apps/desktop/tests/android-zoom.test.ts` checks the steps of a pinch, their range, the saved sizes, and the checks of the caret around a new size, also through the steps of a pinch.\
  `apps/desktop/e2e/android.spec.ts` checks the controls, their targets, the focus, the places of the bars, the one size request of a terminal, the same size in the three text views, the line heights, the top line, the caret after a scroll while the text settles and through quick sizes, **More options**, and the saved sizes.

## Terminals and recovery

- Show the sessions of the current workspace only.\
  Track session ends from before the open request and show the remaining sessions when **Terminal** opens.\
  Read the list again on entry for sessions that started on the PC.\
  A denied list on a read-only phone MUST NOT show an error or offer **Retry**.\
  A temporary failure of the list MUST keep Files available.\
  Start new sessions in the selected worktree on the PC.\
  When the workspace no longer has the selected worktree, a new session starts in its first worktree.\
  Prefer an available shell from the project, then from the workspace, then the default PC shell.\
  Neither settings file can start an agent launcher or a plugin installer.\
  A PC session that ends MUST disappear from the list without polling.\
  Reuse the desktop terminal renderer, ordered input, screen snapshots and acknowledgments.\
  The top bar of a terminal shows the title that its program sets, as a terminal tab of the desktop does ([Terminals](terminals.md)).
- The phone and the PC share [one session size](terminals.md#attach-output-and-input).\
  Typing on the phone fits the session to the phone.\
  When the user returns to the PC window or uses its terminal again, the session fits the PC.
- The soft keyboard of a phone sends text and IME compositions with the key code 229, not the keys of a hardware keyboard.\
  So the terminal takes no keyboard mode of Windows Terminal, neither the win32 input records nor the Kitty keyboard protocol, also for a session of a PC on Windows ([Keys on Windows](terminals.md#keys-on-windows)).\
  The page gives the terminal its keyboard mode, and the terminal does not read the system from the folder of the session.
- The keys of the toolbar (Esc, Tab, Ctrl+C, the arrows and Enter) go through the input of the terminal after the IME ends the syllable that it composes, so the program gets the syllable once, before `\r`, `\t` or `\x03`.\
  A press on the toolbar does not end the composition of a soft keyboard such as Gboard: without more, the key goes first, and the keyboard commits the syllable at its next key.\
  So the terminal moves the focus out of its input and back, the browser ends the composition and the syllable goes once, and the keyboard starts the next syllable with no composition.\
  The program gets no focus report of this cycle.\
  The terminal gives the page this input as a narrow handle; the page does not write to the session directly.
- **Clear terminal** in the top bar of a terminal clears it as on the desktop ([Clear terminal](terminals.md#clear-terminal)): the app core lets `session.clear` go to the PC (`pc_requests.rs`).\
  It is off while the PC cannot be reached, while **End terminal** asks, and after the session ends.
- A tap on a web address in the output opens the confirmation sheet of the web links of a Markdown preview ([Links](terminals.md#links), rule 14).\
  The tap does not give the focus to the terminal, so the soft keyboard does not open behind the sheet.\
  A tap elsewhere on the terminal MUST focus its input in the same gesture to open the soft keyboard.\
  Back can hide the keyboard while the input keeps the focus.\
  `MainActivity` MUST tell the page only when the IME closes.\
  The focused terminal then sets `inputmode="none"` so the WebView cannot reopen the keyboard at the end of a scroll.\
  `MainActivity` MUST ignore a temporary loss of the IME inset, for example while the IME opens or until the next layout after a rotation or a change in window size.\
  When the user switches inputs, the last frame of the opening animation can show the IME while the layout still reports it as hidden.\
  For an animation that starts with the IME hidden, `MainActivity` MUST confirm a dismissal in both the layout and the last frame.\
  Back can cancel a request to open the IME before Android reports an inset or starts an animation.\
  In that case the activity receives no dismissal to report and a scroll can open the keyboard again.\
  A tap for typing or **Resume input** restores the normal input mode before it focuses the terminal.\
  For the tap limit, `MainActivity` gives the page the touch slop of Android in CSS pixels.\
  On a WebView without document start scripts, the page uses 8 CSS pixels.\
  A mouse or a hardware keyboard keeps the modifier of rule 1.
- A pinch or **Text size** zooms a terminal, and the device keeps its font size ([Text size](#text-size)).
- Back detaches the view.\
  Only a confirmed **End terminal** request from this view stops a shell.\
  Closing the app or switching workspaces MUST NOT end a session.
- A transient notice MUST NOT move interactive content or resize a terminal.\
  Use an overlay above the bottom controls and the soft keyboard, a reserved slot, or a stable footer inside the scroll area.
- Open the pinned connection again when the app comes back to the front or the network comes back.\
  After `connection.closed`, the one recovery of the web UI probes the PC with `hello` ([Protocol](protocol.md#protocol), rule 14).\
  While the PC cannot be reached, the page shows only **Reconnecting…**, and keeps the draft.\
  When a probe reaches the PC, the page attaches the terminal again, restores the file watches and the workspace, takes the permissions of the answer, and reads the lists and the files again, with no action of the user.\
  A probe that the PC refuses, for example after it revoked the trust of the device or after an update of one side to another protocol, shows its failure with **Retry**, which opens the connection again.\
  A refused connection ends the probes until **Retry**, and the page restores nothing.\
  When the user leaves the PC after such a refusal, the screen of the PCs shows it, with the [update notice](#update-notice) of a PC of another protocol.\
  **Reconnecting…** and that failure show over the page, above the bar of the workspace and the soft keyboard, so they never move the page or change the size of a terminal.\
  The terminal keeps the soft keyboard open and discards offline input, including an unfinished composition.\
  On a new attachment, the terminal MUST NOT request the same grid size again if the restored screen already fits.\
  The client MUST NOT replay a file write or terminal input after a disconnect.

## Checks

CI runs the Android job in the full suite and for each change that reaches the Android app ([CI selection](../conventions/git.md#ci-selection)).\
The job runs clippy on the app core for ARM64 Android and builds the debug APK for ARM64 devices.\
It then builds a debug APK for x86_64, starts an emulator of Android 17 (API 37.2) with KVM on the Linux runner, and runs `apps/desktop/e2e-app/android.test.ts` there with a disposable loopback PC engine.\
The check opens the licenses in [Settings](#settings) from both screens and checks the focus after each Back.\
It changes the size of the display with a draft and with a live terminal.\
It sends stylus and mouse input and saves a file with Ctrl+S.\
It restarts the app and resets its preferences with a draft and a terminal on that connection.\
The emulator uses the image for automated tests (`aosp_atd`), because SurfaceFlinger of the images with the Google APIs restarts again and again in emulator 37.3 on the runner.\
With `VVORKFLOW_ANDROID_RELEASE_CHECK=1`, the check also calls `check_release` and requires a tag or none, which tests the HTTPS path of the app core on Android.\
CI does not set the variable, so its result does not depend on GitHub.\
The check on an emulator before a release and the check on a phone set it.
