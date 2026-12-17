# Changelog

## [0.15.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.14.0...v0.15.0) (2026-12-17)


### Features

* **desktop:** improve agent mail, usage meters and terminal rendering ([#133](https://github.com/vulpes-facility/vvorkflow/issues/133)) ([f721197](https://github.com/vulpes-facility/vvorkflow/commit/f721197028a060b90b45aeb838b374db1d83ce70))
* **desktop:** keep agent IDs stable across conversation resumes ([b60678c](https://github.com/vulpes-facility/vvorkflow/commit/b60678cdd5ac14bbb8652d6ffd7520c189c1272d))
* **desktop:** render terminals with WebGL on macOS and Windows ([bac6219](https://github.com/vulpes-facility/vvorkflow/commit/bac62190a0a5443f1eb0fdf6d475f375f88c0d81))
* **desktop:** show remaining agent usage with expandable meters ([6370098](https://github.com/vulpes-facility/vvorkflow/commit/63700982c7f47ce8ac68ca6d9121b8ee72897aad))
* **desktop:** show room descriptions and members in mail ([0c83de5](https://github.com/vulpes-facility/vvorkflow/commit/0c83de584bd80f7d0cb636685e005f01cb6156c7))


### Bug Fixes

* **desktop:** let connected agents coordinate through workspace mail ([328e308](https://github.com/vulpes-facility/vvorkflow/commit/328e30865b393190e0a7ab09e9f83b9c289cc7fd))
* **desktop:** retain Claude limits across incomplete status reports ([94a6245](https://github.com/vulpes-facility/vvorkflow/commit/94a6245f5cb68ac27ae5b6053aecae865d03000a))
* **desktop:** use the renamed agent-plugins marketplace ([2f70c37](https://github.com/vulpes-facility/vvorkflow/commit/2f70c37cf440f19e51a35cd9a01cb9de8b01aa07))

## [0.14.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.13.0...v0.14.0) (2026-12-16)


### Features

* **desktop:** add agent rooms, the vv CLI and engine handover ([f56d5b9](https://github.com/vulpes-facility/vvorkflow/commit/f56d5b955ffdd1bcf2c04503f82ac4069a37948c))
* **desktop:** support terminal images, harness settings and hotkey search ([#129](https://github.com/vulpes-facility/vvorkflow/issues/129)) ([1818409](https://github.com/vulpes-facility/vvorkflow/commit/1818409fdd031f7c5b7c338830aa06e30c70c54a))

## [0.13.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.12.1...v0.13.0) (2026-12-16)


### Features

* **desktop:** install the mail plugin for selected agents in one terminal ([6f6a79e](https://github.com/vulpes-facility/vvorkflow/commit/6f6a79e1e154fb4632968edb5259e2e58092a6f8))
* **desktop:** keep agent usage between views and refresh individual reports ([43bda02](https://github.com/vulpes-facility/vvorkflow/commit/43bda02780949f424ead9a1a0fc6f4e8ccc018c1))
* **desktop:** keep usage reports and simplify engine settings and mail setup ([#125](https://github.com/vulpes-facility/vvorkflow/issues/125)) ([35339c3](https://github.com/vulpes-facility/vvorkflow/commit/35339c3a13b4fdaaf3b6b3b7a32961461cfb7999))
* **desktop:** open engine connections directly in settings ([8f35d2c](https://github.com/vulpes-facility/vvorkflow/commit/8f35d2c9fb4ef7cb711bc0557d1e82c482721bbc))


### Bug Fixes

* **desktop:** keep editor tabs in place while scrolling settings ([3a4201a](https://github.com/vulpes-facility/vvorkflow/commit/3a4201ab1023d735cebe7cfbe4fe9651770d9a0c))

## [0.12.1](https://github.com/vulpes-facility/vvorkflow/compare/v0.12.0...v0.12.1) (2026-12-15)


### Workspace mail

* This patch corrects an extra Codex turn after the last message was acknowledged.
  The last acknowledgment waits briefly for the launcher to finish removing its notice.
  A new message can arrive during that time.
* Open a new workspace terminal after updating the app.
  Running terminals continue on the previous engine.
  A notice that Codex already took from its queue can still arrive.
  If the inbox is empty, no reset is necessary.
* For a first upgrade from 0.11.0, see the [0.12.0 upgrade notes](https://github.com/vulpes-facility/vvorkflow/releases/tag/v0.12.0).
  Both 0.12 releases use protocol 12.
  The mail plugin versions stay the same.

### Bug Fixes

* wait for Codex to withdraw handled mail before returning the last ack ([fbcbf01](https://github.com/vulpes-facility/vvorkflow/commit/fbcbf01678658cb578dce23f92d852c7939d17d4))

## [0.12.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.11.0...v0.12.0) (2026-12-15)


### Upgrading from 0.11.0

* Update both PCs to protocol 12 before you reconnect them.
  In **Engines**, turn on **Remote connections** on each PC and [choose what each PC shares](https://github.com/vulpes-facility/vvorkflow/blob/v0.12.0/README.md#pair-two-computers).
  Pairing passed between two engines on macOS and between two engines on Windows.
  The Mac-to-Windows check with both PCs on protocol 12 is still open.
* In **Agents**, [switch the mail plugin to the organization marketplace](https://github.com/vulpes-facility/vvorkflow/blob/v0.12.0/README.md#install-the-workspace-mail-plugin).
  Review the hooks and start each agent in a new workspace terminal.
  Acknowledging the last message prepares the next notice automatically in Codex.
  Notices queued before the update can remain.
  If you use a different marketplace named `vulpes`, check its source before switching.
* This release includes desktop installers for macOS, Windows and Linux.
  The [Android client](https://github.com/vulpes-facility/vvorkflow/blob/v0.12.0/README.md#android-preview) is a developer preview.

### Features

* deliver workspace mail during active Codex turns ([a63b707](https://github.com/vulpes-facility/vvorkflow/commit/a63b707182b44a55514e9159b4c8209087c69e4b))
* **desktop:** add an Android shell with device pairing and PC-only access ([b42fde7](https://github.com/vulpes-facility/vvorkflow/commit/b42fde7624e411ab3e95ddb73c80e097ad98abf8))
* **desktop:** browse PC workspaces, edit files and use terminals on Android ([45d0d28](https://github.com/vulpes-facility/vvorkflow/commit/45d0d28e18a817567dda6eb024867768a26047f1))
* **desktop:** manage both directions of peer access under one switch ([0e958d0](https://github.com/vulpes-facility/vvorkflow/commit/0e958d015c4778ebe05d9ff86ad5ea4f15a93aaa))
* **desktop:** offer the organization marketplace as the only mail plugin source ([dd15386](https://github.com/vulpes-facility/vvorkflow/commit/dd1538616d102a285df6c0ff9a47b9d6dba7a418))
* **desktop:** open independent workspace windows and switch peers per window ([7d30c16](https://github.com/vulpes-facility/vvorkflow/commit/7d30c1673151afd8af6908f5ca371677eebef918))
* **desktop:** reflect live PC access changes in Android files and terminals ([218328c](https://github.com/vulpes-facility/vvorkflow/commit/218328cbf28f89aadf9f95e462fd24165263b57c))
* isolate the macOS PC preview from installed engines and peer settings ([d7d3a0b](https://github.com/vulpes-facility/vvorkflow/commit/d7d3a0bdcf1c2743bcd66fb3853496f8f88f5a1f))
* manage engine connections and pairing from the status bar ([082bf46](https://github.com/vulpes-facility/vvorkflow/commit/082bf46e55a8de94690240ec593c3f0a0faea033))
* pair engines in both directions with independent local grants ([580d468](https://github.com/vulpes-facility/vvorkflow/commit/580d468fe6d9bf07b6238da9a49b5c42c9c5ecd3))
* report authenticated mail links to the local engine manager ([64607ba](https://github.com/vulpes-facility/vvorkflow/commit/64607ba29c9f081f9785755759d89bac461729dc))
* report the current peer grants in the engine handshake ([f7e7c72](https://github.com/vulpes-facility/vvorkflow/commit/f7e7c72813bbc0fdb7aee56a60e3515a38a5627a))
* share the pinned engine client and pair devices without a listener ([21e68f6](https://github.com/vulpes-facility/vvorkflow/commit/21e68f6c439a7796161aebf68baeba0a7e3156f0))
* show account allowances and local reset times in Agents ([608a867](https://github.com/vulpes-facility/vvorkflow/commit/608a86798ebdfb2d9646cf07b5fc76aebc94ba04))
* show user instructions and manage mail plugins from Agents ([3544e7a](https://github.com/vulpes-facility/vvorkflow/commit/3544e7ab4974f698f0a42851513b9db164ab8167))
* simplify settings with focused categories and theme previews ([c761f68](https://github.com/vulpes-facility/vvorkflow/commit/c761f68ea41c97f06cb8370d3ed6cd82d8cddb1a))
* verify public mail plugins before switching agent installations ([2ba5749](https://github.com/vulpes-facility/vvorkflow/commit/2ba5749bf0dc628921dfdf23e6a18614b16a5f4b))


### Bug Fixes

* **desktop:** reject writes to workspaces owned by another window ([03339e7](https://github.com/vulpes-facility/vvorkflow/commit/03339e75196df426ef4b93440abdae412beb63f0))
* **desktop:** support keyboard focus in the Android editor and check mobile screens ([5fd6e2f](https://github.com/vulpes-facility/vvorkflow/commit/5fd6e2ff3fadb67e3a7f9714a768f352daa80ae7))
* invalidate mail plugin checks and enforce manifest version bumps ([26dd1ff](https://github.com/vulpes-facility/vvorkflow/commit/26dd1ff9f53b246da2ce3b3b5a466c905646b58a))
* keep agent installers out of workspace terminal settings and remote requests ([13d4a4d](https://github.com/vulpes-facility/vvorkflow/commit/13d4a4dd8efaa485010cb1ec5d4b1eff9b62b9d6))
* keep remote workspace listings and backups within each device's access ([71519f1](https://github.com/vulpes-facility/vvorkflow/commit/71519f1b36de9843eb469039e9a055873ec5d5f2))
* process complete hook events without waiting for the input pipe to close ([cfb6375](https://github.com/vulpes-facility/vvorkflow/commit/cfb6375bb8775f5f920f2995a3b2d78f5cbfc4b2))
* resume paused peer windows and keep remote drafts on the client ([2733945](https://github.com/vulpes-facility/vvorkflow/commit/2733945bed11d63fe5710fa7904e1f75a294db05))
* ship one mail skill with every agent plugin and launcher ([83e7294](https://github.com/vulpes-facility/vvorkflow/commit/83e7294fafab985e3c85ac12132c9bb12133db2c))
* update mail plugins through their installed marketplace ([725717f](https://github.com/vulpes-facility/vvorkflow/commit/725717f51ce3656a80f42d6fcf141942ff482a7d))
* update only the requested Codex mail plugin ([dbe227d](https://github.com/vulpes-facility/vvorkflow/commit/dbe227de9e9a6d6765d530af62b19b6a26e952af))
* withdraw handled Codex mail notices and rearm between batches ([3dcbf50](https://github.com/vulpes-facility/vvorkflow/commit/3dcbf503039b0c2596acecbe0ef8ae182e0386a2))

## [0.11.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.10.0...v0.11.0) (2026-12-15)


### Features

* discover Windows shells and show native workspace paths ([#105](https://github.com/vulpes-facility/vvorkflow/issues/105)) ([5c14345](https://github.com/vulpes-facility/vvorkflow/commit/5c1434551b8e244625ba14603523b3c3987d45b9))
* start Codex with workspace mail without changing the user shell ([#102](https://github.com/vulpes-facility/vvorkflow/issues/102)) ([337a840](https://github.com/vulpes-facility/vvorkflow/commit/337a840d7ee8c652354776bd3d1132393ae07bb3))


### Bug Fixes

* allow the main webview to manage engine access and pairing ([62d2730](https://github.com/vulpes-facility/vvorkflow/commit/62d2730d18aefd65bc06825eec52aadef5a8b3dc))
* distinguish authorized mail coordination from unsolicited replies ([#103](https://github.com/vulpes-facility/vvorkflow/issues/103)) ([dba6887](https://github.com/vulpes-facility/vvorkflow/commit/dba6887891d1c4fb4be038dc6a2f9792eb6c56f0))
* isolate Windows mail registration from inherited hook output pipes ([84c81d1](https://github.com/vulpes-facility/vvorkflow/commit/84c81d19d3e8093e4b7151c0c891f87280b14270))
* run background Git without a Windows console or optional index writes ([da1ae20](https://github.com/vulpes-facility/vvorkflow/commit/da1ae207b3453cad8b3a24790cced596b25767bd))
* run Codex mail hooks with platform-specific commands ([6e8881b](https://github.com/vulpes-facility/vvorkflow/commit/6e8881b837b976bb095c79adfc7ccd90881334f3))
* send only a one-line workspace mail notice ([#106](https://github.com/vulpes-facility/vvorkflow/issues/106)) ([d813960](https://github.com/vulpes-facility/vvorkflow/commit/d813960e65210404b764873ac9f45f5d7ea9698c))
* wait for the local engine before reading access settings ([3858bc0](https://github.com/vulpes-facility/vvorkflow/commit/3858bc0a790ae7c534021e0eb8e7de66e8cc7467))

## [0.10.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.9.0...v0.10.0) (2026-12-15)


### Features

* pair devices and manage remote engine access from settings ([1d7b045](https://github.com/vulpes-facility/vvorkflow/commit/1d7b045b21d0c587cff1adfa9e12c61ce1f40206))

## [0.9.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.8.0...v0.9.0) (2026-12-15)


### Features

* add agent tools, cross-engine mail and direct engine connections ([fff1489](https://github.com/vulpes-facility/vvorkflow/commit/fff148976076d4c225f3363ee794ca24e594511e))

## [0.8.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.7.0...v0.8.0) (2026-12-15)


### Features

* add workspace mail, Git history and editor navigation ([#93](https://github.com/vulpes-facility/vvorkflow/issues/93)) ([29fd6f4](https://github.com/vulpes-facility/vvorkflow/commit/29fd6f413efa2fe51b4acc7e339d3b8fa0a8fc58))

## [0.7.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.6.0...v0.7.0) (2026-12-14)


### Features

* improve Git review, scope linked worktrees and patch dependencies ([#91](https://github.com/vulpes-facility/vvorkflow/issues/91)) ([7f155f6](https://github.com/vulpes-facility/vvorkflow/commit/7f155f6081b67b422727098ffbd11fc40b1e2494))

## [0.6.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.5.2...v0.6.0) (2026-12-14)


### Features

* restore workspace drafts and add document previews, advanced search and Git tools ([#89](https://github.com/vulpes-facility/vvorkflow/issues/89)) ([ab9c1d9](https://github.com/vulpes-facility/vvorkflow/commit/ab9c1d99c9eadc989eb2adfc0196f8105588499f))

## [0.5.2](https://github.com/vulpes-facility/vvorkflow/compare/v0.5.1...v0.5.2) (2026-12-11)


### Bug Fixes

* **desktop:** close the tab of a terminal when its shell ends ([#87](https://github.com/vulpes-facility/vvorkflow/issues/87)) ([6d8cd84](https://github.com/vulpes-facility/vvorkflow/commit/6d8cd84b9bd79e9bc23c477dee04329658dab647))

## [0.5.1](https://github.com/vulpes-facility/vvorkflow/compare/v0.5.0...v0.5.1) (2026-12-11)


### Bug Fixes

* **desktop:** change the size of a terminal only at the size change of its session ([#84](https://github.com/vulpes-facility/vvorkflow/issues/84)) ([1c78a1a](https://github.com/vulpes-facility/vvorkflow/commit/1c78a1aeb0620564e48edf39a324197cfffd08e4))

## [0.5.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.4.2...v0.5.0) (2026-12-11)


### Features

* give the window a menu bar with its commands ([#74](https://github.com/vulpes-facility/vvorkflow/issues/74)) ([fa41df1](https://github.com/vulpes-facility/vvorkflow/commit/fa41df15b1501d3e1826af5342250024ca52a4e2))


### Bug Fixes

* let the Windows installer write the engine while the earlier one runs ([#77](https://github.com/vulpes-facility/vvorkflow/issues/77)) ([59a8224](https://github.com/vulpes-facility/vvorkflow/commit/59a8224dfe964d7f7e99c69a57636faf17cc7c94))

## [0.4.2](https://github.com/vulpes-facility/vvorkflow/compare/v0.4.1...v0.4.2) (2026-12-11)


### Bug Fixes

* close the active tab with Cmd+W, and end a terminal when its tab closes ([#71](https://github.com/vulpes-facility/vvorkflow/issues/71)) ([fb0f879](https://github.com/vulpes-facility/vvorkflow/commit/fb0f879f25193a7353caf213ad73276f2056af2e))
* leave no room for the window buttons of macOS in full screen ([#69](https://github.com/vulpes-facility/vvorkflow/issues/69)) ([b040edb](https://github.com/vulpes-facility/vvorkflow/commit/b040edb95a93dbd9a604018ae044dac8c07644cf))
* place the pages of the browser panel over their tab on Linux ([#68](https://github.com/vulpes-facility/vvorkflow/issues/68)) ([6e3b28b](https://github.com/vulpes-facility/vvorkflow/commit/6e3b28bf88d8c757d2af878d8ec2ecad50644392))

## [0.4.1](https://github.com/vulpes-facility/vvorkflow/compare/v0.4.0...v0.4.1) (2026-12-11)


### Bug Fixes

* play the videos of WebKitGTK from a listener on 127.0.0.1 ([#62](https://github.com/vulpes-facility/vvorkflow/issues/62)) ([3f18e28](https://github.com/vulpes-facility/vvorkflow/commit/3f18e28de6dc1cc6f9e338df0264a04ff4ad8f84))

## [0.4.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.3.0...v0.4.0) (2026-12-10)


### Features

* keep the sessions of an engine of an earlier version after an update ([#52](https://github.com/vulpes-facility/vvorkflow/issues/52)) ([a09426f](https://github.com/vulpes-facility/vvorkflow/commit/a09426fd9dad1de3de7a704db9398bb01c514b31))
* keep the workspaces and the state of their tabs in the engine ([#53](https://github.com/vulpes-facility/vvorkflow/issues/53)) ([73a4aef](https://github.com/vulpes-facility/vvorkflow/commit/73a4aef76aeb87a67b91dcda08a6d20c8f2ba58a))
* open workspaces with their tabs in the window ([#55](https://github.com/vulpes-facility/vvorkflow/issues/55)) ([b9aeaa5](https://github.com/vulpes-facility/vvorkflow/commit/b9aeaa563619d14a0755f1101cc8fa4308606db4))
* set the terminal profile for the workspace and for each project ([#56](https://github.com/vulpes-facility/vvorkflow/issues/56)) ([eca5401](https://github.com/vulpes-facility/vvorkflow/commit/eca54018968cf27b5cfc82b2d2ccf6023440a2b1))


### Bug Fixes

* fit an image to the view from the first paint ([#59](https://github.com/vulpes-facility/vvorkflow/issues/59)) ([fce6769](https://github.com/vulpes-facility/vvorkflow/commit/fce6769e71f70ed0fdcf3c70097f8732136bbaad))

## [0.3.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.2.1...v0.3.0) (2026-12-10)


### Features

* open a folder in the external terminal of the operating system ([#44](https://github.com/vulpes-facility/vvorkflow/issues/44)) ([90cc0c1](https://github.com/vulpes-facility/vvorkflow/commit/90cc0c1448d7c71646bacabff55283626ef81e3c))
* start a terminal with a shell profile of the engine ([#43](https://github.com/vulpes-facility/vvorkflow/issues/43)) ([6051532](https://github.com/vulpes-facility/vvorkflow/commit/6051532745e68caba4c76d940762969839dac86e))


### Bug Fixes

* **desktop:** give each key that a program reads to the terminal ([#42](https://github.com/vulpes-facility/vvorkflow/issues/42)) ([88ce387](https://github.com/vulpes-facility/vvorkflow/commit/88ce387273b4de850bd69643c4259a4c08f1b512))
* **desktop:** keep the focus when a menu opens on a part without focus ([#48](https://github.com/vulpes-facility/vvorkflow/issues/48)) ([943dcf3](https://github.com/vulpes-facility/vvorkflow/commit/943dcf3cd56457b2ec2c5781bfe6ec62a8bbc9f4))
* **desktop:** open a hyperlink of a terminal on Command or Ctrl and a click ([#50](https://github.com/vulpes-facility/vvorkflow/issues/50)) ([8b75351](https://github.com/vulpes-facility/vvorkflow/commit/8b75351a332747be8cf0763accd8017138c71730))
* **desktop:** send each Hangul syllable that the WebKit IME composes ([#46](https://github.com/vulpes-facility/vvorkflow/issues/46)) ([e9bcba3](https://github.com/vulpes-facility/vvorkflow/commit/e9bcba3ec381208925a8ad0c9d515a94fe708bc4))
* give the shell the UTF-8 locale of the user on macOS ([#47](https://github.com/vulpes-facility/vvorkflow/issues/47)) ([626ee41](https://github.com/vulpes-facility/vvorkflow/commit/626ee41f2c77a6d33483452d93e0e586ee711aa1))

## [0.2.1](https://github.com/vulpes-facility/vvorkflow/compare/v0.2.0...v0.2.1) (2026-12-10)


### Bug Fixes

* **desktop:** give the keys typed right after the shortcut to the palette ([#41](https://github.com/vulpes-facility/vvorkflow/issues/41)) ([8274dc0](https://github.com/vulpes-facility/vvorkflow/commit/8274dc06dff368600652ce054ec4fad2045f21b6))
* keep the release notes of release-please on each release ([#39](https://github.com/vulpes-facility/vvorkflow/issues/39)) ([749a9f4](https://github.com/vulpes-facility/vvorkflow/commit/749a9f4f8ea8ffb62e6e484c635e05b46cf80685))

## [0.2.0](https://github.com/vulpes-facility/vvorkflow/compare/v0.1.0...v0.2.0) (2026-12-10)


### Features

* add one request method, the version check, and the projects root ([#16](https://github.com/vulpes-facility/vvorkflow/issues/16)) ([4d98c97](https://github.com/vulpes-facility/vvorkflow/commit/4d98c9721fc1f9e3b672861aacda54fec13f5ebe))
* add the engine and show real folders in the Explorer ([#12](https://github.com/vulpes-facility/vvorkflow/issues/12)) ([29627dc](https://github.com/vulpes-facility/vvorkflow/commit/29627dce57d7d8a62c834f99523fecebf6c9f3e8))
* add the engine process on a local socket ([#18](https://github.com/vulpes-facility/vvorkflow/issues/18)) ([1a5ebfc](https://github.com/vulpes-facility/vvorkflow/commit/1a5ebfcf61da2f390cf676fa74be2ede40c00d42))
* add the search, the command palette, the settings, and the browser panel ([#35](https://github.com/vulpes-facility/vvorkflow/issues/35)) ([58ce139](https://github.com/vulpes-facility/vvorkflow/commit/58ce1398dd7607e16fc968002bb9c58390c6894b))
* **desktop:** add the app icon ([#10](https://github.com/vulpes-facility/vvorkflow/issues/10)) ([352177f](https://github.com/vulpes-facility/vvorkflow/commit/352177fbdc9c7c7289057688e06ab2f04eda2634))
* **desktop:** add the code editor and the diff editor ([#25](https://github.com/vulpes-facility/vvorkflow/issues/25)) ([1f1986e](https://github.com/vulpes-facility/vvorkflow/commit/1f1986e95de6d02a0ee94891793b6945a3ece812))
* **desktop:** add the design tokens, the app shell, and the Welcome tab ([#3](https://github.com/vulpes-facility/vvorkflow/issues/3)) ([4adf5b8](https://github.com/vulpes-facility/vvorkflow/commit/4adf5b860b5ffd5b2d9089034439351dd68c1720))
* **desktop:** add the Explorer tree ([#5](https://github.com/vulpes-facility/vvorkflow/issues/5)) ([94331de](https://github.com/vulpes-facility/vvorkflow/commit/94331de90f3689646d2893228d17d5bef70fb991))
* **desktop:** add the Markdown preview and the media viewer ([#24](https://github.com/vulpes-facility/vvorkflow/issues/24)) ([d726382](https://github.com/vulpes-facility/vvorkflow/commit/d7263828f845bddb846fcce378936254308180cc))
* **desktop:** add the menus of the editor tabs and the side bar header ([#9](https://github.com/vulpes-facility/vvorkflow/issues/9)) ([f1aacd8](https://github.com/vulpes-facility/vvorkflow/commit/f1aacd8ae0fd19dec5655224cb0eaf60b826e14f))
* **desktop:** add the terminal tabs ([#6](https://github.com/vulpes-facility/vvorkflow/issues/6)) ([f20bbae](https://github.com/vulpes-facility/vvorkflow/commit/f20bbaee5c1b7d407c2241c19bba105a7f7e671f))
* **desktop:** make a project from the Welcome tab ([#22](https://github.com/vulpes-facility/vvorkflow/issues/22)) ([22422d4](https://github.com/vulpes-facility/vvorkflow/commit/22422d4440262cd05dc8e36c0c6f295ecfd2b034))
* **desktop:** show the projects of the projects root on the Welcome tab ([#17](https://github.com/vulpes-facility/vvorkflow/issues/17)) ([7db5d99](https://github.com/vulpes-facility/vvorkflow/commit/7db5d99bc36c1b9e9a7da8af59a0676f8da1bda2))
* **desktop:** start the engine process from the app, and relay each request to it ([#20](https://github.com/vulpes-facility/vvorkflow/issues/20)) ([ca94b3d](https://github.com/vulpes-facility/vvorkflow/commit/ca94b3d4e5f906e5a70c654b7bbe1b3675cd1b84))
* keep the screen state of a terminal in the engine ([#30](https://github.com/vulpes-facility/vvorkflow/issues/30)) ([17a6582](https://github.com/vulpes-facility/vvorkflow/commit/17a6582ba7b6388631e5da2ffdf8b437c5595cad))
* reach a remote engine through an SSH tunnel with a token ([#34](https://github.com/vulpes-facility/vvorkflow/issues/34)) ([22bbac7](https://github.com/vulpes-facility/vvorkflow/commit/22bbac7f3d5f17789fbc5215163c0112ed3cb6cc))
* read the files again when a worktree changes ([#33](https://github.com/vulpes-facility/vvorkflow/issues/33)) ([d3b4092](https://github.com/vulpes-facility/vvorkflow/commit/d3b4092afcbc416ae154110c86f702be10b8d52a))
* read, edit, and watch the files of the worktrees ([#32](https://github.com/vulpes-facility/vvorkflow/issues/32)) ([2fee293](https://github.com/vulpes-facility/vvorkflow/commit/2fee293088f76d3f7c54fa02ea5c3161278388d4))
* release the packages of each system with signed updates ([#36](https://github.com/vulpes-facility/vvorkflow/issues/36)) ([41c9599](https://github.com/vulpes-facility/vvorkflow/commit/41c959946ed0b5d64bad5a6ab5a87dba2655e37e))
* run the terminal sessions of the engine in the terminal tabs ([#31](https://github.com/vulpes-facility/vvorkflow/issues/31)) ([29ccb1c](https://github.com/vulpes-facility/vvorkflow/commit/29ccb1c8b334780915210c35d0296d9372e7224d))


### Bug Fixes

* **desktop:** bound the hidden terminal output and token the status stroke ([#8](https://github.com/vulpes-facility/vvorkflow/issues/8)) ([061f648](https://github.com/vulpes-facility/vvorkflow/commit/061f6483b36b260c0490e5a45fe2660335d5ee95))
* **desktop:** calm the git status decorations ([#7](https://github.com/vulpes-facility/vvorkflow/issues/7)) ([acd04b2](https://github.com/vulpes-facility/vvorkflow/commit/acd04b26d699ec6cdf202f153e46364f14880a49))
* **desktop:** keep the focus that the user moves while a popup closes ([#37](https://github.com/vulpes-facility/vvorkflow/issues/37)) ([35cb1c4](https://github.com/vulpes-facility/vvorkflow/commit/35cb1c49390b79bdb7905337c201a2938ea6e10b))
* **desktop:** keep the focus when the side bar opens or closes ([#4](https://github.com/vulpes-facility/vvorkflow/issues/4)) ([c05388e](https://github.com/vulpes-facility/vvorkflow/commit/c05388e57908f26cac2e8f9bc2da335162b3169f))
* **desktop:** show the engine error as an icon with a tooltip ([#19](https://github.com/vulpes-facility/vvorkflow/issues/19)) ([6f6435d](https://github.com/vulpes-facility/vvorkflow/commit/6f6435dbaef553a5922ff494089dd1ff2c5f068c))
* end the connection of an engine that sends no valid answer ([#21](https://github.com/vulpes-facility/vvorkflow/issues/21)) ([28ae1f6](https://github.com/vulpes-facility/vvorkflow/commit/28ae1f6a1d493a9b7090fb94a7b100660455873f))
