# Development

This document tells how to build vvorkflow and check a change.\
Read the [core values](core-values.md) and the [architecture](architecture.md) before you design a change.\
The [roadmap](roadmap.md) lists the current work.

## Requirements

- [pnpm](https://pnpm.io/installation) 12.18.0.\
  pnpm downloads Node.js 26.13.0 for the project, from `devEngines` in `package.json`.
- [rustup](https://rustup.rs/).\
  It installs Rust 1.99.1 with rustfmt and clippy, from `rust-toolchain.toml`.
- The system dependencies of Tauri 2 for your operating system, from the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).\
  On Ubuntu, these are `libwebkit2gtk-4.1-dev`, `build-essential`, `file`, `libxdo-dev`, `libssl-dev`, `libayatana-appindicator3-dev`, and `librsvg2-dev`.
- For the screen capture only: the Playwright browsers.\
  Install them with `pnpm --filter @vvorkflow/desktop exec playwright install --with-deps chromium webkit`.
- For the third-party notices of a build: cargo-about 0.9.3.\
  Install it with `node third-party/notices.mjs install`.\
  Without it, a build has a short note in place of the notices.

## Start from source

```sh
pnpm install
pnpm dev
```

`pnpm dev` builds the engine process, `vvorkflow-server`, and opens the desktop app in a Tauri window.\
The engine continues after the app closes, as [Close the app](guides/workspaces.md#close-the-app) explains.\
To open only the web UI in a browser, run `pnpm --filter @vvorkflow/desktop dev:web`.\
On Windows, a workbench window has no browser keys of WebView2, such as F5 or F12.\
To open DevTools in a debug build, set `VVORKFLOW_DEVTOOLS=1` before `pnpm dev`, and each window opens with DevTools.

## Tasks

Run each task from the root.\
Turborepo runs it in each package.\
`pnpm lint` and `pnpm format` also check and format the documents.

| Command                                      | Result                                                                                                                                                    |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                   | Starts the desktop app with hot reload.                                                                                                                   |
| `pnpm build`                                 | Builds the web UI into `apps/desktop/dist`, with its third-party notices when cargo-about is installed.                                                   |
| `pnpm lint`                                  | Checks the format and runs the linters: Prettier, oxlint, Steiger, rustfmt, and clippy.                                                                   |
| `pnpm lint:docs`                             | Checks the format of the documents: the Markdown files of `docs/`, and `README.md`, `AGENTS.md`, and `CLAUDE.md`.                                         |
| `pnpm check-types`                           | Checks the TypeScript types.                                                                                                                              |
| `pnpm test`                                  | Runs the Vitest and Cargo tests.                                                                                                                          |
| `pnpm format`                                | Formats the TypeScript and Rust code, and the documents.                                                                                                  |
| `pnpm --filter @vvorkflow/desktop bundle`    | Builds the installable desktop app of your computer, with no updater signature.                                                                           |
| `node third-party/notices.mjs check`         | Writes the third-party notices of each product and target, checks them, and checks that the license gate refuses a GPL crate.                             |
| `pnpm --filter @vvorkflow/desktop storybook` | Opens the components and the screens in Storybook, at `http://localhost:6006`.                                                                            |
| `pnpm --filter @vvorkflow/desktop screens`   | Captures each screen in Chromium and WebKit into `apps/desktop/screens/`, checks it against WCAG 2.2 AA, and runs the keyboard tests of the window shell. |

Each task MUST pass with no errors and no warnings before a pull request.

## macOS preview app

On macOS, build a separate PC app with `pnpm --filter @vvorkflow/desktop preview:mac`.\
Open `target/debug/bundle/macos/vvorkflow Preview.app`.\
This debug app uses a separate engine, settings, device identity and pairing list.\
By default, put the project folders you want to test under `~/vvorkflow-preview/`.\
The phone will not list folders outside the engine's projects root.\
The preview leaves the installed desktop app in place and does not check for release updates.

## Android app

1. Install the [Android prerequisites for Tauri](https://v2.tauri.app/start/prerequisites/#android), including a JDK, SDK platform 37.2, build tools 37, platform tools and an NDK.\
   Set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME` and put `adb` on `PATH`.\
   CI uses JDK 21 and NDK 28.2.13676358.
2. Set `ANDROID_SERIAL` to the test device shown by `adb devices`.\
   From the repository root, build and install the debug APK.

   ```sh
   rustup target add aarch64-linux-android
   pnpm --filter @vvorkflow/desktop android:debug
   adb -s "$ANDROID_SERIAL" install -r apps/desktop/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
   ```

3. Pair the app with a PC, as the [Android guide](guides/android.md#pair-with-a-pc) shows.

### Automated check

For the automated check, use a dedicated ARM64 emulator with the debug APK installed and a macOS or Linux host.\
Run `VVORKFLOW_ANDROID_SERIAL=emulator-5554 pnpm --filter @vvorkflow/desktop android:check` with its actual serial.\
Also set `VVORKFLOW_ANDROID_RELEASE_CHECK=1` to check the request of the app for the latest release on the network.\
The check restarts the debug app, grants local network access on Android 17 and pairs it with a temporary loopback PC engine.\
To test the packaged engine, also set `VVORKFLOW_ANDROID_PC_BUNDLE` to the absolute path of your `vvorkflow Preview.app`.\
The engine runs with a temporary home, projects root and device identity.\
It checks workspace isolation, versioned saves, draft recovery, terminal continuity, reconnection and a change to read-only access during an edit.

[Android checks](architecture/android.md#checks) tells how CI runs this check.

## Layout

The index of [`AGENTS.md`](../AGENTS.md) gives the folders and files that you need to know.\
`apps/desktop/` has the desktop and Android clients, and `crates/` has the protocol, the engine and the engine process.\
The web UI in `apps/desktop/src/` uses the Feature-Sliced Design layers `app`, `pages` and `shared`.\
`apps/desktop/e2e/` has the Playwright screen capture, and `apps/desktop/tests/` has the Vitest tests.

## Generators

These commands made the scaffold.\
Use the same generators to add files.

| File or folder                                            | Command                                                                                                                 |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `package.json`                                            | `pnpm init`, then `pnpm runtime set node 26.13.0`                                                                       |
| `apps/desktop`                                            | `pnpm create vite@9.3.4 desktop --template react-compiler-ts`, in `apps/`                                               |
| FSD layers and slices                                     | `pnpm dlx @feature-sliced/cli@1.0.0 <layer> <slice> -r src`, in `apps/desktop`                                          |
| shadcn components                                         | `pnpm dlx shadcn@4.23.0 init -t vite -b base -p nova`, then `pnpm dlx shadcn@4.23.0 add <component>`, in `apps/desktop` |
| `apps/desktop/src-tauri`                                  | `pnpm tauri init --ci -A vvorkflow -W vvorkflow -D ../dist -P http://localhost:5173`, in `apps/desktop`                 |
| `crates/<crate>`                                          | `cargo new --lib crates/<crate>` for a library, or `cargo new crates/<crate>` for a program, at the root                |
| `Cargo.lock`                                              | `cargo generate-lockfile`                                                                                               |
| `lefthook.yml`                                            | The postinstall script of `lefthook`, after `pnpm approve-builds lefthook`                                              |
| `apps/desktop/.storybook`                                 | `pnpm dlx create-storybook@10.6.6 --type react --builder vite --features docs a11y`, in `apps/desktop`                  |
| `apps/desktop/playwright.config.ts`                       | `pnpm dlx create-playwright@1.17.139 --browser=chromium --browser=webkit --no-examples`, in `apps/desktop`              |
| `crates/vvorkflow-engine/tests/screens/*.out`             | `node crates/vvorkflow-engine/tests/screens/records.mjs`, except the records of real programs                           |
| `crates/vvorkflow-engine/tests/screens/*.screens`         | `VVORKFLOW_UPDATE_SCREENS=1 cargo test -p vvorkflow-engine --test screens`                                              |
| `apps/desktop/src/shared/file-icon/material-icons.gen.ts` | `pnpm --filter @vvorkflow/desktop generate:file-icons`                                                                  |

These files have no generator, so they are written by hand:\
`pnpm-workspace.yaml`, `turbo.json`, `Cargo.toml`, `rust-toolchain.toml`, `commitlint.config.js`, the Prettier and Steiger configurations, and `.github/workflows/ci.yml`.

[Tooling](conventions/tooling.md) gives the command for the JSON Schema and the client of the protocol (rule 12).

## Conventions

Agents start at [`AGENTS.md`](../AGENTS.md).\
The rules of the project are in `docs/conventions/`.

- [Git Flow](conventions/git.md) gives the branches, the commit messages, the pull requests and the checks of CI.
- [Release](conventions/release.md) gives the release procedure, the packages, the signatures and the version labels.
- [Writing](conventions/writing.md) gives the language and the format of the documents.
