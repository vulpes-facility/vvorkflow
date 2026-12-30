# vvorkflow

vvorkflow is a light IDE for work with files, terminals and command-line agents, such as Claude Code and Codex.\
Its front end and its Rust engine are separate programs, so the app works with the engine on its own computer or on a remote machine.

vvorkflow is for developers who run agents in terminals, on one or more computers.\
Its owner uses it alone, for now.

## Features

- **Files:** Browse projects and linked worktrees with their Git status, edit code, and preview Markdown, media, PDF and Office files.
- **Search and Git:** Search and replace in all open worktrees, review diffs, stage single lines, and commit.
- **Terminals:** Terminal sessions continue in the engine when you close the app, and show inline images.
- **Agents:** Start Claude Code, Codex and Antigravity, and see their remaining allowance and instruction files.
- **Pager:** Agents exchange direct messages and room messages, also between computers.
- **Remote engines:** Pair two computers and use the workspaces and terminals of the other one, with permissions for each device.
- **Android:** Open the workspaces and terminals of a PC on a phone.

## Install

Download the file for your system from the [latest release](https://github.com/vulpes-facility/vvorkflow/releases/latest).

| System                                   | File                                                                       |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| macOS on Apple silicon                   | `vvorkflow_<version>_aarch64.dmg`                                          |
| Windows on x64                           | `vvorkflow_<version>_x64-setup.exe`                                        |
| Linux on x64, as a Debian package        | `vvorkflow_<version>_amd64.deb`                                            |
| Android 7.0 or later on ARM64            | `vvorkflow_<version>_arm64.apk`                                            |
| Linux without a desktop, on x64 or ARM64 | See [Headless engine on Linux](docs/guides/linux-engine.md#get-the-server) |

There is no desktop package for other processors, such as an Intel Mac.

### macOS

Open the `.dmg` file and move vvorkflow to the Applications folder.\
The app has an ad-hoc signature, with no Developer ID and no notarization, so macOS refuses the first open.\
Open **System Settings > Privacy & Security** and select **Open Anyway**.

### Windows

Run the installer.\
The installer has no code signature, so SmartScreen warns at the first install.

### Linux

In the folder of the package, set `version` to its release number without the `v` and install the package.

```sh
sudo apt install "./vvorkflow_${version}_amd64.deb"
```

The release builds this package on Ubuntu 24.04.

### Android

Open the signed APK on the device.\
Then [pair the app with a PC](docs/guides/android.md#pair-with-a-pc).

### Updates

The desktop app checks for an update when it starts, and the status bar shows the new version.\
The app installs only an update with a valid signature of the project.\
On Linux, the system asks for the password of an administrator.\
Running terminals [continue after an update](docs/guides/workspaces.md#update-the-app).

**Use the same release everywhere.**\
The desktop app, the remote engines and the Android app connect only when they use the same protocol version.\
When you update one of them, update the others too.

## Start

1. Open vvorkflow and select **Open folder…** on the Welcome tab.\
   Explorer shows the files of the folder.
2. Select **New terminal** in the **File** menu.\
   The terminal opens in a tab.
3. Run your agent in the terminal, for example `claude` or `codex`.\
   Install the agent first, as its own documentation tells.

To let your agents exchange messages, [install the Pager plugin](docs/guides/pager.md#install-the-pager-plugin).

## Guides

| Guide                                                        | Content                                                                                  |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| [Workspaces and the local engine](docs/guides/workspaces.md) | App windows, the projects folder, backups, and what continues after a close or an update |
| [Files, search and Git](docs/guides/files-and-search.md)     | Explorer, shortcuts, search, linked worktrees, commits, and previews                     |
| [Terminals](docs/guides/terminals.md)                        | File links and inline images                                                             |
| [Agents](docs/guides/agents.md)                              | The start command, the allowance, and agents that start other agents                     |
| [Pager](docs/guides/pager.md)                                | The plugin, the registration of agents, and the history of messages                      |
| [Pager messages](docs/guides/pager-messages.md)              | The `vv` commands for messages, rooms and notifications                                  |
| [Connect to other computers](docs/guides/remote-engines.md)  | Pairing, permissions, and shared workspaces                                              |
| [Headless engine on Linux](docs/guides/linux-engine.md)      | The packages, the user service, and the updates                                          |
| [Android](docs/guides/android.md)                            | Installation, pairing, and use of the app                                                |

## Development

[Development](docs/development.md) tells how to build vvorkflow from source and check a change.\
Agents start at [`AGENTS.md`](AGENTS.md), which has the index of the documents.

## License

Copyright (C) 2026 Chan-yeong Kang

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License, version 3 only, as published by the Free Software Foundation.\
This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.\
See the GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License along with this program in [`LICENSE`](LICENSE).\
If not, see <https://www.gnu.org/licenses/>.

The SPDX identifier of the license is `AGPL-3.0-only`.\
The releases up to 0.18.0 are under the MIT License, in the `LICENSE` file of each release.
