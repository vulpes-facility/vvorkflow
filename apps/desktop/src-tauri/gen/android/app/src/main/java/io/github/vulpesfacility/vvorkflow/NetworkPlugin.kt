package io.github.vulpesfacility.vvorkflow

import android.app.Activity
import android.os.Build
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@TauriPlugin(
    permissions = [
        Permission(
            strings = ["android.permission.ACCESS_LOCAL_NETWORK"],
            alias = "localNetwork",
        ),
    ],
)
class NetworkPlugin(activity: Activity) : Plugin(activity) {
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
