package io.github.vulpesfacility.vvorkflow

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

private const val RELEASES = "https://github.com/vulpes-facility/vvorkflow/releases"

private val RELEASE_TAG = Regex("""v[0-9]+\.[0-9]+\.[0-9]+""")

@TauriPlugin(
    permissions = [
        Permission(
            strings = ["android.permission.ACCESS_LOCAL_NETWORK"],
            alias = "localNetwork",
        ),
    ],
)
class NetworkPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun openLink(invoke: Invoke) {
        val args = invoke.getArgs()
        val raw = args.getString("url", null) ?: return invoke.reject("Invalid web link.")
        val uri = Uri.parse(raw)
        // Android and the Rust URL parser must agree on the destination.
        if ((uri.scheme != "http" && uri.scheme != "https") ||
            uri.scheme != args.getString("scheme") ||
            uri.host.isNullOrEmpty() || uri.host != args.getString("host") ||
            uri.userInfo != null
        ) {
            invoke.reject("Invalid web link.")
            return
        }
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
            invoke.resolve()
        } catch (_: ActivityNotFoundException) {
            invoke.reject("No app can open this link.")
        }
    }

    @Command
    fun openCopy(invoke: Invoke) {
        val path = invoke.getArgs().getString("path", null)
            ?: return invoke.reject("Missing file copy.")
        val mime = invoke.getArgs().getString("mime", null)
            ?: return invoke.reject("Missing file type.")
        try {
            activity.startActivity(CopyProvider.view(activity, path, mime))
            invoke.resolve()
        } catch (_: ActivityNotFoundException) {
            invoke.reject("No app can open this file type.")
        } catch (_: Exception) {
            invoke.reject("Android could not open the file copy.")
        }
    }

    @Command
    fun openReleasePage(invoke: Invoke) {
        val args = invoke.getArgs()
        val tag = if (args.isNull("tag")) null else args.getString("tag")
        if (tag != null && !RELEASE_TAG.matches(tag)) {
            invoke.reject("Invalid release tag.")
            return
        }
        val url = if (tag == null) RELEASES else "$RELEASES/tag/$tag"
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            invoke.resolve()
        } catch (_: ActivityNotFoundException) {
            invoke.reject("No app can open the release page.")
        }
    }

    @Command
    fun connect(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < 37 || getPermissionState("localNetwork") == PermissionState.GRANTED) {
            invoke.resolve()
        } else {
            requestPermissionForAlias("localNetwork", invoke, "networkResult")
        }
    }

    @PermissionCallback
    fun networkResult(invoke: Invoke) {
        if (getPermissionState("localNetwork") == PermissionState.GRANTED) {
            invoke.resolve()
        } else {
            invoke.reject("Allow nearby devices in Android settings to connect to this PC.")
        }
    }
}
