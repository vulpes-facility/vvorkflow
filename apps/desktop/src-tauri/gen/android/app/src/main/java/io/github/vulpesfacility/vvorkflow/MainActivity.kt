package io.github.vulpesfacility.vvorkflow

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Bundle
import android.view.View
import android.view.ViewConfiguration
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

class MainActivity : TauriActivity() {
    private var updateKeyboard: ((Configuration) -> Unit)? = null

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        updateKeyboard?.invoke(newConfig)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        // The window can fold or gain a keyboard without replacing the
        // activity. Keep the input connection for composition and handwriting.
        val ime = WindowInsetsCompat.Type.ime()
        val controller = WindowInsetsControllerCompat(window, webView)
        var physical = false
        var script: ScriptHandler? = null
        val atStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        val origins = setOf("http://tauri.localhost", "https://tauri.localhost")
        updateKeyboard = { config ->
            val attached = config.keyboard == Configuration.KEYBOARD_QWERTY &&
                config.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO
            if (physical != attached) {
                physical = attached
                if (attached) controller.hide(ime)
                val state = "window.__VV_HARD_KEYBOARD__ = $attached;"
                if (atStart) {
                    script?.remove()
                    script = WebViewCompat.addDocumentStartJavaScript(webView, state, origins)
                }
                webView.evaluateJavascript(
                    state + "window.dispatchEvent(new Event('vvorkflow-keyboard'));",
                    null,
                )
            }
        }
        updateKeyboard?.invoke(resources.configuration)
        // Pointer coordinates in the terminal are in CSS pixels. Give the
        // app the device's touch slop in the same units before it starts.
        if (atStart) {
            val slop = ViewConfiguration.get(webView.context).scaledTouchSlop
            WebViewCompat.addDocumentStartJavaScript(
                webView,
                "window.__VV_TOUCH_SLOP__ = $slop / window.devicePixelRatio;",
                origins,
            )
        }

        // Padding the decor also moves the navigation bar background over the WebView.
        val content = findViewById<View>(android.R.id.content)
        var keyboardVisible = false
        // Back can hide the IME without taking focus from the input.
        fun keyboardClosed() {
            webView.evaluateJavascript(
                "window.dispatchEvent(new Event('vvorkflow-ime-hidden'))",
                null,
            )
        }

        // The inset can disappear for a frame while the IME opens. Telling
        // the page that it closed would make WebView cancel the show.
        var opening: WindowInsetsAnimationCompat? = null
        ViewCompat.setWindowInsetsAnimationCallback(
            content,
            object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                override fun onPrepare(animation: WindowInsetsAnimationCompat) {
                    if (!keyboardVisible && animation.typeMask and ime != 0) opening = animation
                }

                override fun onProgress(
                    insets: WindowInsetsCompat,
                    runningAnimations: MutableList<WindowInsetsAnimationCompat>,
                ): WindowInsetsCompat {
                    // The layout can still report a hidden keyboard on the last
                    // frame of a successful show. If Back interrupted the show,
                    // the final animation frame must also be hidden.
                    if (!keyboardVisible && !insets.isVisible(ime) &&
                        runningAnimations.any { it === opening && it.fraction == 1f }
                    ) {
                        opening = null
                        keyboardClosed()
                    }
                    return insets
                }

                override fun onEnd(animation: WindowInsetsAnimationCompat) {
                    if (opening === animation) opening = null
                }
            },
        )
        // Android can briefly hide the IME while the window rotates or resizes.
        val windowChanges = ActivityInfo.CONFIG_ORIENTATION or ActivityInfo.CONFIG_SCREEN_SIZE or
            ActivityInfo.CONFIG_SMALLEST_SCREEN_SIZE or ActivityInfo.CONFIG_SCREEN_LAYOUT
        val layout = Configuration(resources.configuration)
        webView.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
            layout.setTo(resources.configuration)
        }
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val safe = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    ime,
            )
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            val visible = insets.isVisible(ime)
            if (visible && physical && !keyboardVisible) controller.hide(ime)
            val resized = (layout.diff(resources.configuration) and windowChanges) != 0
            if (!visible) {
                if (resized) opening = null
                else if (keyboardVisible && opening == null) keyboardClosed()
            }
            keyboardVisible = visible
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(content)
    }
}
