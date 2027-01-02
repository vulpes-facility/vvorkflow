# Git Flow

1. Keep two long-lived branches.
   `develop` integrates work for the next version.
   `main` receives releases and production fixes.
   Both branches MUST require a pull request, passing CI and signed commits.
   Block deletion and force pushes.
2. Start each change from the current `develop` on `feature/<topic>`.
   Use lower-case kebab-case for the topic, for example `feature/codex-workspace-mail`.
   Keep independent work on separate branches and open pull requests to `develop`.
   The full CI run of the release pull request into `main`, together with the check of the app on macOS, verifies the combined changes on all supported systems.
3. Cut `release/<version>` from the tested commit on `develop`.
   Use the expected semantic version without the `v` prefix.
   Accept only release fixes there.
   Merge the branch into `main` and check the version in the release-please pull request.
   Merge that pull request into `main` to publish the release.
   Follow [Release](release.md) and merge `main` back into `develop` to include the fixes and the generated version files.
4. For an urgent fix to a released version, start `hotfix/<version>` from `main`.
   Merge it into `main`, publish it with the same release procedure and merge `main` back into `develop` and any open release branch.
5. Sign each commit and use Conventional Commits for commit messages and pull request titles.
   Merge pull requests with a merge commit (`--no-ff`) to preserve ancestry.
   Delete only short-lived branches after their changes have merged.
   Keep the branch that release-please manages under its generated name.

## CI selection

CI checks the pull request title and target on each edit.
A title or description edit MUST NOT cancel the tests of a code change.
Changing the target branch selects the checks again.

- A change to the project documentation alone needs only the plan job.
- Pull requests into `develop` and pushes to `develop` MUST NOT run the full suite.
  They run the code checks, the crates on macOS and Windows, and the app tests on Linux, Windows and macOS.
  The browser tests run in Chromium and WebKit only for the specs that the change reaches, which the plan job selects with the map `apps/desktop/e2e/spec-map.json`:
  each changed spec, and the specs of each entry of the map whose sources match a changed file.
  - A changed file under `apps/desktop` that matches no entry runs every spec.
    The `full` list of the map names the shared roots that run every spec on purpose, such as `src/app`, `src/shared/lib`, the shared components, the shell of the workbench that each tab kind and view goes through (the editor area, its tabs, the activity bar, the side bar, the status bar, the views and the settings model), the helpers of `e2e`, the map itself, `package.json`, and the configuration of Storybook, Playwright and Vite.
  - The `noBrowser` list names the files that reach no spec, such as the unit tests, the native shell and the app tests.
    When the change selects no spec, the screens job does not run.
  - The `fullOnly` list names the specs that run only in the full suite or when they change, such as `e2e/screens.spec.ts`.
  - The specs import only packages, the helpers of `full`, and fixtures of an entry that lists them, so the map also selects each spec that imports a changed file.
  - The tests of the plan check that each spec is in an entry or in `fullOnly`, that each pattern matches a file, that no file of `full` or `noBrowser` is in an entry, that no file is in both `full` and `noBrowser`, and that no spec path has white space, because the screens job gives the specs to Playwright as separate words.
    They also check each import of a spec, static, side-effect or dynamic, with either quote, also through the alias `@/` of `src/`.
  - A file outside `apps/desktop`, such as `pnpm-lock.yaml`, selects no spec, and the full run of the release pull request covers it.

  A pull request that changes only the engine, server, native shell or app tests skips the browser tests.
  The first push of `develop` has no previous commit to select from, so it also skips the browser tests.

- The two Linux engine jobs build and check the [server packages](release.md#linux-engine-packages) on native x64 and ARM64 runners.
  They run in the full suite, for a change to the crates, Cargo files, Rust toolchain, `tauri.bundle.json`, `third-party/`, engine packaging scripts or action, CI workflow or planner, and when the base is unknown.
  Both jobs MUST pass for a full run to count as evidence for another commit with the same tree.
- The two `updates` jobs use the terminals of released engines after an update, on Linux and Windows ([Engine versions](../architecture/engine.md#engine-versions)).
  They run when the Linux engine jobs run.
- The Android job builds the Android app and runs its check on an emulator ([Android](../architecture/android.md#checks)).
  It runs in the full suite, and in a pull request into `develop` or a push to `develop` when a changed file reaches the Android app.
  The list `ANDROID` of `.github/scripts/ci_plan.py` names these files: the web entry of Android and the code that it imports, the TypeScript configurations of `apps/desktop`, the Rust files of its app core and its icons, the Gradle project, the engine, protocol and server crates, which the app core and the PC engine of the check build, `third-party/`, which writes the notices of the APK, the root `Cargo.toml`, `package.json` and `pnpm-workspace.yaml`, the locks, the Rust toolchain, and CI itself with the action `.github/actions/android`, which installs the Android toolchain for this job and the release.
  The plan gives the workflow only the result, as the output `android`.
  Its tests check that each pattern of the list matches a file, and that each module of `lib.rs` that Android compiles is in the list.
- Pull requests into `main`, from `release/<version>` or `hotfix/<version>`, MUST run the full suite and MUST NOT reuse another run.
- A release-please change to only the version in the Tauri configuration, the release manifest and the changelog MUST have one matching version newer than the previous version.
  Only the pull request of release-please, from its branch, takes this path; a release or hotfix pull request with the same files runs the full suite.
  Other configuration changes require the full suite.
- Other changes, in a push to `main`, run the full suite.
  CI MAY reuse a full run from this repository from the last 24 hours if its tested Git tree matches the merge result.
  The tree includes the workflow, tests and dependency locks.
  A partial or skipped run cannot supply this evidence, and a full run supplies it only when each of its jobs passed, the Android job too.
  If the evidence is unavailable, CI MUST run the checks.

The release workflow still builds and signs packages and tests the Windows update.
