# Engine connections

[Architecture](../architecture.md) / [Roadmap](../roadmap.md)

## Remote access

A headless engine on a remote machine is the same process, `vvorkflow-server`, with remote access on.\
The [owner](../core-values.md#decisions) controls network access.\
The owner can select [direct access](#direct-remote-access-m31) with a device certificate.\
For an existing token connection, the owner provides secure forwarding between the computers, for example through SSH.\
The app does not start or manage a tunnel.

```text
app core ──WSS with mutual TLS──► engine on a selected network interface
app core ──WebSocket──► 127.0.0.1:7878 ══secure forwarding══► 127.0.0.1:7878 of the remote machine ──► engine
```

### Remote engine

1. Remote access is off by default.\
   The loopback listener is on when the environment variable `VVORKFLOW_REMOTE_PORT` has a port from 1024 to 65535.\
   The engine then listens on `127.0.0.1` at that port, in addition to its local endpoint.\
   The direct listener has a separate setting.
2. The loopback listener needs the token in the environment variable `VVORKFLOW_TOKEN`: 32 to 256 characters, each a letter, a digit, `-`, or `_`.\
   For example, `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='` makes one.\
   When the port is not correct, or when the token is missing or not correct, the engine writes the message to stderr and stops with exit code 1.\
   Without the port, the engine does not read the token, and it never writes the token to its log.
3. An app client on the loopback listener sends the token in the WebSocket handshake, in the header `Authorization: Bearer <token>`.\
   The engine compares it in constant time.\
   When the header is missing or the token is different, the engine refuses the handshake with the HTTP status 401.\
   No app request, including `hello` or `shutdown`, can run before the check.\
   The separate [Pager path](mail.md#pager-between-engines) uses mutual authentication and accepts no app requests.
4. A remote client has the limits of a local client ([Engine process](engine.md#engine-process), rule 7), and the pools of the clients and of the mail connections are for all listeners.
5. A remote client can open and reach only the folders in the projects root, also after a symbolic link (`permissionDenied`).\
   For a path outside the projects root, also through a symbolic link, the answer is the same whether or not the path exists.\
   The engine tells that a path is missing only when the part of it that exists is in the projects root.\
   A local client can open each folder of its computer, as in VS Code.
6. With remote access on, the engine does not stop when no client is connected, because no app can start an engine on another machine: only `shutdown` stops it.

### Local administration

The [server CLI](../../README.md#manage-a-headless-engine-on-linux) and the desktop app use the same local access client.\
Only the primary of the selected profile can change the listener, pair devices or change permissions.\
The CLI checks the endpoint lock, primary status, profile header and `hello` release, protocol and projects root.\
It then requests the managed state from `/access/v1`.\
The profile key uses the canonical projects root, the path of `listener.json` beside the desktop settings and the build type, as in [Engine versions](engine.md#engine-versions).\
The first explicit bind can initialize the trust file. Restoring a listener MUST NOT replace saved grants.

Both pairing commands require terminal input and a terminal for the code.\
A permission list does not confirm the code.\
Rejection, end of input, interruption or timeout cancels the review.\
This check helps prevent accidental approval. A process of the same OS user can already use the local access endpoint.\
The agent command `vv` MUST refuse `device`, `devices`, `remote`, `pair`, `service` and `--service`.
The [Linux user service](engine.md#linux-user-service) shares the desktop listener settings and keeps both `trusted.json` and `routes.json` on removal.

### Connection manager

1. The **Engine** category of Settings lists the local engine and each remote engine that the user added with a name, an address, and a device certificate or token.
2. A direct address starts with `wss://` and contains a host and a port.\
   The host is a DNS name, such as `wss://build-box:7879`, an IPv4 address, such as `wss://100.64.0.2:7879`, or an IPv6 address in brackets, such as `wss://[fd7a:115c:a1e0::1]:7879`.\
   A short name, a Tailscale MagicDNS name, a full domain name, and a dynamic DNS name are all DNS names: the resolver of the operating system finds them, with its search domains and its hosts file.\
   A name MUST NOT end with a label that is a number, such as `10.1`, because some resolvers read it as an IPv4 address.\
   The app and the engine keep a name in lowercase and find its addresses again at each connection, so a new IP of the other computer does not need a new pairing.\
   The client tries each address of the answer, IPv6 and IPv4 in turn, and starts the next address 250 ms after the previous start, or 10 ms after it when an attempt failed, while the earlier attempts continue ([RFC 8305](https://www.rfc-editor.org/rfc/rfc8305.html)).\
   The client MUST NOT connect to an unspecified or multicast address or to port zero, in an answer, as a literal or in a saved route.\
   An IPv6 link-local address keeps its scope, such as `[fe80::1%7]:7879`.\
   The pinned device certificate identifies the other engine, not its address.\
   A token connection uses a port on the loopback interface of the app computer: `127.0.0.1`, `[::1]`, or `localhost`, with the port.\
   The app MUST check each saved address before it reads the token.\
   The client MUST reject a non-loopback address before it opens a plain WebSocket.
3. The app core keeps each token in the credential store of the system: the Keychain on macOS, the Credential Manager on Windows, and the Secret Service on Linux.\
   The web UI sends a token once, when the user adds the engine, and never gets it back.\
   On macOS, startup and mail synchronization MUST read saved credentials without a Keychain dialog.\
   The app core reuses validated credentials in memory until it exits, the user removes the connection or the user turns off remote connections.\
   The credential store can be slow or wait for the user.\
   So the app core MUST NOT hold the list of engines or the credentials in memory while it reads, writes or deletes a credential, and the list of the manager MUST NOT be read on the UI thread.\
   At start, the app core reads the credential of the first window on a thread of its own and opens that window after the read, so the thread that starts the app and runs its windows never waits for the store.\
   If a read fails, Settings shows **Retry access** for that connection.\
   A retry for mail MUST keep the current workspace on its engine.
4. The workbench shows one engine at a time.\
   Pairing a device MUST keep the current workbench active.\
   When the user confirms a switch, the app saves the workspace, checks the selected engine and reloads only that window.
5. The app does not start, stop, or replace a remote engine.\
   When the protocol version of a remote engine differs, the app shows the error, and the user updates the engine on that machine.
6. The manager reads the local engine version and outgoing mail connections from the private local access endpoint when it opens or the user requests a refresh.\
   The snapshot contains no credentials.\
   A link is connected after authentication and the first roster exchange, even if the remote roster is empty.\
   Older engines can omit the snapshot.\
   The manager MUST distinguish missing status from a disconnected link.

Status: done (M6): the remote engine in `crates/vvorkflow-server/src/remote.rs`, the remote client in `crates/vvorkflow-server/src/client.rs`, the engines and their tokens in `apps/desktop/src-tauri/src/engines.rs`, and the connection manager, which the engine in the status bar opens, in `apps/desktop/src/pages/workbench/ui/engines/`.\
CI checks the credential store of macOS, Windows, and Linux with gnome-keyring (`apps/desktop/src-tauri/src/engines.rs`), and a remote engine through a real SSH tunnel to the `sshd` of a Linux runner (`crates/vvorkflow-server/tests/ssh_tunnel.rs`).\
The `app` and `app-windows` jobs of CI check the connection manager in the real app on Linux and Windows: they add a remote engine with its token, pick it, and open its project and a terminal in the same window.

### Direct remote access (M31)

The owner SHOULD use a private WireGuard network such as Tailscale.\
A LAN behind a router is also an option.\
The owner controls routing, inbound firewall rules, NAT and IPv6 access.\
vvorkflow MUST NOT open router ports, change firewall rules or require a specific network provider.

1. Remote access MUST stay off by default.\
   The owner MUST explicitly select a listen address and port for direct connections.\
   The engine MUST NOT switch to a wildcard address if the selected interface disappears.
2. The app and the mail client MUST support direct WebSocket connections with mutual TLS.\
   The owner verifies the device identity once before granting access.\
   A changed address MUST NOT change the trusted identity.\
   A changed or revoked key MUST stop access until the owner approves a new key.\
   Store private keys in the OS credential store or a protected key file on a headless host.
3. The engine MUST enforce device permissions on each request.\
   Separate mail, file reads, file writes, terminal control and administration.\
   The `mail` permission alone MUST NOT allow file access, shell input or engine shutdown.\
   Terminal access can run commands with the OS user's permissions.\
   Revocation MUST close active connections and reject new ones.
4. Keep existing loopback connections during migration.\
   A direct connection MUST NOT fall back to a plain WebSocket or send an old bearer token to a new address.\
   Reconnect to the same engine without starting a replacement terminal or agent run.
5. Test the workbench and mail on macOS and Windows with no SSH service.\
   Cover unknown and revoked devices, a changed certificate, denied actions, network loss, terminal reattachment and mail retries.\
   Keep the existing SSH test as a compatibility check for external forwarding.

#### Desktop access and pairing

The desktop starts with **Remote connections** off.\
This switch controls incoming and outgoing workbench connections, pairing and mail together.\
The first use requires a specific local IP address and port.\
A listener address is always an IP address of this computer, never a name.\
The app keeps the preferred address when the switch is off.\
The engine reads an existing listener address as an enabled preference.\
Only the local native client uses the private `/access/v1` endpoint to configure its engine.\
The engine MUST bind the selected address before saving it in `listener.json` beside the app settings.\
If it cannot restore that address, local work MUST remain available.\
While the engine changes the direct listener, also while it waits for an earlier release, the local and loopback listeners MUST take new connections.\
The switch shows the saved choice, and the connection address shows only an active listener.\
If the address is busy or unavailable, the engine MUST keep the choice and retry with a delay of 1 to 15 seconds.\
It reads the preference again before each attempt.\
The owner can turn off the switch during the wait or select a different address.\
[Engine versions](engine.md#engine-versions) gives the rules for a port handover during an update.\
An explicit headless listener remains under the control of its operator.\
Turning off remote connections disconnects the peers, cancels pairing and restores the idle policy.\
An open remote workbench keeps its edits and pauses its transport.\
When connections resume, the workbench MUST restore file watches and terminal attachments without replaying writes.\
It MUST NOT end terminal sessions.

The owner opens a two-minute window for one incoming [pairing request](../../README.md#pair-two-computers).\
A pairing socket has a separate prefix and MUST NOT carry workbench or mail requests.\
Both devices exchange public certificates and prove possession with mutual TLS 1.3.\
The temporary pins only apply to this socket.\
A separate [TLS exporter](https://www.rfc-editor.org/rfc/rfc8446.html#section-7.5) binds the comparison to this connection.\
The initiator commits to a random nonce before the receiver supplies its nonce.\
Each side calculates the same eight digits locally.\
Both owners MUST compare and confirm the digits within 90 seconds.\
Each computer MUST select its own grants with no initial selection.\
The `VVP2` handshake sends the listening port over TLS.\
The receiving engine uses the source IP it observed on the connection for the return route.\
The initiator keeps the address that its owner entered, also a name, as its route to the receiver.\
The initiator connects from the IP of its listener, so it tries only the addresses of the same IP version.\
A device MUST NOT take a return route from an address that the other device sends.\
The owner can change the saved route of a paired device on this computer with **Change address** in Settings > Engine, to a host name or to another IP.\
A name MUST resolve when the owner saves it.\
`trusted.json` keeps an IP for each route, and `routes.json` beside it keeps the name, because an engine of an earlier version still reads `trusted.json` for its sessions and refuses unknown fields ([Engine versions](engine.md#engine-versions)).\
Each name in `routes.json` is bound to the device and to its exact IP in `trusted.json`, and it counts only while both match, so a failed or partial write never gives an old IP a new name.\
A save that keeps `trusted.json` as it is replaces `routes.json` in one atomic write, or in none when the names do not change.\
Any other save makes `trusted.json` its last write that can fail it.\
Before it, one write of `routes.json` puts each name of the new entries in force and keeps the names of the old entries.\
The save leaves this write out only when the names in force and the whole file are already these names, so a name that a stopped save or a failed cleanup left never meets the new trust file.\
After it, one more write drops the names that no entry uses any longer.\
That write cannot fail the save, because a name that no entry uses counts for nothing.\
So a save that fails leaves the old grants, and a save that succeeds has the new grants with their names.\
A `routes.json` that cannot be read is an error, never an empty list.\
Two paired devices MUST NOT have the same IP or the same route, also when a name resolves again to another IP.\
Each connection checks the pinned certificate, whatever the route.\
Both peers MUST confirm the code before either can save a new grant and return route.\
A failed exchange MUST roll back the new pairing on the side that detected the failure.\
A grant stays unconfirmed until the other engine confirms that it saved its own grant.\
The device and the pairing identify an unconfirmed grant: an edit of its permissions does not confirm it, and the end of an earlier exchange does not change a new pairing of the same device.\
An unconfirmed grant MUST NOT survive a [handover](engine.md#engine-versions): the previous owner removes it before it releases the lock, so the new owner never loads it.\
After a handover, the pairing has expired on that side, and the earlier engine MUST NOT write `trusted.json` for it.\
A computer can keep its route with no local grants.\
Forgetting the peer removes its local route and grants.\
An older grant without a return address continues to work in its original direction.\
Update both engines before a new two-way pairing.\
An [Android client](android.md#connection) has no listener or return route.\
The PC grants read access and can allow file changes or terminal access.

#### How the engine checks permissions

The [setup guide](../../README.md#connect-directly-with-device-certificates) shows how to exchange public certificates.\
For manual setup, `VVORKFLOW_DIRECT_ADDR` selects the listener.\
The app stores the expected engine certificate in the OS credential store.\
The local app and daemon share a device identity per OS account.\
Windows stores it in Credential Manager.\
macOS and Linux use a private device file in a user-only folder.

During TLS 1.3 setup, each side MUST validate the certificate chain and match the exact peer certificate before it sends WebSocket messages.\
The address selects the route.\
The certificate identifies the device.\
The listener loads the device grants from `trusted.json` and watches its folder for replacements.\
Each handshake reads the grants in memory, so the engine reads and writes `trusted.json`, with its fsync, outside the lock of the grants.\
A lock of the file covers each read or write of the file and the change of the grants in memory that follows it.\
The grants in memory then change in the order of the file, so a read of an earlier version of the file never restores a revoked grant.\
This lock also keeps Windows from refusing to replace a file that another handle reads.\
Each active connection has a reference to its grant.\
Removing a grant or changing its permissions closes the affected connections.\
An invalid trust file disables incoming direct access and paired mail routes.

The authenticated device is the principal for direct requests.\
The engine checks the WebSocket path first.\
The peer mail path requires `mail`.\
A device with only that permission cannot open the workbench.\
The agent CLI uses a separate local endpoint and session credentials.\
The engine MUST NOT accept CLI requests over a direct WebSocket.

For workbench requests, [the permission map](../../crates/vvorkflow-server/src/direct/permissions.rs) matches every Rust `Request` variant before dispatch.\
The JSON file lists grants, with no expressions or shell command rules.\
A new request variant MUST specify its required permission.\
For example, `file.write` requires `files.write`, `session.write` and `agent.usage` require `terminal`, and `mail.read`, `mail.history`, `mail.clear` and `shutdown` require `admin`.\
`agent.launchPolicy`, `agent.setLaunchPolicy` and `agent.catalog` require `admin`, because they control what agents may launch.\
`ide.watch` requires `files.read`, and names the workspace; the connection gets `session.created` only when it has `terminal` too.\
`workspace.forget` requires `files.write`, as `workspace.saveState` does.\
The permissions do not imply one another.\
The OS checks file access by a shell under the engine user's account.\
A terminal can use all privileges of that account, including local services.\
The user handles elevation in the terminal.

Status: testing.\
The direct client tests cover authentication, permissions, revocation and reattachment to the original terminal.\
The mail tests use two real shells and retry a delivery over a new connection.\
The macOS and Windows CI jobs run both tests without an SSH server.\
A live check between a Mac and a Windows PC remains open.
