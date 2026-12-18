package com.onisonge.vtuberforge

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

/**
 * Jembatan LLM lokal: JS -> Kotlin -> Rust (JNI).
 *
 * Aturan yang dipegang:
 *  - Bobot model TIDAK pernah masuk ke JS. JS hanya mengirim teks/JSON dan
 *    menerima teks. Berkas model dipilih lewat SAF dan disalin langsung ke
 *    penyimpanan aplikasi oleh Kotlin (streaming, bukan byte array).
 *  - Semua operasi berat berjalan di executor sendiri; thread UI tidak pernah
 *    diblokir, jadi animasi tetap 60fps saat model dimuat.
 *  - Kalau pustaka native tidak ada (build tanpa NDK), setiap panggilan
 *    mengembalikan JSON error yang bisa ditampilkan sebagai toast, bukan crash.
 */
class LocalLlmBridge(
    private val activity: Activity,
    private val webView: WebView
) {
    companion object {
        private const val TAG = "VtfLlm"
        const val BRIDGE_NAME = "VtfLocalLlm"
        const val PICK_REQUEST_CODE = 4301

        @Volatile
        var nativeAvailable: Boolean = false
            private set

        /**
         * Pesan asli dari UnsatisfiedLinkError. Disimpan (bukan hanya di-log)
         * supaya panel AI bisa menampilkan sebab konkret + panduan, alih-alih
         * badge "stub" tanpa penjelasan.
         */
        @Volatile
        var nativeLoadError: String? = null
            private set

        /** Jejak urutan loadLibrary: "c++_shared:ok · playcanvas_mali_gles3:ok". */
        @Volatile
        var loadSteps: String = ""
            private set

        @JvmStatic
        external fun nativeRequest(json: String): String

        @JvmStatic
        external fun nativeVersion(): String

        /**
         * Urutan pemuatan eksplisit: libc++ dulu, lalu pustaka kita.
         *
         * Sebelumnya hanya `loadLibrary("playcanvas_mali_gles3")` yang dipanggil
         * dan berharap linker menemukan libc++_shared.so lewat DT_NEEDED. Itu
         * berhasil di sebagian perangkat, tetapi pesan gagalnya tidak bisa
         * menunjukkan langkah mana yang mati. Dengan urutan eksplisit + catatan
         * per langkah, panel AI bisa berkata "gagal di c++_shared" alih-alih
         * "native tidak tersedia".
         */
        private fun loadInOrder(): Pair<Boolean, String?> {
            val steps = mutableListOf<String>()
            var cxxError: String? = null
            try {
                System.loadLibrary("c++_shared")
                steps += "c++_shared:ok"
            } catch (t: Throwable) {
                // Tidak fatal: .so rilis bisa menautkan libc++ secara statis.
                cxxError = t.message ?: t.javaClass.simpleName
                steps += "c++_shared:gagal($cxxError)"
            }
            try {
                System.loadLibrary("playcanvas_mali_gles3")
                steps += "playcanvas_mali_gles3:ok"
            } catch (t: Throwable) {
                val msg = (t.message ?: t.javaClass.simpleName) +
                        (if (cxxError != null) " (c++_shared juga gagal: $cxxError)" else "")
                steps += "playcanvas_mali_gles3:gagal($msg)"
                loadSteps = steps.joinToString(" · ")
                return false to msg
            }
            loadSteps = steps.joinToString(" · ")
            return true to null
        }

        init {
            try {
                val loaded = loadInOrder()
                if (!loaded.first) {
                    nativeAvailable = false
                    nativeLoadError = loaded.second
                    Log.w(TAG, "Pustaka native LLM tidak tersedia: ${loaded.second} [$loadSteps]")
                } else {
                    // Version probe: loadLibrary bisa "berhasil" untuk .so tanpa
                    // simbol JNI sama sekali (mis. stub). Kalau probe gagal, anggap
                    // pustaka tidak siap daripada menampilkan status palsu.
                    val v = nativeVersion()
                    nativeAvailable = v.isNotBlank()
                    nativeLoadError = if (nativeAvailable) null else "nativeVersion() kosong — .so bukan build LLM"
                    Log.i(TAG, "Pustaka native dimuat: $v [$loadSteps]")
                }
            } catch (t: Throwable) {
                nativeAvailable = false
                nativeLoadError = (t.message ?: t.javaClass.simpleName)
                Log.w(TAG, "Pustaka native LLM tidak tersedia: ${t.message}", t)
            }
        }

        fun modelsDir(activity: Activity): File =
            File(activity.filesDir, "models").apply { if (!exists()) mkdirs() }

        /** Folder varian hasil Model Optimizer (prune/re-quant). */
        fun optimizedDir(activity: Activity): File =
            File(File(activity.filesDir, "llm"), "optimized").apply { if (!exists()) mkdirs() }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val executor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "VtfLlm-Worker").apply { isDaemon = true }
    }
    private var pendingPickCallback: String? = null
    private val installedBytes = AtomicLong(0L)

    // ------------------------------------------------------------ JS API

    /** Panggilan generik: {"op":"load"|"generate"|"unload"|"info"|"budget", ...} */
    @JavascriptInterface
    fun call(payload: String?, callbackId: String?) {
        val body = payload ?: "{\"op\":\"info\"}"
        val cb = callbackId ?: return
        if (!nativeAvailable) {
            deliver(cb, unavailableJson())
            return
        }
        executor.execute {
            val result = try {
                nativeRequest(body)
            } catch (t: Throwable) {
                Log.e(TAG, "nativeRequest gagal: ${t.message}", t)
                errorJson("native error: ${t.message}", "muat ulang aplikasi")
            }
            deliver(cb, result)
        }
    }

    /** Daftar model yang sudah diimpor (nama, ukuran, path). */
    @JavascriptInterface
    fun listModels(): String {
        val arr = JSONArray()
        modelsDir(activity).listFiles()?.sortedBy { it.name }?.forEach { f ->
            if (f.isFile) {
                arr.put(
                    JSONObject().apply {
                        put("name", f.name)
                        put("path", f.absolutePath)
                        put("bytes", f.length())
                        put("mb", Math.round(f.length() / 1048576.0 * 10) / 10.0)
                    }
                )
            }
        }
        return JSONObject().apply {
            put("ok", true)
            put("native", nativeAvailable)
            put("dir", modelsDir(activity).absolutePath)
            put("models", arr)
        }.toString()
    }

    /** Buka pemilih berkas sistem lalu salin model ke penyimpanan aplikasi. */
    @JavascriptInterface
    fun pickModel(callbackId: String?) {
        if (callbackId == null) return
        pendingPickCallback = callbackId
        mainHandler.post {
            try {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }
                activity.startActivityForResult(intent, PICK_REQUEST_CODE)
            } catch (t: Throwable) {
                pendingPickCallback = null
                deliver(callbackId, errorJson("pemilih berkas gagal dibuka", "coba lewat aplikasi Files"))
            }
        }
    }

    @JavascriptInterface
    fun deleteModel(path: String?): String {
        if (path.isNullOrBlank()) return errorJson("path kosong", "pilih model dari daftar")
        val target = File(path)
        val root = modelsDir(activity).absolutePath
        if (!target.absolutePath.startsWith(root)) {
            return errorJson("path di luar folder model", "hapus lewat Pengaturan")
        }
        val ok = runCatching { target.delete() }.getOrDefault(false)
        return JSONObject().put("ok", ok).toString()
    }

    /** Folder tujuan varian optimasi, supaya JS tidak menebak path. */
    @JavascriptInterface
    fun optimizedDir(): String {
        val dir = optimizedDir(activity)
        return JSONObject().apply {
            put("ok", true)
            put("dir", dir.absolutePath)
            put("modelsDir", modelsDir(activity).absolutePath)
        }.toString()
    }

    /** Info perangkat + status pustaka; dipakai panel Pengaturan. */
    @JavascriptInterface
    fun deviceInfo(): String {
        val rt = Runtime.getRuntime()
        return JSONObject().apply {
            put("ok", true)
            put("native", nativeAvailable)
            put("version", if (nativeAvailable) runCatching { nativeVersion() }.getOrDefault("?") else "-")
            put("heapMaxMb", rt.maxMemory() / 1048576)
            put("heapUsedMb", (rt.totalMemory() - rt.freeMemory()) / 1048576)
            put("cores", rt.availableProcessors())
            put("modelsDir", modelsDir(activity).absolutePath)
            put("optimizedDir", optimizedDir(activity).absolutePath)
            put("abi", Build.SUPPORTED_ABIS.firstOrNull() ?: "?")
            put("abis", Build.SUPPORTED_ABIS.joinToString(","))
            put("sdk", Build.VERSION.SDK_INT)
            put("pageSizeKb", runCatching {
                android.system.Os.sysconf(android.system.OsConstants._SC_PAGESIZE) / 1024
            }.getOrDefault(0))
            put("nativeLibraryDir", activity.applicationInfo.nativeLibraryDir)
            put("loadError", nativeLoadError ?: "")
            put("loadSteps", loadSteps)
            // Daftar .so + ukuran: bukti langsung apakah pustaka LLM benar-benar
            // ikut terpaket atau hanya .so kecil sisa build lama.
            put("libs", org.json.JSONArray().apply {
                val dir = File(activity.applicationInfo.nativeLibraryDir)
                (dir.listFiles() ?: emptyArray())
                    .filter { it.isFile && it.name.endsWith(".so") }
                    .sortedBy { it.name }
                    .forEach { f ->
                        put(JSONObject().put("name", f.name).put("mb", "%.2f".format(f.length() / 1048576.0)))
                    }
            })
        }.toString()
    }

    // ------------------------------------------------------------ picker

    fun handlePickResult(resultCode: Int, data: Intent?) {
        val cb = pendingPickCallback ?: return
        pendingPickCallback = null
        val uri: Uri? = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
            deliver(cb, JSONObject().put("ok", false).put("cancelled", true).toString())
            return
        }
        executor.execute {
            val result = try {
                copyModel(uri, cb)
            } catch (t: Throwable) {
                Log.e(TAG, "impor model gagal: ${t.message}", t)
                errorJson("impor gagal: ${t.message}", "pastikan ruang penyimpanan cukup")
            }
            deliver(cb, result)
        }
    }

    private fun copyModel(uri: Uri, cb: String): String {
        val resolver = activity.contentResolver
        val name = queryDisplayName(uri) ?: "model-${System.currentTimeMillis()}.gguf"
        val safeName = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
        val target = File(modelsDir(activity), safeName)
        installedBytes.set(0)
        resolver.openInputStream(uri).use { input ->
            if (input == null) return errorJson("tidak bisa membaca berkas", "coba berkas lain")
            target.outputStream().use { output ->
                val buf = ByteArray(1 shl 20)
                var lastReport = 0L
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    output.write(buf, 0, n)
                    val total = installedBytes.addAndGet(n.toLong())
                    if (total - lastReport > (48L shl 20)) {
                        lastReport = total
                        progress(cb, total)
                    }
                }
            }
        }
        return JSONObject().apply {
            put("ok", true)
            put("name", safeName)
            put("path", target.absolutePath)
            put("bytes", target.length())
            put("mb", Math.round(target.length() / 1048576.0 * 10) / 10.0)
        }.toString()
    }

    private fun queryDisplayName(uri: Uri): String? {
        return runCatching {
            activity.contentResolver.query(uri, null, null, null, null)?.use { c ->
                val idx = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                if (idx >= 0 && c.moveToFirst()) c.getString(idx) else null
            }
        }.getOrNull()
    }

    // ------------------------------------------------------------ helpers

    private fun deliver(callbackId: String, json: String) {
        val js = "window.VtfLlmHost&&window.VtfLlmHost._resolve(${JSONObject.quote(callbackId)},${JSONObject.quote(json)});"
        mainHandler.post { webView.evaluateJavascript(js, null) }
    }

    private fun progress(callbackId: String, bytes: Long) {
        val js = "window.VtfLlmHost&&window.VtfLlmHost._progress(${JSONObject.quote(callbackId)},${bytes});"
        mainHandler.post { webView.evaluateJavascript(js, null) }
    }

    private fun unavailableJson(): String = errorJson(
        "pustaka native LLM belum dibangun",
        "build dengan ./gradlew buildRustNdk (butuh Android NDK)"
    )

    private fun errorJson(msg: String, hint: String): String = JSONObject().apply {
        put("ok", false)
        put("error", msg)
        put("hint", hint)
    }.toString()
}
