package com.onisonge.vtuberforge

import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * VMC / OSC over UDP.
 *
 * Kenapa di Kotlin, bukan JS? WebView tidak bisa mengirim UDP. VMC (Virtual
 * Motion Capture) dan OSC memakai UDP, jadi paket dibangun di JS (lihat
 * js/net/vmc.js: encoder OSC lengkap dengan padding & float big-endian) lalu
 * dikirim mentah lewat bridge ini.
 *
 * Kesepakatan:
 *   - JS mengirim base64 supaya tidak ada masalah encoding biner di JNI string.
 *   - Pengiriman dilakukan di thread tunggal (bukan main thread) dan socket
 *     di-cache per tujuan, karena VMC mengirim 30-60 paket/detik.
 *   - Gagal kirim tidak pernah melempar exception ke WebView; hanya `false`.
 */
class VmcBridge {

    private val executor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "VtfVmcUdp").apply { isDaemon = true }
    }

    /** Socket per "host:port" agar tidak membuka ribuan file descriptor. */
    private val sockets = ConcurrentHashMap<String, DatagramSocket>()

    /** Alamat ter-resolve per host, menghindari DNS lookup tiap frame. */
    private val addresses = ConcurrentHashMap<String, InetAddress>()

    @JavascriptInterface
    fun available(): Boolean = true

    @JavascriptInterface
    fun send(host: String, port: Int, base64: String): Boolean {
        if (port <= 0 || port > 65535 || base64.isEmpty()) return false
        val bytes = try {
            Base64.decode(base64, Base64.NO_WRAP)
        } catch (e: IllegalArgumentException) {
            Log.w(TAG, "Paket VMC bukan base64 valid: ${e.message}")
            return false
        }
        if (bytes.size > MAX_PACKET) {
            Log.w(TAG, "Paket VMC terlalu besar (${bytes.size} byte), dibuang")
            return false
        }
        val key = "$host:$port"
        executor.execute {
            try {
                val addr = addresses.getOrPut(host) { InetAddress.getByName(host) }
                val socket = sockets.getOrPut(key) { DatagramSocket() }
                socket.send(DatagramPacket(bytes, bytes.size, addr, port))
            } catch (e: Exception) {
                Log.w(TAG, "Gagal kirim VMC ke $key: ${e.message}")
                sockets.remove(key)?.close()
            }
        }
        return true
    }

    /** Tutup semua socket (dipanggil saat activity hancur). */
    fun close() {
        sockets.values.forEach { runCatching { it.close() } }
        sockets.clear()
        addresses.clear()
        executor.shutdownNow()
    }

    companion object {
        const val BRIDGE_NAME = "VtfVmcBridge"
        private const val TAG = "VtfVmc"
        /** MTU aman untuk LAN; VMC normal < 1 KB, paket raksasa ditolak. */
        private const val MAX_PACKET = 64 * 1024
    }
}
