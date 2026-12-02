package com.pierrelebihan.eveng2ankibridge

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import java.util.concurrent.atomic.AtomicBoolean

class AnkiControllerService : AccessibilityService() {

    companion object {
        private const val DISPLAY_HOLD_MS = 600L

        val isConnected = AtomicBoolean(false)

        @Volatile
        var activeInstance: AnkiControllerService? = null

        fun ensureBridgeRunning(context: Context) {
            if (AnkiBridgeService.isRunning.get()) return
            val granted =
                context.checkSelfPermission("com.ichi2.anki.permission.READ_WRITE_DATABASE") ==
                    PackageManager.PERMISSION_GRANTED
            if (!granted) return
            try {
                val intent = Intent(context, AnkiBridgeService::class.java)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Exception) {
            }
        }

        private val IGNORED_DPAD_KEYS = setOf(
            KeyEvent.KEYCODE_DPAD_LEFT,
            KeyEvent.KEYCODE_DPAD_RIGHT,
            KeyEvent.KEYCODE_E,
            KeyEvent.KEYCODE_F,
        )

        private val KEY_MAP: Map<Int, Pair<String, String>> = mapOf(
            // Primary / OK / Show / Good
            KeyEvent.KEYCODE_SPACE to ("primary" to "Espace"),
            KeyEvent.KEYCODE_ENTER to ("primary" to "Entrée"),
            KeyEvent.KEYCODE_A to ("primary" to "A"),
            KeyEvent.KEYCODE_G to ("primary" to "G"),
            KeyEvent.KEYCODE_BUTTON_A to ("primary" to "A (Gamepad)"),
            // Again
            KeyEvent.KEYCODE_1 to ("again" to "1"),
            KeyEvent.KEYCODE_B to ("again" to "B"),
            KeyEvent.KEYCODE_J to ("again" to "J"),
            KeyEvent.KEYCODE_BUTTON_B to ("again" to "B (Gamepad)"),
            // Hard
            KeyEvent.KEYCODE_2 to ("hard" to "2"),
            KeyEvent.KEYCODE_Y to ("hard" to "Y"),
            KeyEvent.KEYCODE_I to ("hard" to "I"),
            KeyEvent.KEYCODE_BUTTON_Y to ("hard" to "Y (Gamepad)"),
            // Good
            KeyEvent.KEYCODE_3 to ("good" to "3"),
            // Easy
            KeyEvent.KEYCODE_4 to ("easy" to "4"),
            KeyEvent.KEYCODE_X to ("easy" to "X"),
            KeyEvent.KEYCODE_H to ("easy" to "H"),
            KeyEvent.KEYCODE_BUTTON_X to ("easy" to "X (Gamepad)"),
            // Up / Down
            KeyEvent.KEYCODE_DPAD_UP to ("up" to "↑"),
            KeyEvent.KEYCODE_W to ("up" to "W"),
            KeyEvent.KEYCODE_C to ("up" to "C"),
            KeyEvent.KEYCODE_DPAD_DOWN to ("down" to "↓"),
            KeyEvent.KEYCODE_S to ("down" to "S"),
            KeyEvent.KEYCODE_D to ("down" to "D"),
            // Undo / Previous card (L)
            KeyEvent.KEYCODE_DEL to ("undo" to "Retour"),
            KeyEvent.KEYCODE_Z to ("undo" to "Z"),
            KeyEvent.KEYCODE_U to ("undo" to "U"),
            KeyEvent.KEYCODE_L to ("undo" to "L"),
            KeyEvent.KEYCODE_K to ("undo" to "K"),
            KeyEvent.KEYCODE_BUTTON_L1 to ("undo" to "L1"),
            // Back to decks (-) & Sync (+)
            KeyEvent.KEYCODE_ESCAPE to ("decks" to "Échap"),
            KeyEvent.KEYCODE_N to ("decks" to "−"),
            KeyEvent.KEYCODE_BUTTON_SELECT to ("decks" to "Select (−)"),
            KeyEvent.KEYCODE_O to ("sync" to "+"),
            KeyEvent.KEYCODE_BUTTON_START to ("sync" to "Start (+)"),
            // Suspend (L2)
            KeyEvent.KEYCODE_FORWARD_DEL to ("suspend" to "Suppr"),
            KeyEvent.KEYCODE_P to ("suspend" to "P"),
            KeyEvent.KEYCODE_Q to ("suspend" to "Q"),
            KeyEvent.KEYCODE_BUTTON_L2 to ("suspend" to "L2"),
            // Replay audio (R2)
            KeyEvent.KEYCODE_V to ("replayAudio" to "V"),
            KeyEvent.KEYCODE_T to ("replayAudio" to "T"),
            KeyEvent.KEYCODE_R to ("replayAudio" to "R2 (K)"),
            KeyEvent.KEYCODE_BUTTON_R2 to ("replayAudio" to "R2"),
            // Toggle glasses display sleep (★ / R1 / Mode)
            KeyEvent.KEYCODE_BUTTON_R1 to ("toggleDisplay" to "R1"),
            KeyEvent.KEYCODE_M to ("toggleDisplay" to "M"),
            KeyEvent.KEYCODE_BUTTON_MODE to ("toggleDisplay" to "★ / Mode"),
            KeyEvent.KEYCODE_BUTTON_THUMBL to ("toggleDisplay" to "L3"),
            KeyEvent.KEYCODE_BUTTON_THUMBR to ("toggleDisplay" to "R3"),
            KeyEvent.KEYCODE_BUTTON_C to ("toggleDisplay" to "C (Gamepad)"),
            KeyEvent.KEYCODE_BUTTON_Z to ("toggleDisplay" to "Z (Gamepad)"),
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE to ("toggleDisplay" to "Play/Pause"),
        )

        @Volatile
        var lastUnmappedKey: String = ""
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        activeInstance = this
        isConnected.set(true)
        serviceInfo?.let { info ->
            info.flags = info.flags or AccessibilityServiceInfo.FLAG_REQUEST_FILTER_KEY_EVENTS
            serviceInfo = info
        }
        ensureBridgeRunning(this)
    }

