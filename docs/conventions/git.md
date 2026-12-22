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
  The browser tests run only the Playwright tests that the change touches: `--only-changed` from the base of the change, with the dependency graph of Playwright, in Chromium and WebKit, and `--pass-with-no-tests`.
  A pull request that changes only the engine, server, native shell or app tests skips the browser tests.
  The first push of `develop` has no previous commit to select from, so it also skips the browser tests.
  A screen test that reaches a changed file only through a Storybook page is not in that graph, so the full run of the release finds its failures.
  `--only-changed` follows the imports of modules only, so a change to only `pnpm-lock.yaml`, `package.json`, CSS, or the configuration of Playwright or Vite can select no screen test, and the full run of the release pull request covers it.
- Pull requests into `main`, from `release/<version>` or `hotfix/<version>`, MUST run the full suite and MUST NOT reuse another run.
- A release-please change to only the version in the Tauri configuration, the release manifest and the changelog MUST have one matching version newer than the previous version.
  Only the pull request of release-please, from its branch, takes this path; a release or hotfix pull request with the same files runs the full suite.
  Other configuration changes require the full suite.
- Other changes, in a push to `main`, run the full suite.
  CI MAY reuse a full run from this repository from the last 24 hours if its tested Git tree matches the merge result.
  The tree includes the workflow, tests and dependency locks.
  A partial or skipped run cannot supply this evidence.
  If the evidence is unavailable, CI MUST run the checks.

The release workflow still builds and signs packages and tests the Windows update.
