# vvorkflow

vvorkflow is a light IDE for files, terminals and command-line agents such as Claude Code, Codex and Antigravity.\
Its front end and its Rust engine are separate programs, so the engine can run on your computer or on a remote computer.

![vvorkflow workbench with Explorer, code editor and terminal](docs/images/workbench.png)

## Features

- **Files and worktrees:** Browse projects and linked Git worktrees with their Git status, and edit code.\
  Preview Markdown, media and PDF files, and Office files with LibreOffice.
- **Search and Git:** Search and replace across open worktrees, inspect diffs, stage single lines, view line history, and commit.
- **Persistent terminals:** Terminal sessions continue after you close or update the app.\
  The terminal shows file links and inline images.
- **Agents:** Start Claude Code, Codex and Antigravity, check remaining account allowance, and open project or user instruction files.
- **Pager:** Let agents exchange direct messages and room messages across workspaces and paired computers.
- **Remote engines and Android:** Pair computers on a private network to share workspaces and terminals with per-device permissions, or connect from Android.

## Download

Download the file for your system from the [latest release](https://github.com/vulpes-facility/vvorkflow/releases/latest).\
The desktop app runs on macOS (Apple silicon), Windows (x64) and Linux (x64).\
The Android app runs on ARM64, and the headless Linux engine runs on x64 and ARM64.\
Read [Install and start](docs/guides/install.md) for packages, installation steps, updates and first start.

## Documentation

- [User guides](docs/guides/) - Workspaces, files, Git, terminals, agents, Pager, remote engines, headless Linux and Android.
- [Development](docs/development.md) - Build from source and check a change.
- [Architecture](docs/architecture.md) - System parts, protocol and limits.
- [`AGENTS.md`](AGENTS.md) - Project index for coding agents.

## License

Copyright (C) 2026 Chan-yeong Kang

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License, version 3 only, as published by the Free Software Foundation.\
This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.\
See the GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License along with this program in [`LICENSE`](LICENSE).\
If not, see <https://www.gnu.org/licenses/>.

The SPDX identifier of the license is `AGPL-3.0-only`.\
The releases up to 0.18.0 are under the MIT License, in the `LICENSE` file of each release.
