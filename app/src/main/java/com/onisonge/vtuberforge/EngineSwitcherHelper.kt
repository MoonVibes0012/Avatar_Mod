package com.onisonge.vtuberforge

import android.app.Activity
import android.app.NativeActivity
import android.content.Context
import android.content.Intent

enum class RenderEngineMode(val id: String, val label: String) {
    PLAYCANVAS_WEBVIEW("playcanvas", "PlayCanvas (WebView Editor)"),
    RUST_GLES3_NATIVE("rust_gles3", "Rust GLES 3.2 (Mali Native Demo)");

    companion object {
        fun fromId(id: String?): RenderEngineMode =
            entries.find { it.id == id } ?: PLAYCANVAS_WEBVIEW
    }
}

object EnginePreferences {
    private const val PREFS_NAME = "avatar_mod_engine_prefs"
    private const val KEY_SELECTED_ENGINE = "selected_engine_mode"

    fun getSelectedEngine(context: Context): RenderEngineMode {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return RenderEngineMode.fromId(prefs.getString(KEY_SELECTED_ENGINE, null))
    }

    fun setSelectedEngine(context: Context, mode: RenderEngineMode) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_SELECTED_ENGINE, mode.id)
            .apply()
    }

    /**
     * Meluncurkan Activity sesuai mode engine yang dipilih.
     * Pada mode uji coba Rust NativeActivity, MainActivity tetap dipertahankan
     * di back-stack agar tombol Back di perangkat kembali ke editor utama.
     */
    fun launchSelectedEngine(activity: Activity, mode: RenderEngineMode) {
        setSelectedEngine(activity, mode)
        when (mode) {
            RenderEngineMode.PLAYCANVAS_WEBVIEW -> {
                val intent = Intent(activity, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                }
                activity.startActivity(intent)
            }
            RenderEngineMode.RUST_GLES3_NATIVE -> {
                activity.startActivity(Intent(activity, NativeActivity::class.java))
            }
        }
    }
}