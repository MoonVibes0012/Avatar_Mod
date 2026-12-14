package com.onisonge.vtuberforge

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log

/**
 * Izin runtime dengan penjelasan ramah.
 *
 * Prinsip:
 *   - Jangan minta semua izin saat aplikasi dibuka. Minta hanya yang dipakai:
 *     kamera (face tracking), mikrofon (lip-sync dari suara), dan penyimpanan
 *     (impor .vrm/.gguf). Penyimpanan modern memakai Storage Access Framework,
 *     jadi READ_MEDIA_* hanya diminta untuk impor massal di perangkat lama.
 *   - Setiap permintaan didahului penjelasan singkat bahasa Indonesia, bukan
 *     dialog sistem yang muncul tiba-tiba.
 *   - Kalau ditolak, aplikasi TETAP bisa dipakai (editor, render, LLM) —
 *     hanya fitur terkait yang dimatikan, dengan pesan yang jelas.
 */
object PermissionGate {

    private const val TAG = "VtfPermissions"
    private const val REQ_BASE = 4200
    const val REQ_CAMERA = REQ_BASE + 1
    const val REQ_MIC = REQ_BASE + 2
    const val REQ_STORAGE = REQ_BASE + 3

    fun cameraGranted(activity: Activity): Boolean =
        activity.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    fun micGranted(activity: Activity): Boolean =
        activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun storageGranted(activity: Activity): Boolean {
        val perm = if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_IMAGES
        else Manifest.permission.READ_EXTERNAL_STORAGE
        return activity.checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED
    }

    /**
     * Tampilkan penjelasan lalu minta izin. `onResult` selalu dipanggil
     * (granted=false bila ditolak) supaya pemanggil tidak menggantung.
     */
    fun request(activity: Activity, kind: Kind, onResult: (Boolean) -> Unit) {
        val (perm, title, body) = when (kind) {
            Kind.CAMERA -> Triple(
                Manifest.permission.CAMERA,
                "Akses kamera",
                "Kamera dipakai untuk face tracking: wajahmu menggerakkan avatar. " +
                    "Gambar diproses di perangkat ini dan tidak pernah diunggah."
            )
            Kind.MIC -> Triple(
                Manifest.permission.RECORD_AUDIO,
                "Akses mikrofon",
                "Mikrofon dipakai untuk lip-sync otomatis dari suara dan perintah suara. " +
                    "Audio tidak direkam ke file dan tidak dikirim ke mana pun."
            )
            Kind.STORAGE -> Triple(
                if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_IMAGES
                else Manifest.permission.READ_EXTERNAL_STORAGE,
                "Akses berkas",
                "Diperlukan untuk mengimpor model avatar (.vrm/.glb) dan model AI (.gguf) " +
                    "dari folder Download."
            )
        }

        if (activity.checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED) {
            onResult(true)
            return
        }

        activity.requestPermissions(arrayOf(perm), codeFor(kind))
        PendingResults.put(codeFor(kind), onResult)
    }

    /** Dipanggil dari MainActivity.onRequestPermissionsResult. */
    fun deliver(requestCode: Int, granted: Boolean) {
        PendingResults.take(requestCode)?.invoke(granted)
    }

    fun codeFor(kind: Kind): Int = when (kind) {
        Kind.CAMERA -> REQ_CAMERA
        Kind.MIC -> REQ_MIC
        Kind.STORAGE -> REQ_STORAGE
    }

    fun explain(activity: Activity, kind: Kind, onContinue: () -> Unit) {
        val title: String
        val body: String
        when (kind) {
            Kind.CAMERA -> {
                title = "Aktifkan face tracking?"
                body = "Kamera hanya dipakai untuk melacak gerak wajah. Semua diproses lokal di perangkat ini."
            }
            Kind.MIC -> {
                title = "Aktifkan lip-sync mikrofon?"
                body = "Suara diproses lokal untuk menggerakkan mulut avatar. Tidak ada rekaman yang disimpan."
            }
            Kind.STORAGE -> {
                title = "Izinkan impor berkas?"
                body = "Untuk membuka model .vrm/.glb dan model AI .gguf dari penyimpanan."
            }
        }
        AlertDialog.Builder(activity)
            .setTitle(title)
            .setMessage(body)
            .setPositiveButton("Lanjut") { _, _ -> onContinue() }
            .setNegativeButton("Nanti") { _, _ -> }
            .show()
    }

    enum class Kind { CAMERA, MIC, STORAGE }

    /** Peta kode -> callback, dibersihkan setelah dipakai. */
    private object PendingResults {
        private val map = HashMap<Int, (Boolean) -> Unit>()

        @Synchronized
        fun put(code: Int, cb: (Boolean) -> Unit) {
            map[code] = cb
        }

        @Synchronized
        fun take(code: Int): ((Boolean) -> Unit)? = map.remove(code)
    }

    fun logDenied(kind: Kind) {
        Log.i(TAG, "Izin $kind ditolak; fitur terkait dinonaktifkan, aplikasi tetap jalan")
    }
}
