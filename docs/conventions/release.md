# Release

The project releases the desktop app by the procedure of `desktop-release.md` of the `vulpes-conventions` plugin.\
This file gives the decisions of the owner, which the owner made on 2026-12-09 and 2026-12-10, and the rules that come from them.

| Item                     | Decision                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Target operating systems | macOS on Apple silicon, Windows on x64, and Linux on x64                                                                        |
| Distribution             | Only to the owner                                                                                                               |
| App identifier           | `io.github.vulpes-facility.vvorkflow`, which MUST NOT change                                                                    |
| Packaging formats        | `.dmg` for macOS, NSIS for Windows, and `.deb` for Linux                                                                        |
| Signing on macOS         | An ad-hoc signature of the whole app, with no certificate and no Apple Developer account                                        |
| Signing on Windows       | None, because the distribution does not go past the owner                                                                       |
| Update channel           | GitHub Releases, with the updater of Tauri, which verifies the signature of the update                                          |
| License                  | `AGPL-3.0-only` from version 0.19, which the owner decided on 2026-12-25. The releases up to 0.18.0 stay under the MIT License. |

`LICENSE` has the text of the GNU Affero General Public License, version 3, and `README.md` has the copyright line and the notice of the license, which the [third-party notices](#third-party-notices) of each package repeat.\
The `license` field of each package manifest of the repository is `AGPL-3.0-only`.\
**About vvorkflow** shows the license and a link to the source of the build ([Menus](../architecture/workbench.md#menus), rule 6).

Follow [Git Flow](git.md) to integrate changes in `develop`.
Only a push to `main` starts the release workflow.
Verify the generated version against the release or hotfix branch before merging the release pull request.

Each IDE package MUST include Pager (`vpager`), the workspace mail plugin, in its server executable.\
The project MUST release the plugin only with the IDE from `main`.\
It MUST NOT publish a separate plugin release.\
Direct installation and the desktop MUST use the plugin in the installed IDE, including after a downgrade.\
The IDE MUST recognize existing `vvorkflow-mail` registrations so users can switch to Pager.

1. release-please makes the version, the tag `v<version>`, `CHANGELOG.md`, and the release, from the Conventional Commits on `main`.\
   It writes the version in `apps/desktop/src-tauri/tauri.conf.json`, which is the version of the app and of its updates.\
   The crates keep their own versions, because they are not published.
2. When release-please makes a release, `.github/workflows/release.yml` builds the packages on a runner of each system, and puts them, their updater signatures, and `latest.json` in that release.\
   It builds in the same workflow, because a release that the token of a workflow makes starts no other workflow.\
   A Linux runner of the same workflow builds the signed Android APK by steps 4 and 5 of the [Android signing key](#android-signing-key), and adds it to the release as `vvorkflow_<version>_arm64.apk`.\
   Then it adds `android.json`, the manifest that the Android app reads.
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
6. A local `pnpm bundle` makes the packages of the computer, with no updater signature.\
   Without cargo-about, its packages have a short note in place of the [third-party notices](#third-party-notices).
7. The bundle signs the whole macOS app ad hoc (`bundle.macOS.signingIdentity` is `-` in `tauri.bundle.json`).\
   Without that signature, only the executables have the signature of the linker, and macOS tells that a downloaded app is damaged, and its dialog has no button that opens the app.
8. Known limits: there is no package for an Intel Mac.\
   With no Developer ID and no notarization, macOS refuses the first open of a downloaded app, until the user selects Open Anyway in System Settings > Privacy & Security.\
   With no code signature on Windows, SmartScreen warns at the first install.

## Third-party notices

Each package MUST carry the license texts of the third-party software in it.\
The build writes these notices from the software that the package ships, and no person edits them.\
The notices are not in the repository.\
They start with the copyright line of vvorkflow from the "License" section of `README.md` and a short statement of its license, so each package that carries them also carries the copyright of the project; `LICENSE` stays the text of the license only.\
The notices of the desktop app and of Android end with the text of `LICENSE`, so each of their packages carries a copy of the license, as sections 4 and 6 of the license ask.
The packages of the Linux engine put `LICENSE` before the notices ([Linux engine packages](#linux-engine-packages)), so their notices do not repeat it.

1. Each build of the web UI writes the notices of its packages, through `apps/desktop/scripts/notices.ts` in the Vite configuration.\
   These are the packages in the bundle of the page and in the bundle of each worker, the packages of the files that ship as they are, such as the worker of PDF.js, and the packages that the CSS entry imports.\
   They are also the parts of `src/` that have a `*.LICENSE` file next to them, such as the shapes of the file icons.\
   The entry of a package has its license files and its notice files, and also a file about third-party code in the package, such as `THIRD_PARTY_NOTICES`.\
   A package without a license file gets the standard text of its license from the pinned `spdx-license-list`.\
   When a package includes the code of another project and has no notice of it, add the license of that project as a `*.LICENSE` file next to the module that loads the package, such as `core-js.LICENSE` for PDF.js.
2. `third-party/notices.mjs` adds the notices of the Rust crates of the product for its target, from the pinned cargo-about.\
   These are the normal dependencies for that target.\
   Build scripts, test crates and the crates of this repository (`publish = false`) are not in the notices.\
   Each crate has the place of its source, which MPL-2.0 asks to tell (sections 3.1 to 3.3): its page on crates.io, or the repository of the root package of a manifest of its own.\
   The script stops when a lock file has a crate from another source than crates.io, until `third-party/about.hbs` gives the place of its source.\
   For Windows, the notices also include the license of the ConPTY binaries.\
   For Linux, they include the GStreamer plugin that the Tauri CLI puts in the package, with the crates that it includes, from its manifest and lock file in `third-party/gst-plugin-tauri/`.\
   The script stops when the Tauri CLI changes, until that folder holds the plugin of the new CLI.
3. The build of the APK adds the Android libraries of the runtime classpath of the app.\
   The pinned Licensee plugin of Gradle reports the license of each library from its POM, and fails the build on a license outside the list.\
   The `ThirdPartyNoticesTask` of `gen/android/buildSrc` gives that report and the file of each library to `third-party/notices.mjs`, before Gradle builds the Rust library, which embeds the notices again.\
   The script checks the report against the list again, stops on a library without a report, and adds the text of each license and each license or notice file inside the libraries.
4. `third-party/about.toml` lists the licenses that MAY ship, for the crates, the web packages and the Android libraries.\
   A crate or a package with a different license, or with no license, stops the build, which gives its name.\
   A web package also stops the build when a shipped file has an `SPDX-License-Identifier` outside the list, or when its notice files name a license of the GPL, EPL, CDDL or SSPL family, or a Creative Commons license with the NC, ND or SA condition.\
   The build cannot find code of another project in a package when no file of the package tells its license, so a person MUST look for such code before a new package goes in.\
   Only the owner adds a license to the list, with a reason of one line.
5. Each product has one plain-text file, `third-party-notices.txt`, in the places of this table.\
   The desktop app shows it from **Help > About vvorkflow** ([Menus](../architecture/workbench.md#menus), rule 6), and Android from the [Settings](../architecture/android.md#settings).

| Product                                | Packages                | Places of the notices                                                                                                      |
| -------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Desktop app, with its engine           | `.dmg`, NSIS and `.deb` | In the web UI of the app, and as a resource of the bundle next to the app                                                  |
| Android app                            | APK                     | In the web UI of the app, and in `assets/` of the APK                                                                      |
| [Linux engine](#linux-engine-packages) | tar.gz and `.deb`       | In `LICENSE`, after the project license, and the same text in `/usr/share/doc/<package>/copyright` of both Debian packages |

6. The Linux updater accepts only the three files of the engine archive.\
   Thus the engine has its notices in `LICENSE`, and not in a file of their own.
7. The release workflow sets `VVORKFLOW_NOTICES=required`, so a build without cargo-about fails.\
   A development build without cargo-about writes a short note in place of the notices, and its log tells this.\
   About then tells that the build has no third-party notices.\
   The engine packages always need cargo-about.
8. The `notices` job of CI writes the notices of each product for each target, and checks known entries, such as React, Tauri, tokio, the Geist fonts and the GStreamer plugin on Linux.\
   It also checks that the gate refuses the GPL crate of `third-party/fixtures/gpl-gate` and the GPL and unknown libraries of the Licensee report in `third-party/fixtures/gradle-gate`.\
   The Android job builds the APK with cargo-about, and checks that its notices have known entries and an entry for each library of the runtime classpath.\
   Vitest tests check the gate of the web packages with licenses that it MUST accept and refuse, and build a small app with a package that only its page, only its worker, or only a file that ships as it is uses.

## Version labels

The server build script computes the display label for the app and the engine.\
Each release job that builds the app or engine MUST set `VVORKFLOW_RELEASE_TAG` to the tag from release-please.\
The build checks this tag against the version in the Tauri configuration and uses that version without calling Git.\
Before publishing the desktop packages, the job checks the exact output of `vvorkflow-server --version`.\
A local build at the matching release tag also shows the configured version.\
For other commits, `git describe` supplies the last release tag, the number of commits since that tag and the short commit ID.\
For example, 12 commits after `v0.17.0` the label can be `0.18.0-dev.12+a1b2c3d`.\
The label uses the next minor version with patch zero.\
Without Git or a reachable release tag, the label is the configured version followed by `-dev`.

**About vvorkflow** and its **Copy** action show the labels of the app and the connected engine separately.\
**Settings > Engine** and `vvorkflow-server --version` show the engine label.\
An older engine can supply only its release number.

The label MUST stay out of the version files.\
Engine endpoints, handover order, profile selection, updates and package versions MUST continue to use the configured release.\
The label MUST NOT change protocol checks.

## Linux service files

Keep the Linux engine and its Pager command in a folder named for the configured release.
A service instance MUST always start the binary of that release.\
The [unit template](../../crates/vvorkflow-server/vvorkflow-engine@.service) is shared by the user installations.
A package MUST leave service activation and removal to the user.
An update MUST keep the earlier binary until the [previous service](../architecture/engine.md#linux-user-service) has no sessions and exits.

## Linux engine packages

CI and the release use the same [build steps](../../.github/actions/engine/action.yml) on native Ubuntu 24.04 runners for x64 and ARM64.\
Each build uses the pinned Rust toolchain, the lock file, the native musl target and the configured version.
CI supplies the corresponding tag for the label check.
The release MUST use the actual release tag.\
Each binary MUST be ELF64 for its target and have no program interpreter or dynamic library dependencies.
An isolated container starts the server with the files of the archive alone.
It checks the exact version, the local greeting and the disabled listener.

Each target has a tar archive, a versioned Debian package and an exact-dependency metapackage.
The archive contains `vvorkflow-server`, `vvorkflow-engine@.service` and `LICENSE`.
`LICENSE` has the project license, and then the [third-party notices](#third-party-notices) of the engine.
The versioned package puts the same files in `/usr/lib/vvorkflow/<version>`.
Each directory and the executable have the mode 0755, and each other file 0644, whatever the umask of the build, and the check of the packages checks these modes.
Neither package installs a system unit or runs service commands.
See the [installation instructions](../guides/linux-engine.md#get-the-server).

After both builds pass, one release job checks all six packages again.
It writes `SHA256SUMS` for the packages and `engine.json` with schema 1, product `vvorkflow-server`, version, protocol and first compatible session protocol.\
Each asset has a Rust target, format (`tar.gz`, `deb` or `deb-meta`), file name, release URL, byte count, SHA-256 digest and signature name.
The archive and versioned package also give the digest of their common executable.
The manifest gives the name, URL, size, digest and signature name of the checksums file.

The signing step alone gets the updater key and password.
It signs the packages, checksums and manifest with the pinned Tauri CLI and `--app-version`.
It verifies each signature against the desktop updater key and checks the signed file name and version.\
The job uploads the packages and checksums with their signatures, then `engine.json.sig`, then `engine.json`.
A missing manifest means that this release has no published engine update yet.

The [Linux updater](../architecture/engine.md#linux-engine-updates) embeds the public key from `plugins.updater.pubkey` in `tauri.bundle.json`.
It verifies the original bytes of the latest manifest before it reads any release fields.
The release MUST use a stable semantic version.
Each URL MUST identify the corresponding file under the exact release tag.
The signed checksums MUST list all six packages in manifest order.
The client verifies the size, signature, signed name and version, and digest of each selected download.

The optional [automatic updater](../architecture/engine.md#automatic-linux-engine-updates) MUST use this same verification path for the user archive.\
The binary contains the timer and its service.\
They add no files to the archive or the Debian packages.\
CI checks the units and the offline update tests on both Linux architectures.

For a manual check, set `file` to the package name and download its matching `.sig` file.
Use the public key from a trusted checkout.
From the repository root on Linux, run these commands for each file before you install it.

```sh
jq -er '.plugins.updater.pubkey' apps/desktop/src-tauri/tauri.bundle.json | base64 --decode > engine.pub
base64 --decode < "$file.sig" > engine.minisig
minisign -V -m "$file" -p engine.pub -x engine.minisig
```

The signature MUST verify.
The trusted comment MUST name the exact file and version you chose.

## Android signing key

The owner MUST keep the [app signing key](https://developer.android.com/studio/publish/app-signing) for each update of `io.github.vulpesfacility.vvorkflow`.\
Keep this key separate from the desktop updater key.\
Use APK Signature Scheme v2 for Android 7 and 8 (API levels 24 through 27) and [v3](https://source.android.com/docs/security/features/apksigning/v3) for Android 9 and later.\
A change of key needs a signing lineage that proves the change with the old key.\
The v3 signature alone cannot replace a lost key.

1. For the first release only, use JDK 21 in a private directory outside the repository.\
   Run `keytool -genkeypair -keystore release.jks -storetype PKCS12 -alias vvorkflow -keyalg RSA -keysize 2048 -validity 10000`.\
   Enter the password at the prompt. Use the same password for the PKCS12 file and its key.
2. Check the alias and record the SHA-256 certificate fingerprint with `keytool -list -v -keystore release.jks -alias vvorkflow`.\
   Keep two offline backups in separate places.\
   Test that you can read both copies and recover the password.
3. Set the four GitHub Actions secrets for this repository.\
   Use `openssl base64 -A -in release.jks | gh secret set ANDROID_KEYSTORE_BASE64 --repo vulpes-facility/vvorkflow` to send the file without printing its contents.\
   Set `ANDROID_KEY_ALIAS` to the alias. Set `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_PASSWORD` to the password at the secret prompts.\
   Never commit a keystore, a Base64 copy or `keystore.properties`.
4. For a release, decode `ANDROID_KEYSTORE_BASE64` to `$RUNNER_TEMP/release.jks` and set `ANDROID_KEYSTORE_PATH` to that file.\
   Pass the path, alias and two password variables to `pnpm --filter @vvorkflow/desktop android:release`.\
   For a local build, use a temporary copy of the keystore and set the same four variables.\
   The release build MUST stop if a value is missing or blank, or if the keystore path does not point to a regular file.
5. Before distribution, run [`apksigner verify --verbose --print-certs`](https://developer.android.com/tools/apksigner) with the APK path.\
   Both the v2 and v3 checks MUST return `true`.\
   Check the certificate fingerprint against the one from step 2.\
   Delete the temporary keystore and clear the signing variables after the build, including on failure.
6. The Android job of the release workflow does steps 4 and 5.\
   It writes the keystore to `$RUNNER_TEMP`, gives the signing variables only to the build step, and deletes the keystore in a step that also runs after a failure.\
   The order of its uploads is the APK, after the check of its signatures, and then `android.json` with the version.\
   So the Android app tells about a release only when the release has its APK.\
   Its log shows the certificate digests of the APK.\
   Compare the SHA-256 digest with the fingerprint from step 2.
