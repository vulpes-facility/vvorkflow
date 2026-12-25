package io.github.vulpesfacility.vvorkflow

import android.os.Bundle
import android.view.ViewConfiguration
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

class MainActivity : TauriActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        // Pointer coordinates in the terminal are in CSS pixels. Give the
        // app the device's touch slop in the same units before it starts.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            val slop = ViewConfiguration.get(webView.context).scaledTouchSlop
            WebViewCompat.addDocumentStartJavaScript(
                webView,
                "window.__VV_TOUCH_SLOP__ = $slop / window.devicePixelRatio;",
                setOf("http://tauri.localhost", "https://tauri.localhost"),
            )
        }

        // Keep the command row above the IME on edge-to-edge displays.
        var keyboardVisible = false
        // The IME can disappear briefly between a rotation and the next layout.
        var layoutRotation = webView.display?.rotation
        webView.addOnLayoutChangeListener { view, _, _, _, _, _, _, _, _ ->
            layoutRotation = view.display?.rotation
        }
        ViewCompat.setOnApplyWindowInsetsListener(window.decorView) { view, insets ->
            val safe = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            // Back can hide the IME without taking focus from the input.
            val visible = insets.isVisible(WindowInsetsCompat.Type.ime())
            if (keyboardVisible && !visible && view.display?.rotation == layoutRotation) {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new Event('vvorkflow-ime-hidden'))",
                    null,
                )
            }
            keyboardVisible = visible
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(window.decorView)
    }
}
