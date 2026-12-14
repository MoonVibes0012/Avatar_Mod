package com.onisonge.vtuberforge

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.animation.AccelerateDecelerateInterpolator

/**
 * Splash screen native.
 *
 * Kenapa native, bukan HTML? WebView butuh ~400-900 ms untuk cold start
 * (inisialisasi Chromium + parse app.html). Kalau splash dibuat di HTML,
 * pengguna melihat layar hitam/kosong lebih dulu. Activity ini tampil segera
 * setelah proses Android hidup, jadi tidak ada frame kosong.
 *
 * Logo digambar di res/drawable/splash_logo.png (512x512, dibuat oleh
 * tools/make_logo.py). Tidak ada animasi berat: hanya fade + scale 0.96 -> 1.
 */
class SplashActivity : Activity() {

    private val handler = Handler(Looper.getMainLooper())
    private var launched = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_splash)

        val logo = findViewById<View>(R.id.splash_logo)
        logo.alpha = 0f
        logo.scaleX = 0.94f
        logo.scaleY = 0.94f
        logo.animate()
            .alpha(1f)
            .scaleX(1f)
            .scaleY(1f)
            .setDuration(420L)
            .setInterpolator(AccelerateDecelerateInterpolator())
            .start()

        handler.postDelayed({ go() }, SPLASH_MS)
    }

    private fun go() {
        if (launched) return
        launched = true
        startActivity(Intent(this, MainActivity::class.java))
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out)
        finish()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    companion object {
        /** Cukup untuk memuat WebView di background, tidak membuat pengguna menunggu. */
        private const val SPLASH_MS = 850L
    }
}
