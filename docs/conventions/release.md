# Release

The project releases the desktop app by the procedure of `desktop-release.md` of the `vulpes-conventions` plugin.\
This file gives the decisions of the owner, which the owner made on 2026-12-09 and 2026-12-10, and the rules that come from them.

| Item                     | Decision                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| Target operating systems | macOS on Apple silicon, Windows on x64, and Linux on x64                                 |
| Distribution             | Only to the owner                                                                        |
| App identifier           | `io.github.vulpes-facility.vvorkflow`, which MUST NOT change                             |
| Packaging formats        | `.dmg` for macOS, NSIS for Windows, and `.deb` for Linux                                 |
| Signing on macOS         | An ad-hoc signature of the whole app, with no certificate and no Apple Developer account |
| Signing on Windows       | None, because the distribution does not go past the owner                                |
| Update channel           | GitHub Releases, with the updater of Tauri, which verifies the signature of the update   |

Follow [Git Flow](git.md) to integrate changes in `develop`.
Only a push to `main` starts the release workflow.
Verify the generated version against the release or hotfix branch before merging the release pull request.

Each IDE package MUST include Pager (`vpager`), the workspace mail plugin, in its server executable.\
The project MUST release the plugin only with the IDE from `main`.\
It MUST NOT publish a separate plugin release.\
Direct installation and the desktop MUST use the plugin in the installed IDE, including after a downgrade.\
Keep the `vvorkflow-mail` marketplace entry and source folder at the version in v0.15.0 for existing installations.

1. release-please makes the version, the tag `v<version>`, `CHANGELOG.md`, and the release, from the Conventional Commits on `main`.\
   It writes the version in `apps/desktop/src-tauri/tauri.conf.json`, which is the version of the app and of its updates.\
   The crates keep their own versions, because they are not published.
2. When release-please makes a release, `.github/workflows/release.yml` builds the packages on a runner of each system, and puts them, their updater signatures, and `latest.json` in that release.\
   It builds in the same workflow, because a release that the token of a workflow makes starts no other workflow.
3. The updater key has two parts, which the owner made on 2026-12-09.\
   The private key and its password are the secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` of the repository.\
   The owner keeps a backup of the private key file and of its password in two different places outside GitHub, and no computer keeps a copy: when the key is lost, the installed apps cannot get updates.\
   To sign on a computer, restore the two files from the backup to `~/.tauri/vvorkflow.key` and `~/.tauri/vvorkflow.key.password`, and delete them after the use.\
   The public key is `plugins.updater.pubkey` in `apps/desktop/src-tauri/tauri.bundle.json`.\
   An installed app accepts only an update that its own public key verifies, so a new key comes to the apps only through a package that the user installs.
4. An app without the public key, such as `tauri dev`, does not check for updates.
5. The app checks for an update when it starts.\
   When one is there, the status bar tells its version; the user installs it after the question for unsaved edits, and the app starts again.\
   On Linux, the updater installs the `.deb` with `dpkg`, so the system asks for the password of an administrator.
6. A local `pnpm bundle` makes the packages of the computer, with no updater signature.
7. The bundle signs the whole macOS app ad hoc (`bundle.macOS.signingIdentity` is `-` in `tauri.bundle.json`).\
   Without that signature, only the executables have the signature of the linker, and macOS tells that a downloaded app is damaged, and its dialog has no button that opens the app.
8. Known limits: there is no package for an Intel Mac.\
   With no Developer ID and no notarization, macOS refuses the first open of a downloaded app, until the user selects Open Anyway in System Settings > Privacy & Security.\
   With no code signature on Windows, SmartScreen warns at the first install.
