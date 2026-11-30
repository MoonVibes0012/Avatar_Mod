package com.vtuber.forge

import android.annotation.SuppressLint
import android.app.Activity
import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.*
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

class MainActivity : AppCompatActivity() {

    companion object {
        private const val TAG = "VTuberForge"
        private const val FILE_CHOOSER_REQUEST_CODE = 1001
        private const val NATIVE_PICK_REQUEST_CODE = 1002
        private const val MAX_CACHE_FILE_BYTES = 128L * 1024L * 1024L // 128 MB
    }

    private lateinit var webView: WebView
    private lateinit var fileIoBridge: FileIoBridge
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var isLowMemoryDevice = false
    private val mainHandler = Handler(Looper.getMainLooper())

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val am = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        isLowMemoryDevice = am.isLowRamDevice || am.memoryClass <= 128
        Log.i(TAG, "Device RAM class: ${am.memoryClass}MB, LowMem: $isLowMemoryDevice")

        cleanupStaleIntentFiles()

        webView = WebView(this)
        setContentView(webView)

        fileIoBridge = FileIoBridge(this, webView)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            @Suppress("DEPRECATION")
            allowFileAccessFromFileURLs = true
            @Suppress("DEPRECATION")
            allowUniversalAccessFromFileURLs = true
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            cacheMode = WebSettings.LOAD_NO_CACHE
            databaseEnabled = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                safeBrowsingEnabled = false
            }
        }

        webView.setLayerType(WebView.LAYER_TYPE_HARDWARE, null)
        webView.addJavascriptInterface(fileIoBridge, "VTuberNativeBridge")

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback

                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    val mimeTypes = arrayOf(
                        "model/gltf-binary",
                        "model/gltf+json",
                        "application/octet-stream",
                        "application/json",
                        "text/plain",
                        "image/*"
                    )
                    putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes)
                }

                return try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(
                        Intent.createChooser(intent, "Pilih File Model / Scene"),
                        FILE_CHOOSER_REQUEST_CODE
                    )
                    true
                } catch (e: Exception) {
                    this@MainActivity.filePathCallback = null
                    Log.e(TAG, "File chooser gagal", e)
                    false
                }
            }

            override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                consoleMessage?.let {
                    if (it.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                        Log.e("WebViewConsole", "${it.message()} (${it.sourceId()}:${it.lineNumber()})")
                    }
                }
                return true
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                val scheme = uri.scheme?.lowercase() ?: return false
                if (scheme == "file" || scheme == "http" || scheme == "https" || scheme == "data" || scheme == "blob") {
                    return false
                }
                return try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                    true
                } catch (e: Exception) {
                    Log.w(TAG, "Tidak dapat membuka skema eksternal: $uri", e)
                    true
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                val jsCode = """
                    window.isAndroidLowMemory = $isLowMemoryDevice;
                    window.deviceRamClassMB = ${am.memoryClass};
                    console.log('VTuberForge: Device RAM = ${am.memoryClass}MB, LowMem = $isLowMemoryDevice');
                """.trimIndent()
                webView.evaluateJavascript(jsCode, null)
                handleIntent(intent)
            }

            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                val didCrash = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    detail?.didCrash() ?: true
                } else {
                    true
                }
                Log.e(TAG, "WebView RenderProcessGone! didCrash=$didCrash — Melakukan reload otomatis...")
                Toast.makeText(
                    this@MainActivity,
                    "GPU Memory penuh — Merestart viewport otomatis...",
                    Toast.LENGTH_LONG
                ).show()

                mainHandler.postDelayed({
                    try {
                        webView.destroy()
                    } catch (_: Exception) {}
                    recreate()
                }, 400)
                return true
            }
        }

        webView.loadUrl("file:///android_asset/index.html")
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    fun launchNativeFilePicker(acceptTypes: String) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            if (acceptTypes.isNotBlank()) {
                putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.split(",").map { it.trim() }.toTypedArray())
            }
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(intent, NATIVE_PICK_REQUEST_CODE)
        } catch (e: Exception) {
            Log.e(TAG, "Native picker gagal", e)
            notifyWebViewPickError("Gagal membuka pemilih file Android: ${e.message ?: "unknown"}")
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)

        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            val results = if (resultCode == Activity.RESULT_OK && data?.data != null) {
                arrayOf(data.data!!)
            } else {
                null
            }
            filePathCallback?.onReceiveValue(results)
            filePathCallback = null
        } else if (requestCode == NATIVE_PICK_REQUEST_CODE) {
            if (resultCode != Activity.RESULT_OK || data?.data == null) {
                notifyWebViewPickError("Pemilihan file dibatalkan.")
                return
            }
            val pickedUri = data.data!!
            Thread {
                val cached = copyUriToCacheFile(pickedUri, "picked")
                mainHandler.post {
                    if (cached != null) {
                        val safeUrl = JSONObject.quote(cached.first)
                        val safeName = JSONObject.quote(cached.second)
                        val js = """
                            (function() {
                                if (typeof window.loadModelFromIntent === 'function') {
                                    window.loadModelFromIntent($safeUrl, $safeName);
                                } else {
                                    window.__pendingIntentModel = { url: $safeUrl, fileName: $safeName };
                                }
                            })();
                        """.trimIndent()
                        webView.evaluateJavascript(js, null)
                    } else {
                        val errMsg = "Gagal membaca file atau ukuran melebihi batas 128MB."
                        Toast.makeText(this@MainActivity, errMsg, Toast.LENGTH_LONG).show()
                        notifyWebViewPickError(errMsg)
                    }
                }
            }.start()
        }
    }

    private fun notifyWebViewPickError(message: String) {
        val safeMsg = JSONObject.quote(message)
        val js = """
            (function() {
                var st = document.getElementById('status');
                if (st) st.textContent = '⚠ ' + $safeMsg;
                window.dispatchEvent(new CustomEvent('nativeFilePickError', { detail: { message: $safeMsg } }));
            })();
        """.trimIndent()
        webView.evaluateJavascript(js, null)
    }

    private fun handleIntent(intent: Intent?) {
        if (intent == null) return
        val action = intent.action
        val uri: Uri? = when (action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
            }
            else -> null
        } ?: return

        intent.data = null
        intent.removeExtra(Intent.EXTRA_STREAM)

        Thread {
            val cached = copyUriToCacheFile(uri, "intent")
            if (cached != null) {
                mainHandler.post {
                    val safeUrl = JSONObject.quote(cached.first)
                    val safeName = JSONObject.quote(cached.second)
                    val js = """
                        (function() {
                            if (typeof window.loadModelFromIntent === 'function') {
                                window.loadModelFromIntent($safeUrl, $safeName);
                            } else {
                                window.__pendingIntentModel = { url: $safeUrl, fileName: $safeName };
                            }
                        })();
                    """.trimIndent()
                    webView.evaluateJavascript(js, null)
                }
            }
        }.start()
    }

    private fun cleanupStaleIntentFiles() {
        try {
            val maxAgeMs = 24L * 60L * 60L * 1000L
            val now = System.currentTimeMillis()
            cacheDir.listFiles()?.forEach { f ->
                if (f.isFile && (f.name.startsWith("intent_") || f.name.startsWith("picked_"))) {
                    if (now - f.lastModified() > maxAgeMs) {
                        f.delete()
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Gagal membersihkan file cache lama", e)
        }
    }

    private fun copyUriToCacheFile(uri: Uri, prefix: String): Pair<String, String>? {
        return try {
            var fileName = "model_${System.currentTimeMillis()}.glb"
            contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (cursor.moveToFirst()) {
                    if (nameIndex != -1) {
                        val name = cursor.getString(nameIndex)
                        if (!name.isNullOrBlank()) fileName = name
                    }
                    if (sizeIndex != -1 && !cursor.isNull(sizeIndex)) {
                        val size = cursor.getLong(sizeIndex)
                        if (size > MAX_CACHE_FILE_BYTES) {
                            Log.w(TAG, "File terlalu besar ($size byte) untuk cache sementara")
                            return null
                        }
                    }
                }
            }

            val safeFileName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            val destFile = File(cacheDir, "${prefix}_${System.currentTimeMillis()}_$safeFileName")
            var copiedBytes = 0L

            contentResolver.openInputStream(uri)?.use { input ->
                FileOutputStream(destFile).use { output ->
                    val buffer = ByteArray(16384)
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        copiedBytes += read
                        if (copiedBytes > MAX_CACHE_FILE_BYTES) {
                            destFile.delete()
                            return null
                        }
                        output.write(buffer, 0, read)
                    }
                    output.flush()
                }
            } ?: return null

            if (copiedBytes <= 0L) {
                destFile.delete()
                return null
            }

            Pair(Uri.fromFile(destFile).toString(), fileName)
        } catch (e: Exception) {
            Log.e(TAG, "Gagal menyalin URI ke cache", e)
            null
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
            Log.w(TAG, "System onTrimMemory level=$level — Membebaskan cache memori WebView")
            webView.evaluateJavascript(
                "if (typeof window.clearUndoStack === 'function') window.clearUndoStack();",
                null
            )
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack()
        } else {
            @Suppress("DEPRECATION")
            super.onBackPressed()
        }
    }
}
