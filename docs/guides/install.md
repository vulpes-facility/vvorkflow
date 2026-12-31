# Install and start

Download the file for your system from the [latest release](https://github.com/vulpes-facility/vvorkflow/releases/latest).

| System                                   | File                                                           |
| ---------------------------------------- | -------------------------------------------------------------- |
| macOS on Apple silicon                   | `vvorkflow_<version>_aarch64.dmg`                              |
| Windows on x64                           | `vvorkflow_<version>_x64-setup.exe`                            |
| Linux on x64, as a Debian package        | `vvorkflow_<version>_amd64.deb`                                |
| Android 7.0 or later on ARM64            | `vvorkflow_<version>_arm64.apk`                                |
| Linux without a desktop, on x64 or ARM64 | See [Headless engine on Linux](linux-engine.md#get-the-server) |

There is no desktop package for other processors, such as an Intel Mac.

## macOS

1. Open the `.dmg` file and move vvorkflow to the Applications folder.
2. Open vvorkflow.\
   macOS refuses the first open, because the app has an ad-hoc signature with no Developer ID and no notarization.
3. Open **System Settings > Privacy & Security** and select **Open Anyway**.

## Windows

Run the installer.\
The installer has no code signature, so SmartScreen warns at the first install.

## Linux

In the folder of the package, set `version` to its release number without the `v` and install the package.

```sh
sudo apt install "./vvorkflow_${version}_amd64.deb"
```

The release builds this package on Ubuntu 24.04.

## Android

Open the signed APK on the device.\
Then [pair the app with a PC](android.md#pair-with-a-pc).

## Updates

The desktop app checks for an update when it starts, and the status bar shows the new version.\
The app installs only an update with a valid signature of the project.\
On Linux, the system asks for the password of an administrator.\
Running terminals [continue after an update](workspaces.md#update-the-app).

**Use the same release everywhere.**\
The desktop app, the remote engines and the Android app connect only when they use the same protocol version.\
When you update one of them, update the others too.

## Start

1. Open vvorkflow and select **Open folder…** on the Welcome tab.\
   Explorer shows the files of the folder.
2. Select **New terminal** in the **File** menu.\
   The terminal opens in a tab.
3. Install your agent, as its documentation shows.\
   Then run it in the terminal, for example `claude` or `codex`.

To let your agents exchange messages, [install the Pager plugin](pager.md#install-the-pager-plugin).
