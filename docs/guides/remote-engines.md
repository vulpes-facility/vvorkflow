# Connect to other computers

The app can use an engine on another computer.\
Pair the two computers to use the files and terminals of the other computer or to exchange [Pager](pager.md#pager-between-engines) messages.\
For a Linux computer without a desktop, install the [headless engine](linux-engine.md) first.\
For a phone or tablet, see [Android](android.md).

Use the same release on both computers.\
The app and the remote engine MUST use the same protocol version.

## Protect the network

The engine opens no network listener by default.\
The owner controls which devices can reach the engine.\
For connections between computers, we recommend a private [WireGuard](https://www.wireguard.com/) network such as [Tailscale](https://tailscale.com/docs/concepts/what-is-tailscale).\
Limit access to the intended devices and ports with firewall rules or [Tailscale grants](https://tailscale.com/docs/features/access-control/grants).\
The app does not change your firewall rules.\
On a home network, check the router's inbound rules, port forwards and IPv6 firewall.\
[NAT alone does not guarantee isolation](https://www.rfc-editor.org/rfc/rfc4864.html#section-2.2).

## Pair two computers

On both computers, open **Settings > Engine**.

1. Turn on **Remote connections** on each computer.\
   Check the local IP address and port of that computer and select **Turn on**.\
   The dialog shows the last saved address if there is one.\
   For Tailscale, select the address of this computer on your private network.\
   Select **Custom address…** to enter a different port.
2. On either computer, select **Allow pairing**.\
   The engine waits up to two minutes for a new device.\
   On the other computer, select **Pair a device**, enter a name and the displayed address, such as `wss://100.64.0.2:7879`, and select **Pair**.\
   You can also enter a host name of the computer instead of its IP, such as `wss://build-box:7879` or a Tailscale MagicDNS name.\
   The app finds the IP of the name again at each connection.
3. Compare all eight digits on both computers.\
   If the codes differ or you did not start the request, select **Reject**.\
   On each computer, select what to share from that computer.\
   All permissions start off.\
   You can select a [preset](#permissions) and then edit the checkboxes.\
   Terminal access lets the other device run commands with your OS account, so it can also read and change files outside the shared projects.
4. If the codes match, select **Codes match** on each computer within 90 seconds.

For Pager, select **Pager** on both computers and keep the local workspaces open.\
To use a remote workspace, give the other device file and terminal access on its host.

## Open a remote workspace

Open **Workspaces** in the activity bar, or select the engine name in the status bar.\
The view has a section for each engine.\
Select a workspace of the other engine, or select **Open folder** in the header of its section.\
Only the current window moves to that engine.

## Manage the connections

**Settings > Engine** lists the engines and the paired devices.

- **In use** identifies the engine of this window.
- **Refresh connections** checks the Pager status.\
  **Pager idle** means that no local agent has registered.\
  Older engines can show **Pager status unavailable**.
- Use **Manage permissions** to change what this computer shares.
- Use **Change address** to give a paired device a host name or a new IP on this computer.
- Use **Forget device** to remove the local pairing and revoke its access.

If the saved address is busy or unavailable, **Remote connections** stays on.\
The engine retries automatically.\
You can also select **Edit address** to choose a different address.\
An older release that cannot hand over the port keeps it until its last terminal ends.

Turning off **Remote connections** cancels retries and stops incoming and outgoing traffic on this computer.\
The app keeps the paired devices and terminal sessions.\
Turning it back on lets an open window reconnect.

On macOS, vvorkflow reads saved connection credentials from Keychain without opening a dialog at startup.\
If **Settings > Engine** shows **Credential unavailable**, select **Retry access** for that connection.\
If macOS asks, you can choose **Always Allow** for this app.

## Permissions

In **Settings > Engine**, a preset replaces the selection in the pairing form or **Manage permissions**.\
You can still change each checkbox before you confirm or save.

| Preset         | CLI option       | What the other computer can do                                            |
| -------------- | ---------------- | ------------------------------------------------------------------------- |
| **Full**       | `--preset full`  | Use Pager, read and change files, run terminals and administer the engine |
| **Work**       | `--preset work`  | Use Pager, read and change files and run terminals                        |
| **Read only**  | `--preset read`  | Use Pager and read files                                                  |
| **Pager only** | `--preset pager` | Use Pager                                                                 |

For example, run `vvorkflow-server pair allow --preset read` to share files and Pager with another computer.\
For an Android client, the PC offers only **Work** and **Read only**.\
Neither gives the phone Pager or administration access.\
The CLI refuses `full` and `pager` for these clients.

Each permission is independent and applies to that device across workspaces.

| Permission    | Operations                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------- |
| `mail`        | Exchange registered runs, messages and receipts between engines.                                                    |
| `files.read`  | Open projects and workspaces, read files, search, watch changes and inspect Git history and diffs.                  |
| `files.write` | Create projects, modify files, apply Git changes and save workspace state.                                          |
| `terminal`    | List profiles and agent programs, start a shell, attach to existing sessions, send input, resize and stop sessions. |
| `admin`       | Read and clear the Pager history, and shut down the engine.                                                         |

For file editing, grant both `files.read` and `files.write`.\
To [paste an image in a remote terminal](terminals.md#paste-into-a-remote-terminal), grant both `terminal` and `files.write`.\
A paste of text needs only `terminal` for the input.

The engine runs terminal commands with the OS user and groups of the engine process.\
A device with `terminal` can use the shell to access files and local services available to that account, even outside the projects root.\
Grant this permission only to devices you trust with the account.\
vvorkflow never requests elevated privileges and never stores an administrator password.\
If you need elevated privileges, run the command yourself in a terminal.\
The OS controls that operation.

## Shared workspaces

A device with file access sees the projects root of this computer and each workspace outside it that you opened on this computer.\
It can read each file in a shared project, and a device with write access can change it.\
Keep your home folder, configuration folders and the folders of the engine state out of the workspaces that you share.

- Opening a workspace from the Welcome tab, the **File** menu or the command line shares it, with the projects that it shows then.
- A workspace in the projects root is always visible, but its projects outside the projects root are shared only when you open it so.
- The workspace that the app reopens at its start is not shared by that reopen.
- A device with terminal access can open another folder of this computer.\
  This shares the folder with each device that has file access.

A workspace stops being shared when you forget it, when it leaves the recent workspaces, or when another program changes its file.\
Open it again to share it again.

**Settings > Engine > Shared workspaces** shows how many recent workspaces of this computer are **Shared**, **Hidden** or **Not shared**.\
**Manage…** there lists each one with **Hide**, **Show** or **Share**, and the menu of a workspace in the Workspaces view has the same action.\
On Linux, you can also use the [terminal commands](linux-engine.md#manage-workspace-visibility).

A hidden workspace is hidden from each other device, also in the projects root, and a hide ends their connections at once.\
Each projects root keeps its own list of hidden workspaces.\
Only the engine that handles new connections changes it: when a newer engine took over, use the app of that engine.

The engine checks the volume of a shared workspace and each entry that a remote device opens, including mounts inside a shared folder.\
If the check fails, the engine refuses access.\
Local access is unchanged.

- Windows and macOS refuse network volumes.
- Linux refuses NFS, CIFS, SMB, SMB2, 9p (including Windows drives in WSL), Ceph and AFS.\
  Linux reports the same file system type for local and remote FUSE mounts.\
  The engine allows FUSE, so keep mounts such as SSHFS and rclone outside shared folders.

## Connect with device certificates

[Pairing](#pair-two-computers) exchanges the certificates of the two computers for you.\
In this manual procedure, you copy them and edit the list of trusted devices yourself.\
Use the same OS account for setup and for the engine.\
Keep the configuration folder outside the projects root.

1. On the engine computer, run `vvorkflow-server device`.\
   From a source checkout, run `cargo run --locked -p vvorkflow-server -- device`.\
   This prints the public certificate, its SHA-256 fingerprint and the path to `trusted.json`.
2. On the app computer, turn on **Remote connections** in **Settings > Engine** and select **Advanced > Device certificate**.\
   Enter a name and an address such as `wss://build-box:7879`, `wss://100.64.0.2:7879` or `wss://[fd7a:115c:a1e0::1]:7879`.\
   Select **Show this computer’s certificate**.\
   Copy the public certificate from each computer to the other through a trusted channel.\
   Verify both values before accepting them.\
   Never copy `device.json`.
3. On the engine computer, create the indicated `trusted.json` file in UTF-8.\
   Replace the placeholder below with the app computer's certificate on one line.\
   This example grants Pager only.

   ```json
   [
     {
       "certificate": "<app computer public certificate>",
       "permissions": ["mail"]
     }
   ]
   ```

4. Start the engine with its own IP address and port.\
   The engine listens on an IP address, never on a name.\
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
   For Pager only, keep the app on the local engine.\
   For a remote workbench, grant the [permissions](#permissions) and [open a remote workspace](#open-a-remote-workspace).

The engine checks the certificate of the connecting device.

To revoke a device, remove its entry from `trusted.json` and save the file.\
Use `[]` to revoke every device.\
The engine watches the directory for changes and closes connections that lost their grant.\
A missing or invalid list disables incoming direct access.\
Revocation does not undo commands or end running sessions.\
If the engine address changes, register the new address with the same certificate.\
If a certificate changes, verify the replacement before you grant access again.

## Connect through a local forward

A loopback forward with a bearer token grants full owner access.\
Use a trusted local port with encrypted forwarding between computers.\
Do not expose this port to the Internet.

Run these commands on the remote machine, in a [source checkout](../development.md).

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

In the app, open **Settings > Engine** and select **Advanced > Local forward**.\
Enter the engine name, the address `127.0.0.1:7878` and the token, then select **Add**.\
The app keeps the token in the credential store of your computer.