    override fun onUnbind(intent: Intent?): Boolean {
        isConnected.set(false)
        if (activeInstance === this) {
            activeInstance = null
        }
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        isConnected.set(false)
        if (activeInstance === this) {
            activeInstance = null
        }
        super.onDestroy()
    }

    override fun onKeyEvent(event: KeyEvent): Boolean {
        if (!AnkiBridgeService.isInputClientActive()) {
            return false
        }
        if (event.keyCode in IGNORED_DPAD_KEYS) {
            return true
        }
        val mapped = KEY_MAP[event.keyCode]
        if (mapped == null) {
            if (event.action == KeyEvent.ACTION_DOWN) {
                lastUnmappedKey = "${KeyEvent.keyCodeToString(event.keyCode)} (${event.keyCode}) from ${event.device?.name ?: "?"}"
                android.util.Log.i("EvenG2AnkiKeys", "Unmapped key: $lastUnmappedKey")
            }
            return false
        }
        // Decide on release so a held R2 toggles the display without replaying audio first.
        if (mapped.first == "replayAudio") {
            if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) {
                if (event.eventTime - event.downTime >= DISPLAY_HOLD_MS) {
                    AnkiBridgeService.pushControllerAction("toggleDisplay", "R2 (appui long)")
                } else {
                    AnkiBridgeService.pushControllerAction(mapped.first, mapped.second)
                }
            }
            return true
        }
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            AnkiBridgeService.pushControllerAction(mapped.first, mapped.second)
        }
        return true
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event?.packageName?.toString() == "com.even.sg" && !AnkiBridgeService.isRunning.get()) {
            ensureBridgeRunning(this)
        }
    }

    override fun onInterrupt() {
        // Nothing to clean up.
    }
}
