# Headless engine on Linux

The engine can run on a Linux computer without the desktop app.\
You then open its files and terminals from the app on another computer or from [Android](android.md).

Each [release](https://github.com/vulpes-facility/vvorkflow/releases/latest) includes a standalone server for x64 and ARM64 Linux.\
Use the server from the same release as the desktop app.

## Get the server

Set `version` to its release number without the `v`.\
Check the [engine signatures](../conventions/release.md#linux-engine-packages) before installation.

- For a user installation, extract `vvorkflow-server_<version>_linux-x64.tar.gz` or `vvorkflow-server_<version>_linux-arm64.tar.gz` in an empty folder.\
  Use its `vvorkflow-server` in the [service steps](#run-the-engine-as-a-user-service) below.
- For Debian, download both `vvorkflow-server-<version>_<version>_<arch>.deb` and `vvorkflow-server_<version>_<arch>.deb`.\
  Use `amd64` or `arm64`.\
  In the folder of the two files, install both explicitly.

```sh
arch=$(dpkg --print-architecture)
sudo apt install "./vvorkflow-server-${version}_${version}_$arch.deb" "./vvorkflow-server_${version}_$arch.deb"
sudo apt-mark manual "vvorkflow-server-$version"
```

The metapackage depends on the exact versioned package.\
Keep each earlier package marked as manually installed until its last terminal ends and its unit exits.\
Only then can you remove that earlier package.\
The packages leave the service stopped on first installation.\
The desktop package keeps its own server in `/usr/bin`.

## Run the engine as a user service

To keep the engine running without a desktop or a remote connection, use the [Linux service](../architecture/engine.md#linux-user-service).\
Run it as the user who owns the projects.\
Use the same `VVORKFLOW_ROOT`, home, configuration and runtime folders in each shell as the service.\
If this release already runs in the foreground, close it first.\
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

Both installations link `~/.local/bin/vvorkflow-server` to the server of the new service when it is ready.\
If an unrelated file or link already has that name, the installer keeps it and reports the conflict.\
Move it before you repeat the installation.\
If the installer reports that `~/.local/bin` is missing from `PATH` or that another server comes first, run this line and add it to your shell profile.

```sh
export PATH="$HOME/.local/bin:$PATH"
```

Run `vvorkflow-server service status` to check the service.\
Keep the earlier binary while its unit has sessions.\
The service uses the saved listener settings.\
To allow the first connection, [turn on remote connections and pair the device](#connect-another-device).

Check **Linger** in the status report.\
If it is off, run `loginctl enable-linger` to start the user manager at boot and keep it after logout.\
If the system refuses, ask an administrator to enable it for your account.\
If the status is unknown, check your login session and user bus.\
For logs, use `journalctl --user -u "vvorkflow-engine@$version.service"`.

To remove automatic startup and stop this instance, close its terminals and run `vvorkflow-server service uninstall`.\
This removes the command link only if it still points to this release.\
The command keeps the binary, shared unit template, settings, projects and paired devices.

## Run the engine in the foreground

You can also run the engine without a service.\
For the Debian packages, use the full path `/usr/lib/vvorkflow/<version>/vvorkflow-server`.\
Use the desktop settings path to let the engine manage connections.\
Leave `VVORKFLOW_DIRECT_ADDR`, `VVORKFLOW_REMOTE_PORT` and `VVORKFLOW_TOKEN` unset.

```sh
config="${XDG_CONFIG_HOME:-$HOME/.config}/io.github.vulpes-facility.vvorkflow"
vvorkflow-server --app-settings "$config/settings.json"
```

## Connect another device

Run these commands in a terminal on the computer of the engine.\
They do not start an engine.\
Use the full program name.\
The `vv` command in agent terminals is for Pager.

First, run `vvorkflow-server remote status`.\
The command finds the primary engine of this profile and shows its release, protocol, saved address and active listener.\
If it cannot find a compatible primary, check that your shell has the same projects root, configuration folder and runtime folder as the engine.\
Also use the CLI from the same release.

1. Run `vvorkflow-server remote on` and select an address on your [private network](remote-engines.md#protect-the-network).\
   To specify the address and port directly, use `vvorkflow-server remote on --address 100.64.0.2:7879` with your own IP address.
2. Run `vvorkflow-server pair allow` and start pairing on the other device within two minutes.\
   To start pairing from this computer instead, run `vvorkflow-server pair connect build-box wss://build-box:7879` with the name and address of the other computer.
3. Compare all eight digits on both devices.\
   Confirm the match and select the permissions on each device within 90 seconds.\
   You MUST confirm the code in an interactive terminal.\
   Terminal access lets the other device run commands as your OS user, so it can also read and change files outside the shared projects.

To specify the local permissions in advance, add a [preset](remote-engines.md#permissions) such as `--preset work` to either pairing command.\
You can also list the exact permissions with `--grant files.read,terminal` or select none with `--grant none`.\
If you supply both options, `--grant` replaces the preset in either order.\
Check the displayed permissions before confirming.

Run `vvorkflow-server remote off` to disconnect peers and stop the listener.\
The engine keeps the saved address and pairings.

### Manage the paired devices

Use `vvorkflow-server devices list` to find the device ID.

- Run `vvorkflow-server devices address ID build-box:7879` to change the address that this engine uses for the paired computer.\
  Specify a host name that resolves now or an IP address, followed by the port.\
  The certificate and permissions stay the same.
- Use `vvorkflow-server devices grant ID files.read` to replace all its local [permissions](remote-engines.md#permissions).\
  Use `none` for a paired computer that needs no access to this computer.\
  A mobile client needs `files.read` and can also have `files.write` and `terminal`.
- Use `vvorkflow-server devices forget ID` to remove the device.

### Manage workspace visibility

Run `vvorkflow-server workspaces` with the same login account and projects root as the running engine.\
Each row gives the [sharing status](remote-engines.md#shared-workspaces) (**Shared**, **Hidden** or **Not shared**), name and workspace key.\
Use the full key from the last column as one argument.\
For example, set `key` to that value and run the command for the change you want.

- `vvorkflow-server workspaces hide "$key"` hides the workspace from other devices and ends their current connections.
- `vvorkflow-server workspaces show "$key"` removes the workspace from the hidden list.\
  Its sharing status depends on its location and previous approval.
- `vvorkflow-server workspaces share "$key"` approves the current projects of a recent workspace.\
  If the workspace is hidden, use `show` to remove the hide.

If the hidden list is missing after initialization or cannot be read, the engine hides all workspaces and reports the problem.\
Use `vvorkflow-server workspaces reset` only to replace an unreadable list with an empty one.\
Previously hidden workspaces can become visible again.\
Confirm in a terminal or use `workspaces reset --yes` to confirm without a prompt.\
A readable list stays intact.

## Update the service

Use the same login account and projects root as the service.

```sh
vvorkflow-server update check
vvorkflow-server update apply
```

The first command checks the signed release and compares its protocol range with each running engine.\
It does not change the installation.\
The second command installs the release and switches the service after its readiness checks.\
Live terminals stay on the earlier engine until they end.\
Keep its files in place.\
After the switch, `vvorkflow-server` points to the new release.\
Use the matching desktop release.

For Debian, the second command first saves both verified packages and prints the installation commands.\
Review and run those commands, then repeat `vvorkflow-server update apply` as your login user.\
The updater never runs `sudo`.

If an update stops, check the service status and journal.\
Repeat `update apply` with the same account, projects root and installation format to resume the signed release.

When the connected remote engine is older than the app, the status bar of the app shows an up arrow in the place of the engine icon.\
To copy the Linux commands, select **Server update available** in the section of that engine in **Workspaces**, or in its row in **Settings > Engine**.\
The app does not run them on the server.

### Update automatically

Automatic updates are off until you turn them on.\
They need a service that you installed from the `tar.gz` archive.\
Debian packages require the manual steps above.\
Use the login account and projects root of that service.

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
This does not stop the engine.

The updater keeps the earlier release folders.\
Before you remove an old user archive, check that its service has stopped and no session uses it.\
Keep the selected release and all files of a pending switch.
