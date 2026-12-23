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
import java.net.URI
import java.net.URISyntaxException

private const val RELEASES = "https://github.com/vulpes-facility/vvorkflow/releases"

private fun isReleasePage(url: String): Boolean {
    if (url != RELEASES && !url.startsWith("$RELEASES/")) return false
    val uri = try {
        URI(url)
    } catch (_: URISyntaxException) {
        return false
    }
    return uri.scheme == "https" && uri.rawAuthority == "github.com" &&
        uri.path.split('/').none { it == "." || it == ".." }
}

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
    fun openReleasePage(invoke: Invoke) {
        val url = invoke.getArgs().optString("url")
        if (!isReleasePage(url)) {
            invoke.reject("Invalid release page.")
            return
        }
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
