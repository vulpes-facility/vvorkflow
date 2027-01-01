# Tooling

The project uses the tools of the `vulpes-conventions` plugin.\
This file gives only the rules that are different from that plugin, or that it does not give.

1. Lint TypeScript with oxlint, not ESLint.\
   create-vite 9 makes oxlint the linter of the `react-compiler-ts` template.\
   In `apps/desktop/src`, the rule `no-restricted-imports` refuses `listen` and `once` of `@tauri-apps/api/event`, because a global listener also hears the events that the app core sends to the other windows.\
   `onWindowEvent` of `src/shared/api/window.ts` listens on the current window.\
   The same rule refuses the `cn` package, because only `cn` of `src/shared/lib` knows the names of the theme ([design.md](design.md#tokens), rule 3).\
   Only the [block worker](../architecture/limits.md#block-worker) can import the libraries that draw formulas and diagrams.\
   Give each library an exception on its import line.\
   Keep the list of these libraries in both rules, because the rule for the Android UI and model replaces the one for `src`.\
   The list of plugins in `.oxlintrc.json` replaces the default list, so it names `jsx-a11y` with `react`, `typescript` and `oxc`, and the rules of accessibility run.\
   `jsx-a11y/prefer-tag-over-role` is off: a status is a block with `role="status"` ([design.md](design.md#shell), rule 8), not `output`, which is the result of a form, and the code keeps the roles of its composite widgets, such as a listbox with `aria-activedescendant`.\
   A scroll area with the role `region` or `group` takes the focus, so that the keyboard can scroll it (WCAG 2.2 SC 2.1.1), and `jsx-a11y/no-noninteractive-tabindex` accepts these roles.\
   `jsx-a11y/label-has-associated-control` knows `Input` and `Checkbox` as controls, and `jsx-a11y/no-noninteractive-element-to-interactive-role` accepts the lists, the rows and the grids of composite widgets.\
   Each other exception is a comment `oxlint-disable-next-line` with its reason after `--`, on the line before the finding.
2. Keep the shadcn components in `apps/desktop/src/shared/ui/`.\
   `components.json` points shadcn at the `shared` segments of Feature-Sliced Design.\
   You MAY change their classes to fit the design, but keep their structure and their exports, so that the diff of a later `shadcn add` stays small.\
   The oxlint rule `react/only-export-components` is off in that folder, because shadcn components also export their variants.\
   It is also off in `apps/desktop/.storybook/`, because the Storybook preview exports its configuration next to a decorator component, and fast refresh does not apply to it.
3. Pin Node.js with `devEngines.runtime` in the root `package.json`, and let pnpm download it.\
   Do not add a different Node.js version manager.
4. Pin Rust in `rust-toolchain.toml`.
5. Let a package run its install script only when it is necessary.\
   Approve it with `pnpm approve-builds <package>`, which writes `allowBuilds` in `pnpm-workspace.yaml`.
6. The `lint` and `test` tasks of `apps/desktop` run after its `build` task, because the Tauri crate compiles only when `apps/desktop/dist` exists.
7. The root `dev` script runs Turborepo with `--env-mode=loose`.\
   In strict mode, Turborepo removes environment variables that the desktop app can need, for example `WAYLAND_DISPLAY`.\
   The `dev` task has no cache, so the loose mode does not change a cache key.
8. When a root file changes the result of every task, add it to `globalDependencies` in `turbo.json`.\
   Examples are `Cargo.toml`, `Cargo.lock`, and `rust-toolchain.toml`.
9. Use only package versions that are older than the `minimumReleaseAge` of pnpm.\
   Do not add a `minimumReleaseAgeExclude` entry.\
   Pick an older version.
10. Keep the Playwright specs and the Vitest tests of `apps/desktop` outside `src/`, in `e2e/` and `tests/`.\
    `tsconfig.test.json` checks the tests with the module resolution and the `@` alias of the app, because they import the code of the app.\
    [design.md](design.md) gives the place of the stories and the fixtures.\
    `pnpm screens` serves the Storybook build on port 6007; set `VVORKFLOW_SCREENS_PORT` to run it in two worktrees at the same time.
11. Fix an advisory of `pnpm audit` in a transitive package with an entry in `overrides` of `pnpm-workspace.yaml`.\
    Name the advisory in a comment, and remove the entry when the direct dependency takes the patched version.\
    When no patched version exists, as for `deepmerge` in the shadcn CLI, accept a low advisory in a tool that the app does not bundle.
12. The serde types of `crates/vvorkflow-protocol` are the source of truth of the engine protocol.\
    `VVORKFLOW_UPDATE_SCHEMA=1 cargo test -p vvorkflow-protocol` writes its JSON Schema, and `pnpm --filter @vvorkflow/desktop generate:protocol` writes the zod client from it.\
    A Rust test and a Vitest test fail when the schema or the client is out of date.\
    The generator types the union of the requests as `any`, so `engine.ts` keeps a map of each method to its params and its value, and a Vitest test checks the map and the protocol version against the schema.\
    The envelope of a connection, `ClientMessage` and `ServerMessage`, is not in the schema, because only the app core reads it; a Rust test checks its shape.\
    The client parses each answer of the engine at run time, because a value from another process can be wrong.\
    The crate MAY also hold the on-disk formats and the small helpers that the engine, the engine process and the app core share, such as the journal of the workspace states and the lock helpers.\
    It MUST stay light: it does no I/O of its own, so the journal reads and writes through a port that each process implements, and it depends on nothing beyond serde, serde_json and schemars.
13. `apps/desktop/scripts/build-server.mjs` builds `vvorkflow-server` before `tauri dev` and `tauri build`, so that the app finds it next to its own executable.\
    `pnpm --filter @vvorkflow/desktop bundle` adds `src-tauri/tauri.bundle.json`, which puts the binary in the installer as a sidecar.\
    The sidecar is only in that file, because `tauri-build` copies each sidecar at each build of the app, also for the lint.\
    The script builds only for the host: it stops when Tauri builds for another target, and `tauri build --target` is not supported.\
    On Windows, the desktop build script stages the paired Microsoft ConPTY binaries and their license from the pinned `conpty-bin-vendored` crate.\
    `Get-AuthenticodeSignature` of Windows PowerShell MUST give each binary the status `Valid` and the signer Microsoft Corporation.\
    Otherwise the script removes the binaries and the build fails.\
    After a passed check, the script writes the SHA-256 digests of the binaries to `binaries/conpty/verified.sha256`, and it checks the binaries again at each build whose stamp is missing or has other digests, such as after a build that stopped before its check.\
    The resource map in `tauri.windows.conf.json` puts the three files next to the engine in development builds and in the installer.\
    The [Android build](../development.md#android-app) uses its own frontend entry and the client features of the Rust library.\
    It MUST omit the sidecar and the local engine.
14. The `lint` and `test` scripts of `apps/desktop` check the whole Cargo workspace.\
    The `crates` job of CI also runs clippy on `vvorkflow-server` on macOS and Windows without its default features, the features that the app core of Android uses, so that an item whose `cfg` is wider than the `cfg` of its users fails there.\
    `apps/desktop/turbo.json` MUST include `crates/**` and the mail plugin in both tasks.
    The three mail plugins share one skill and have separate manifests.
    The server MUST include the files in `crates/vvorkflow-server/mail/` in the IDE package.\
    When a mail plugin file changes, increase the version in all three manifests and in `compatibility.json`.\
    When the plugin needs a new engine feature, set `minimumEngine` to the engine version of the same commit, the `version` in `tauri.conf.json`.\
    Thus the bundled plugin installs on the engine of its own build, also before release-please sets the next version.\
    A change to the shared skill requires a new version for all three agents.
15. Check a change of the engine in the real app.\
    Run `pnpm --filter @vvorkflow/desktop tauri build --debug --no-bundle`, then `target/debug/vvorkflow-desktop <folder>`: each folder of the command line opens at start.\
    The build also makes `target/debug/vvorkflow-server`, and the app starts it as the engine process, which continues after the app closes.\
    Stop it with `pkill -x vvorkflow-serve` (the name of a Linux process has at most 15 characters) to start the next check with a new engine.\
    On a machine with no display, run it under `Xvfb` and `dbus-run-session`, with `WEBKIT_DISABLE_DMABUF_RENDERER=1`.
16. The engine reads the output of a terminal as xterm.js 6.0.0 reads it, with the options of the terminal view of the web UI.\
    It keeps the keyboard modes as xterm.js 6.1 keeps them with the options `vtExtensions.win32InputMode` and `vtExtensions.kittyKeyboard`, so the screen test of the web UI turns on these options.\
    Change `crates/vvorkflow-engine/src/terminal/` together with each change of the version or of the options of xterm.js.\
    `crates/vvorkflow-engine/tests/screens/records.mjs` writes the synthetic records of the screen test, and `VVORKFLOW_UPDATE_SCREENS=1 cargo test -p vvorkflow-engine --test screens` writes their screen bytes.\
    A Rust test fails when the screen bytes are out of date, and a Vitest test fails when xterm.js shows them differently from the output.
17. Keep the Rust crates in `crates/`, the usual folder of a Cargo workspace, and not in `apps/` or `packages/`.\
    They are not pnpm packages, so they have no `package.json`: the `lint` and `test` scripts of `apps/desktop` check them (rule 14).\
    The program `vvorkflow-server` is also there, because the desktop app builds it and puts it in the bundle (rule 13).
18. Test the real app in `apps/desktop/e2e-app/`: on Linux through `tauri-driver` and the WebDriver of WebKitGTK, in the `app` job of CI, and on Windows through the WebDriver of Edge of the version of the WebView2 runtime, in the `app-windows` job.\
    The tests send the W3C WebDriver commands with `fetch` of Node.js (`e2e-app/webdriver.ts`), and run with the test runner of Node.js, in place of WebdriverIO of the `vulpes-conventions` plugin: they need no package, and the few commands of WebDriver that they use are stable.\
    Run the files of `test:app` in sequence so that the first starts of WebView2 and Windows PowerShell do not compete for the runner.\
    On Windows, the test starts the app and the driver attaches to its WebView2, whose port of remote debugging comes from the `AdditionalBrowserArguments` policy in `HKLM`: WebView2 ignores the `WEBVIEW2_*` variables in an elevated process, as on the runners.\
    Each start of the app has 60 seconds until WebView2 listens.\
    Before the tests, a warm start of the app, in its own folders, takes the first start of WebView2 and of the new build, which can take much longer, and the run tells its time.\
    The standard error of each app goes to `app-stderr.log` in the `TEMP` folder of its run, and an attach that times out tells whether the app runs, the browser processes of WebView2, and the end of that log.\
    Each run of the tests has its own folders in place of the folders of the user, so its apps have their own settings, WebView2 data, and engine (`e2e-app/profile.ts`): the XDG variables on Linux, and `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, and `TEMP` on Windows.\
    The end of a run stops the engines of the run, and no other process: on Windows each process id that an engine wrote in the folders of the run, after a check that the process runs that engine, and on Linux each engine with the runtime folder of the run in its environment.\
    No driver drives WKWebView, so on macOS, in the `app-macos` job, the app core runs with the page of `e2e-app/macos-page/` in the place of the web UI, built with its own identifier (`--config e2e-app/macos-page/tauri.json`).\
    The page uses the app core and the engine as the web UI does, and tells the test each result over HTTP; the test reads the place of a page of the browser panel from screen captures (`e2e-app/macos.test.ts`).
19. Before implementing reusable behavior, check the standard library, the framework and the packages already in the project.\
    Use a maintained library when it covers the required behavior, especially when several platforms need the same operation.\
    Check platform support, permissions, license, maintenance and the cost of new dependencies.\
    If a platform needs custom code, isolate that code and test the behavior that the library does not cover.
20. The React Compiler memoizes the components and the hooks of `apps/desktop/src`.\
    `tests/react-compiler.test.ts` compiles each file, and fails when the compiler skips a function in a file that is not on its list of known files.\
    The list only shrinks: remove a file from it when the file compiles.\
    A component MUST NOT read a value that changes outside React, such as a field of a class or of a dockview panel, during render, because the compiler keeps the first value.\
    Read such a value in an event handler, in an effect, or in the state initializer of a child when it mounts.
21. Prettier checks the format of the documents: the Markdown files of `docs/`, and `README.md`, `AGENTS.md`, and `CLAUDE.md`, with its default options.\
    `pnpm lint:docs` checks them, `pnpm lint` runs it after the linters of the packages, and `pnpm format` formats them.\
    The `plan` job of CI runs `pnpm lint:docs` on each change, because a change of the documents only runs no other job.
22. Install cargo-about with `node third-party/notices.mjs install`, which runs `cargo install --locked --features cli cargo-about@0.9.3`.\
    The script pins the version, and each job of CI that writes notices runs the same command.\
    `apps/desktop/package.json` pins `spdx-license-list` to an exact version, and the Gradle project of Android pins Licensee (`app.cash.licensee`).\
    [release.md](release.md#third-party-notices) gives the rules of the third-party notices.
23. A Rust test that writes a program and runs it at once, or has another program run it, such as a fake agent or a git hook, MUST write it with `write_program` or copy it with `copy_program` of `crates/vvorkflow-engine/tests/support/programs.rs`, which each crate includes with `#[path]`.\
    Linux refuses to run a file while a process has it open for writing (ETXTBSY), and a child that another thread of the test forks keeps a copy of the descriptor of the test until its exec.\
    On Unix the helpers make the program with `cp` in its own process, so the test process never opens the program for writing.
