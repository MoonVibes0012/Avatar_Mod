package com.onisonge.vtuberforge

import android.Manifest
import android.app.Activity
import android.app.NativeActivity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class MainActivity : Activity() {
    companion object {
        private const val TAG_MAIN = "VTuberForge_Main"
        private const val TAG_CACHE = "VTuberForge_Cache"
        private const val TAG_NAV = "VTuberForge_Nav"
        private const val TAG_PAGE = "VTuberForge_Page"
        private const val TAG_INTENT = "VTuberForge_Intent"
        private const val TAG_TRIM = "VTuberForge_Trim"
        private const val TAG_URI = "VTuberForge_URI"
        private const val TAG_NATIVE = "VTuberForge_Native"
        private const val ENTRY_PAGE = "file:///android_asset/app.html"
        private const val FILE_CHOOSER_REQUEST_CODE = 100
        private const val CAMERA_PERMISSION_REQUEST_CODE = 101
        private const val NATIVE_PICK_REQUEST_CODE = 102
        private const val CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000L
    }

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null
    private lateinit var webView: WebView
    private lateinit var fileIoBridge: FileIoBridge
    private lateinit var webViewBridge: WebViewBridge
    private lateinit var vmcBridge: VmcBridge
    private lateinit var llmBridge: LocalLlmBridge
    private val intentIoExecutor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "VTuberForge-IntentIO").apply { isDaemon = true }
    }

    @Volatile
    private var isPageLoaded = false
    @Volatile
    private var pendingModelUrl: String? = null
    @Volatile
    private var pendingModelName: String? = null

    /**
     * Bridge kecil dari WebView ke Activity. Dipakai untuk berpindah ke NativeActivity.
     */
    inner class JsNativeBridge {
        @JavascriptInterface
        fun switchToNativeEngine() {
            runOnUiThread {
                try {
                    Log.i(TAG_NATIVE, "User meminta switch ke NativeActivity")
                    val intent = Intent(this@MainActivity, NativeActivity::class.java)
                    startActivity(intent)
                } catch (e: Exception) {
                    Log.e(TAG_NATIVE, "Gagal membuka NativeActivity: ${e.message}", e)
                    Toast.makeText(
                        this@MainActivity,
                        "Gagal membuka Native Engine: ${e.message}",
                        Toast.LENGTH_LONG
                    ).show()
                }
            }
        }

        @JavascriptInterface
        fun hasNativeModel(): Boolean {
            return nativeModelCandidates().any { it.exists() && it.length() > 0L }
        }

        @JavascriptInterface
        fun getNativeModelPath(): String {
            return nativeModelCandidates()
                .firstOrNull { it.exists() && it.length() > 0L }
                ?.absolutePath
                ?: File(filesDir, "model.bin").absolutePath
        }
    }

    /** Urutan berkas model yang dibaca Native Engine. Utama: model.bin (ekstensi diabaikan,
     *  parser Rust mendeteksi format dari magic bytes). Sisanya hanya kompatibilitas lama. */
    private fun nativeModelCandidates(): List<File> = listOf(
        File(filesDir, "model.bin"),
        File(filesDir, "model.vrm"),
        File(filesDir, "model.glb")
    )

    /** Salin model terpilih (.vrm/.glb/.gltf) ke direktori native agar Native Engine bisa membukanya.
     *  Dipakai baik oleh intent Android maupun file picker WebView. */
    private fun copyUriToNativeModel(uri: Uri, displayName: String?) {
        try {
            val name = (displayName ?: resolveDisplayName(uri)).lowercase()
            val isModel = name.endsWith(".vrm") || name.endsWith(".glb") || name.endsWith(".gltf")
            if (!isModel) {
                Log.d(TAG_NATIVE, "Bukan model (.vrm/.glb/.gltf), tidak disalin ke native path: $displayName")
                return
            }
            val dest = File(filesDir, "model.bin")
            contentResolver.openInputStream(uri)?.use { stream ->
                copyStreamBoundedToFile(stream, dest, FileIoBridge.MAX_PICK_BYTES)
            }
            Log.i(TAG_NATIVE, "Model native tersimpan: ${dest.absolutePath} (${dest.length()} bytes)")
        } catch (e: Exception) {
            Log.w(TAG_NATIVE, "Gagal menyalin ke native model path: ${e.message}", e)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN)
        WebView.setWebContentsDebuggingEnabled(true)

        cleanupOldCacheIntents()
        fileIoBridge = FileIoBridge(this)

        webView = WebView(this).apply {
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                allowFileAccess = true
                allowContentAccess = true
                allowFileAccessFromFileURLs = true
                allowUniversalAccessFromFileURLs = true
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                cacheMode = WebSettings.LOAD_DEFAULT
                useWideViewPort = true
                loadWithOverviewMode = true
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    forceDark = WebSettings.FORCE_DARK_OFF
                }
            }

            clearCache(true)
            clearHistory()
            setLayerType(WebView.LAYER_TYPE_HARDWARE, null)
            isLongClickable = false
            setOnLongClickListener { true }

            webViewBridge = WebViewBridge(
                webView = this,
                fileIoBridge = fileIoBridge,
                onRequestFilePick = { acceptMime -> openNativeDocumentPicker(acceptMime) }
            )

            llmBridge = LocalLlmBridge(this@MainActivity, this)
            addJavascriptInterface(llmBridge, LocalLlmBridge.BRIDGE_NAME)

            // VMC/OSC butuh UDP — tidak tersedia di WebView, jadi lewat Kotlin.
            vmcBridge = VmcBridge()
            addJavascriptInterface(vmcBridge, VmcBridge.BRIDGE_NAME)
            addJavascriptInterface(DebugBridge(this@MainActivity), "AndroidBridge")
            addJavascriptInterface(webViewBridge, WebViewBridge.BRIDGE_NAME)
            addJavascriptInterface(JsNativeBridge(), "VtfNativeBridge")

            webViewClient = createWebViewClient()
            webChromeClient = createWebChromeClient()
        }

        setContentView(webView)

        // Fade-in halus dari splash: WebView biasanya sudah siap dalam <1 detik,
        // jadi transisi ini menyembunyikan frame putih pertama.
        window.decorView.alpha = 0f
        window.decorView.animate().alpha(1f).setDuration(260L).start()

        webView.loadUrl(ENTRY_PAGE)
        handleIntent(intent)
        maybeAskFirstRunPermissions()
    }

    private fun openNativeDocumentPicker(acceptMime: String) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = if (acceptMime.isBlank()) "*/*" else acceptMime
            putExtra(
                Intent.EXTRA_MIME_TYPES,
                arrayOf(
                    "application/octet-stream",
                    "model/gltf-binary",
                    "image/vnd-ms.dds",
                    "image/x-dds",
                    "application/json",
                    "text/plain",
                    "*/*"
                )
            )
        }
        try {
            startActivityForResult(intent, NATIVE_PICK_REQUEST_CODE)
        } catch (e: Exception) {
            Log.e(TAG_MAIN, "Gagal membuka native document picker: ${e.message}", e)
        }
    }

    /**
     * Permintaan izin pertama kali: hanya kamera, dengan penjelasan.
     * Mikrofon & penyimpanan diminta saat fiturnya benar-benar dipakai,
     * supaya tidak ada dialog beruntun saat aplikasi dibuka.
     */
    private fun maybeAskFirstRunPermissions() {
        val prefs = getSharedPreferences("vtf.prefs", MODE_PRIVATE)
        if (prefs.getBoolean("permissions.explained", false)) return
        if (PermissionGate.cameraGranted(this)) {
            prefs.edit().putBoolean("permissions.explained", true).apply()
            return
        }
        prefs.edit().putBoolean("permissions.explained", true).apply()
        PermissionGate.explain(this, PermissionGate.Kind.CAMERA) {
            PermissionGate.request(this, PermissionGate.Kind.CAMERA) { granted ->
                Log.i(TAG_MAIN, "Izin kamera pertama kali: $granted")
            }
        }
    }

    private fun cleanupOldCacheIntents() {
        Thread {
            try {
                val now = System.currentTimeMillis()
                cacheDir.listFiles { f -> f.name.startsWith("intent_") }?.forEach { f ->
                    if (now - f.lastModified() > CACHE_MAX_AGE_MS) {
                        if (!f.delete()) {
                            Log.w(TAG_CACHE, "Gagal menghapus file cache lama: ${f.name}")
                        }
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG_CACHE, "Cache cleanup fail: ${e.message}", e)
            }
        }.start()
    }

    private fun createWebViewClient(): WebViewClient {
        return object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val targetUrl = request?.url?.toString() ?: return false
                return handleUrlNavigation(targetUrl)
            }

            @Deprecated("Deprecated in API 24")
            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                val targetUrl = url ?: return false
                return handleUrlNavigation(targetUrl)
            }

            private fun handleUrlNavigation(url: String): Boolean {
                if (
                    url.startsWith("file:///android_asset/") ||
                    url.startsWith("data:") ||
                    url.startsWith("blob:")
                ) {
                    return false
                }
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    try {
                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                        startActivity(intent)
                    } catch (e: Exception) {
                        Log.e(TAG_NAV, "Gagal membuka URL eksternal: ${e.message}", e)
                    }
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                isPageLoaded = true
                Log.d(TAG_PAGE, "Page finished: $url")

                webView.evaluateJavascript(
                    "if (typeof dbg === 'function') dbg('=== PAGE READY from Kotlin, JS exec OK ===');",
                    null
                )

                val urlToLoad = pendingModelUrl
                val nameToLoad = pendingModelName
                if (urlToLoad != null) {
                    pendingModelUrl = null
                    pendingModelName = null
                    dispatchLoadModelToJs(urlToLoad, nameToLoad)
                }
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: RenderProcessGoneDetail?
            ): Boolean {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    if (detail?.didCrash() == true) {
                        Toast.makeText(
                            this@MainActivity,
                            "Memori Grafis Penuh! Memuat ulang...",
                            Toast.LENGTH_LONG
                        ).show()
                        pendingWebPermissionRequest?.deny()
                        pendingWebPermissionRequest = null
                        filePathCallback?.onReceiveValue(null)
                        filePathCallback = null
                        view?.destroy()
                        recreate()
                        return true
                    }
                }
                return super.onRenderProcessGone(view, detail)
            }
        }
    }

    private fun createWebChromeClient(): WebChromeClient {
        return object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
                if (
                    consoleMessage.messageLevel() == ConsoleMessage.MessageLevel.ERROR ||
                    consoleMessage.messageLevel() == ConsoleMessage.MessageLevel.WARNING
                ) {
                    Log.d(
                        "WebViewJS",
                        "${consoleMessage.message()} -- Line ${consoleMessage.lineNumber()}"
                    )
                }
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val resources = request.resources ?: emptyArray()
                val wantsVideo = resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)

                if (wantsVideo && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    val hasCameraPerm = checkSelfPermission(Manifest.permission.CAMERA) ==
                        PackageManager.PERMISSION_GRANTED
                    if (!hasCameraPerm) {
                        pendingWebPermissionRequest?.deny()
                        pendingWebPermissionRequest = request
                        requestPermissions(
                            arrayOf(Manifest.permission.CAMERA),
                            CAMERA_PERMISSION_REQUEST_CODE
                        )
                        return
                    }
                }

                try {
                    request.grant(resources)
                } catch (e: Exception) {
                    Log.e(TAG_MAIN, "Gagal grant WebView permission: ${e.message}", e)
                    try {
                        request.deny()
                    } catch (_: Exception) {
                    }
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback

                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(
                        Intent.EXTRA_MIME_TYPES,
                        arrayOf(
                            "application/octet-stream",
                            "model/gltf-binary",
                            "image/vnd-ms.dds",
                            "image/x-dds",
                            "application/json",
                            "text/plain",
                            "*/*"
                        )
                    )
                }

                return try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST_CODE)
                    true
                } catch (e: Exception) {
                    Log.e(TAG_MAIN, "Gagal membuka file chooser: ${e.message}", e)
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = null
                    false
                }
            }
        }
    }

    private fun resolveDisplayName(uri: Uri): String {
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (idx >= 0) {
                            val name = cursor.getString(idx)
                            if (!name.isNullOrBlank()) return name
                        }
                    }
                }
        } catch (e: Exception) {
            Log.d(TAG_URI, "Query DISPLAY_NAME gagal untuk $uri: ${e.message}")
        }
        val seg = uri.lastPathSegment ?: "intent_model.glb"
        return seg.substringAfterLast('/').ifBlank { "intent_model.glb" }
    }

    private fun dispatchLoadModelToJs(fileUrl: String, displayName: String? = null) {
        val quotedUrl = JSONObject.quote(fileUrl)
        val quotedName = JSONObject.quote(displayName ?: "")
        val script = """
            (function() {
                if (typeof window.loadModelFromIntent === 'function') {
                    window.loadModelFromIntent($quotedUrl, $quotedName);
                } else {
                    window.__pendingIntentModel = { url: $quotedUrl, fileName: $quotedName };
                }
            })();
        """.trimIndent()
        runOnUiThread {
            if (::webView.isInitialized && !isDestroyed) {
                webView.evaluateJavascript(script, null)
            }
        }
    }

    private fun copyStreamBoundedToFile(input: InputStream, destFile: File, maxBytes: Int) {
        val buffer = ByteArray(16 * 1024)
        var copiedBytes = 0L
        FileOutputStream(destFile).use { output ->
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                copiedBytes += read
                if (copiedBytes > maxBytes) {
                    throw IllegalArgumentException(
                        "Ukuran file intent melebihi batas maksimum (${maxBytes / (1024 * 1024)} MB)."
                    )
                }
                output.write(buffer, 0, read)
            }
            output.flush()
        }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        val uri: Uri? = when (intent?.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> {
                @Suppress("DEPRECATION")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
            }
            else -> null
        }

        uri?.let { targetUri ->
            intentIoExecutor.execute {
                var cacheFile: File? = null
                try {
                    val originalName = resolveDisplayName(targetUri)
                    val safeName = originalName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
                        .ifBlank { "intent_model.glb" }
                    val inputStream = contentResolver.openInputStream(targetUri)
                        ?: throw IllegalStateException("Tidak dapat membuka aliran data untuk URI: $targetUri")

                    val dest = File(
                        cacheDir,
                        "intent_${System.currentTimeMillis()}_$safeName"
                    )
                    cacheFile = dest

                    inputStream.use { stream ->
                        copyStreamBoundedToFile(stream, dest, FileIoBridge.MAX_PICK_BYTES)
                    }

                    if (!dest.exists() || dest.length() <= 0L) {
                        dest.delete()
                        throw IllegalStateException("File hasil salinan intent kosong.")
                    }

                    // Salin model ke filesDir/model.bin agar Native Engine bisa membukanya
                    copyUriToNativeModel(targetUri, originalName)

                    val fileUrl = "file://" + dest.absolutePath
                    if (isPageLoaded) {
                        dispatchLoadModelToJs(fileUrl, originalName)
                    } else {
                        pendingModelUrl = fileUrl
                        pendingModelName = originalName
                    }
                } catch (e: Exception) {
                    cacheFile?.delete()
                    Log.e(TAG_INTENT, "Gagal baca intent URI: ${e.message}", e)
                    runOnUiThread {
                        if (!isDestroyed) {
                            Toast.makeText(
                                this@MainActivity,
                                "Gagal membuka file eksternal: ${e.message}",
                                Toast.LENGTH_LONG
                            ).show()
                        }
                    }
                }
            }
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == PermissionGate.REQ_CAMERA ||
            requestCode == PermissionGate.REQ_MIC ||
            requestCode == PermissionGate.REQ_STORAGE
        ) {
            val granted = grantResults.isNotEmpty() &&
                grantResults[0] == PackageManager.PERMISSION_GRANTED
            PermissionGate.deliver(requestCode, granted)
            if (!granted) {
                Toast.makeText(
                    this,
                    "Izin ditolak. Fitur terkait nonaktif, aplikasi tetap bisa dipakai.",
                    Toast.LENGTH_LONG
                ).show()
            }
            return
        }
        if (requestCode == CAMERA_PERMISSION_REQUEST_CODE) {
            val webReq = pendingWebPermissionRequest
            pendingWebPermissionRequest = null
            if (webReq != null) {
                val granted = grantResults.isNotEmpty() &&
                    grantResults[0] == PackageManager.PERMISSION_GRANTED
                try {
                    if (granted) {
                        webReq.grant(webReq.resources ?: emptyArray())
                    } else {
                        webReq.deny()
                        Toast.makeText(
                            this,
                            "Izin kamera ditolak. Face tracking tidak dapat aktif.",
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                } catch (e: Exception) {
                    Log.e(TAG_MAIN, "Error menyelesaikan permission request: ${e.message}", e)
                }
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == LocalLlmBridge.PICK_REQUEST_CODE) {
            // Impor model .gguf: disalin di Kotlin, bobot tidak pernah masuk JS.
            if (::llmBridge.isInitialized) llmBridge.handlePickResult(resultCode, data)
            return
        }
        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            val callback = filePathCallback
            filePathCallback = null
            if (callback == null) return

            val results: Array<Uri>? = if (resultCode == Activity.RESULT_OK && data != null) {
                val uri = data.data
                if (uri != null) {
                    try {
                        contentResolver.takePersistableUriPermission(
                            uri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION
                        )
                    } catch (e: Exception) {
                        Log.d(TAG_URI, "Persistable permission tidak tersedia untuk URI ini: ${e.message}")
                    }
                }
                WebChromeClient.FileChooserParams.parseResult(resultCode, data)
            } else {
                null
            }
            // Model yang dip lewat pemilih file WebView juga disalin ke native path
            // agar tombol Native Engine tidak menolak model yang baru dibuka di editor.
            results?.firstOrNull()?.let { pickedUri ->
                intentIoExecutor.execute { copyUriToNativeModel(pickedUri, null) }
            }
            callback.onReceiveValue(results)
        } else if (requestCode == NATIVE_PICK_REQUEST_CODE) {
            if (resultCode == Activity.RESULT_OK && data?.data != null) {
                val pickedUri = data.data!!
                intentIoExecutor.execute {
                    copyUriToNativeModel(pickedUri, null)
                    val payload = fileIoBridge.readFileToBase64(pickedUri)
                    if (payload != null) {
                        webViewBridge.dispatchEventToJs(
                            "nativeFilePicked",
                            JSONObject()
                                .put("fileName", payload.fileName)
                                .put("mimeType", payload.mimeType)
                                .put("base64Data", payload.base64Data)
                                .put("sizeBytes", payload.sizeBytes)
                        )
                    }
                }
            }
        } else {
            @Suppress("DEPRECATION")
            super.onActivityResult(requestCode, resultCode, data)
        }
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            if (isPageLoaded) {
                webView.evaluateJavascript(
                    "if (typeof window.handleAndroidBack === 'function') { window.handleAndroidBack(); } else if (window.AndroidBridge && window.AndroidBridge.exitApp) { window.AndroidBridge.exitApp(); }",
                    null
                )
            } else {
                finishAffinity()
            }
            return true
        }
        return super.onKeyUp(keyCode, event)
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_RUNNING_LOW) {
            try {
                webView.evaluateJavascript(
                    "if (typeof window.clearUndoStack === 'function') window.clearUndoStack();",
                    null
                )
            } catch (e: Exception) {
                Log.e(TAG_TRIM, "Gagal clear undo: ${e.message}", e)
            }
        }
    }

    override fun onPause() {
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        super.onPause()
        if (::webView.isInitialized) {
            webView.onPause()
        }
    }

    override fun onResume() {
        super.onResume()
        if (::webView.isInitialized) {
            webView.onResume()
        }
    }

    override fun onDestroy() {
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        pendingWebPermissionRequest?.deny()
        pendingWebPermissionRequest = null
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null

        intentIoExecutor.shutdownNow()
        if (::webViewBridge.isInitialized) {
            webViewBridge.shutdown()
        }

        if (::webView.isInitialized) {
            webView.stopLoading()
            webView.webChromeClient = null
            webView.webViewClient = WebViewClient()
            webView.removeJavascriptInterface("AndroidBridge")
            webView.removeJavascriptInterface(WebViewBridge.BRIDGE_NAME)
            if (::vmcBridge.isInitialized) vmcBridge.close()
            webView.removeJavascriptInterface("VtfNativeBridge")
            webView.destroy()
        }
        super.onDestroy()
    }
}