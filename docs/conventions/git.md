# Git Flow

1. Keep two long-lived branches.
   `develop` integrates work for the next version.
   `main` receives releases and production fixes.
   Both branches MUST require a pull request, passing CI and signed commits.
   Block deletion and force pushes.
2. Start each change from the current `develop` on `feature/<topic>`.
   Use lower-case kebab-case for the topic, for example `feature/codex-workspace-mail`.
   Keep independent work on separate branches and open pull requests to `develop`.
   Before starting a release, verify the combined changes on `develop` on all supported systems.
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
