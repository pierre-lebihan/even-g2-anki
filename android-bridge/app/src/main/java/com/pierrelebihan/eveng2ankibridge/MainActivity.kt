package com.pierrelebihan.eveng2ankibridge

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.Settings
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.io.File

class MainActivity : Activity() {

    companion object {
        private const val ANKI_PERMISSION = "com.ichi2.anki.permission.READ_WRITE_DATABASE"
        private const val REQ_PERMS = 101
        private const val REQ_MEDIA_TREE = 102
    }

    private lateinit var statusText: TextView
    private lateinit var permButton: Button
    private lateinit var serviceButton: Button
    private lateinit var mediaButton: Button
    private lateinit var controllerButton: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = ScrollView(this)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (24 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad, pad, pad)
        }

        val title = TextView(this).apply {
            text = "Even G2 Anki Bridge"
            textSize = 22f
            setTextColor(Color.WHITE)
        }

        val subtitle = TextView(this).apply {
            text = "Serveur local tout-en-un (http://127.0.0.1:8765) : interface Even G2 + AnkiDroid + audio hors-ligne."
            textSize = 14f
            setTextColor(Color.LTGRAY)
            setPadding(0, 12, 0, 24)
        }

        statusText = TextView(this).apply {
            textSize = 14f
            setTextColor(Color.parseColor("#4DFF7A"))
            setPadding(0, 0, 0, 24)
        }

        permButton = Button(this).apply {
            text = "1. Autoriser l'accès à AnkiDroid"
            setOnClickListener { requestPermissionsFlow() }
        }

        serviceButton = Button(this).apply {
            setOnClickListener { toggleService() }
        }

        mediaButton = Button(this).apply {
            text = "3. Connecter le dossier AnkiDroid (audio auto)"
            setOnClickListener { pickMediaFolder() }
        }

        controllerButton = Button(this).apply {
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }
        }

        layout.addView(title)
        layout.addView(subtitle)
        layout.addView(statusText)
        layout.addView(permButton)
        layout.addView(serviceButton)
        layout.addView(mediaButton)
        layout.addView(controllerButton)
        root.addView(layout)
        setContentView(root)

        if (hasAnkiPermission() && !AnkiBridgeService.isRunning.get()) {
            startBridgeService()
            window.decorView.postDelayed({ refreshUi() }, 300)
        }
        refreshUi()
    }

    override fun onResume() {
        super.onResume()
        refreshUi()
        window.decorView.postDelayed({ refreshUi() }, 1000)
    }

    private fun hasAnkiPermission(): Boolean {
        return checkSelfPermission(ANKI_PERMISSION) == PackageManager.PERMISSION_GRANTED
    }

    private fun requestPermissionsFlow() {
        val perms = mutableListOf(ANKI_PERMISSION)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            perms.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        requestPermissions(perms.toTypedArray(), REQ_PERMS)
    }

    private fun toggleService() {
        if (AnkiBridgeService.isRunning.get()) {
            stopService(Intent(this, AnkiBridgeService::class.java))
        } else {
            startBridgeService()
        }
        window.decorView.postDelayed({ refreshUi() }, 250)
    }

    private fun startBridgeService() {
        val intent = Intent(this, AnkiBridgeService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent)
        } else {
            startService(intent)
        }
    }

    private fun pickMediaFolder() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val extRoot = Environment.getExternalStorageDirectory()
                val docId = if (File(extRoot, "AnkiDroid/collection.media").exists()) {
                    "primary:AnkiDroid/collection.media"
                } else {
                    "primary:AnkiDroid"
                }
                val initialUri = DocumentsContract.buildDocumentUri(
                    "com.android.externalstorage.documents",
                    docId
                )
                putExtra(DocumentsContract.EXTRA_INITIAL_URI, initialUri)
            }
        }
        startActivityForResult(intent, REQ_MEDIA_TREE)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_PERMS && hasAnkiPermission() && !AnkiBridgeService.isRunning.get()) {
            startBridgeService()
        }
        refreshUi()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_MEDIA_TREE && resultCode == RESULT_OK) {
            val uri: Uri? = data?.data
            if (uri != null) {
                contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                )
                getSharedPreferences(AnkiBridgeService.PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(AnkiBridgeService.PREF_MEDIA_TREE_URI, uri.toString())
                    .apply()
            }
        }
        refreshUi()
    }

    private fun countLocalMediaFiles(): Int {
        val dir = getExternalFilesDir("media") ?: return 0
        return dir.listFiles()?.size ?: 0
    }

    private fun refreshUi() {
        val ankiOk = hasAnkiPermission()
        val running = AnkiBridgeService.isRunning.get()
        val mediaUri = getSharedPreferences(AnkiBridgeService.PREFS_NAME, Context.MODE_PRIVATE)
            .getString(AnkiBridgeService.PREF_MEDIA_TREE_URI, null)
        val localCount = countLocalMediaFiles()
        val liveAnkiMediaDir = File(Environment.getExternalStorageDirectory(), "AnkiDroid/collection.media")
        val hasAllFiles = Build.VERSION.SDK_INT < Build.VERSION_CODES.R || Environment.isExternalStorageManager()
        val liveDirReady = hasAllFiles && liveAnkiMediaDir.exists() && liveAnkiMediaDir.canRead()
        val controllerActive = AnkiControllerService.isConnected.get()

        statusText.text = buildString {
            appendLine("Permission AnkiDroid : ${if (ankiOk) "OK" else "À autoriser"}")
            appendLine("Serveur HTTP 127.0.0.1:${AnkiBridgeService.PORT} : ${if (running) "ACTIF" else "Arrêté"}")
            val audioLabel = when {
                liveDirReady -> "Dossier /AnkiDroid connecté en direct ✓"
                mediaUri != null -> "Dossier AnkiDroid connecté (synchro auto) ✓"
                localCount > 0 -> "$localCount fichiers locaux prêts ✓"
                else -> "Appuyer sur (3) pour connecter le dossier"
            }
            appendLine("Audio hors-ligne : $audioLabel")
            append("Manette sans contact : ${if (controllerActive) "ACTIVE ✓" else "À activer (bouton 4)"}")
        }

        permButton.isEnabled = !ankiOk
        permButton.text = if (ankiOk) "1. AnkiDroid autorisé ✓" else "1. Autoriser l'accès à AnkiDroid"
        serviceButton.text = if (running) "2. Arrêter le pont (127.0.0.1:8765)" else "2. Démarrer le pont (127.0.0.1:8765)"
        mediaButton.text = if (liveDirReady || mediaUri != null) {
            "3. Dossier /AnkiDroid connecté ✓"
        } else {
            "3. Connecter le dossier AnkiDroid (audio auto)"
        }
        controllerButton.text = if (controllerActive) {
            "4. Manette sans contact active ✓"
        } else {
            "4. Activer manette sans toucher l'écran"
        }
    }
}
