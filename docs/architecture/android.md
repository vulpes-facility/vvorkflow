# Android client

[Architecture](../architecture.md) / [M36](../roadmap.md#m36-android) / [Build and connect](../../README.md#android-preview)

The Android app is a client of a PC engine.\
Use it to check a workspace, change a text file or use a running terminal on the PC.\
The PC owns all files and processes.

## Release APK

The `android:release` script in `apps/desktop` builds an APK for ARM64.\
Gradle reads the version name and code from the `tauri.properties` file that Tauri generates.\
A release build MUST have the [Android signing key](../conventions/release.md#android-signing-key) and its credentials.\
The debug app keeps its own key and the `.debug` application ID suffix.

Only the bundled Android view can call `open_release_page(tag)`.\
Omit the tag to open the [releases page](https://github.com/vulpes-facility/vvorkflow/releases).\
For a specific release, Rust and the Android plugin MUST accept only a tag with a lower-case `v` and three groups of ASCII digits separated by periods, such as `v0.16.0`.\
The plugin adds `/tag/<tag>` to the fixed address and sends `ACTION_VIEW` to Android.\
The WebView cannot supply a URL.

## PC preview

The macOS [preview build](../../README.md#android-preview) uses a separate Tauri identifier.\
The build command sets `VVORKFLOW_PC_PREVIEW` while compiling the app and the engine.\
The two programs use `vvorkflow-preview` for the engine runtime folder, pairing data, credential store service and default projects root.\
A release build ignores this flag.\
An explicit `VVORKFLOW_ROOT` still selects the projects root, including its workspace state.

## Connection

1. The Tauri app loads a mobile React entry in Android System WebView.\
   The native client uses the same protocol and certificate checks as the desktop app.\
   It MUST NOT start a local engine, listen for peers or expose Pager messages, administration or local OS commands.
2. Start [pairing](peers.md#desktop-access-and-pairing) on the PC.\
   The phone sends port zero to identify a client with no return route.\
   On [Android 17](https://developer.android.com/privacy-and-security/local-network-permission) the app requests nearby device access when the user connects to a private or link-local address.
3. Compare all eight digits and approve on both screens.\
   The PC MUST grant **Read files**.\
   The owner MAY also grant **Change files** and **Run terminals**.\
   Terminal access lets the peer run commands as the PC user, including commands that change files.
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

## Workspaces and files

- Show recent workspace files and folders on the PC and the projects under its projects root.\
  A workspace can have multiple projects and worktrees.\
  Use paths from the PC and the protocol's relative paths for entries.
- Watch an open worktree before reading its contents.\
  File changes invalidate the relevant queries.\
  A clean editor takes the new text and line endings.\
  An open IME composition is an unsaved edit, as in the [editor](../conventions/design.md#editor) of the desktop: a new text of the PC does not replace the content, which becomes a draft of the version it came from, and the conflict shows.\
  An edit MUST keep its original version until the PC accepts a save.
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

## Terminals and recovery

- Show the sessions of the current workspace only.\
  Start new sessions in the selected worktree on the PC.\
  When the workspace no longer has the selected worktree, a new session starts in its first worktree.\
  Prefer an available shell from the project, then from the workspace, then the default PC shell.\
  Neither settings file can start an agent launcher or a plugin installer.\
  A PC session that ends MUST disappear from the list without polling.\
  Reuse the desktop terminal renderer, ordered input, screen snapshots and acknowledgments.\
  The top bar of a terminal shows the title that its program sets, as a terminal tab of the desktop does ([Terminals](terminals.md)).
- Back detaches the view.\
  Only a confirmed **End terminal** request from this view stops a shell.\
  Closing the app or switching workspaces MUST NOT end a session.
- Open the pinned connection again when the app comes back to the front or the network comes back.\
  After `connection.closed`, the one recovery of the web UI probes the PC with `hello` ([Protocol](protocol.md#protocol), rule 14).\
  While the PC cannot be reached, the page shows only **Reconnecting…**, and keeps the draft.\
  When a probe reaches the PC, the page attaches the terminal again, restores the file watches and the workspace, takes the permissions of the answer, and reads the lists and the files again, with no action of the user.\
  A probe that the PC refuses, for example after it revoked the trust of the device, shows its failure with **Retry**, which opens the connection again.\
  The client MUST NOT replay a file write or terminal input after a disconnect.

## Checks

CI runs the Android job in the full suite and for each change that reaches the Android app ([CI selection](../conventions/git.md#ci-selection)).\
The job runs clippy on the app core for ARM64 Android and builds the debug APK for ARM64 devices.\
It then builds a debug APK for x86_64, starts an emulator of Android 17 (API 37.2) with KVM on the Linux runner, and runs `apps/desktop/e2e-app/android.test.ts` there with a disposable loopback PC engine.\
The emulator uses the image for automated tests (`aosp_atd`), because SurfaceFlinger of the images with the Google APIs restarts again and again in emulator 37.3 on the runner.
