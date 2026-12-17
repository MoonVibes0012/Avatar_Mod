# ============================================================================
# ProGuard / R8 — VTuber Forge
# ============================================================================
# Prinsip: agresif untuk kode aplikasi, konservatif untuk apa pun yang
# dipanggil lewat refleksi (WebView JS interface, JNI, Android framework).

# ---------------------------------------------------------------- WebView JS
# Nama method yang diekspos ke JavaScript TIDAK boleh diubah: app.html
# memanggil window.VtfLocalLlm.request(...), VtfVmcBridge.send(...), dst.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.onisonge.vtuberforge.WebViewBridge { *; }
-keep class com.onisonge.vtuberforge.LocalLlmBridge { *; }
-keep class com.onisonge.vtuberforge.VmcBridge { *; }
-keep class com.onisonge.vtuberforge.FileIoBridge { *; }
-keep class com.onisonge.vtuberforge.DebugBridge { *; }
-keep class com.onisonge.vtuberforge.MainActivity$JsNativeBridge { *; }

# ---------------------------------------------------------------------- JNI
# Simbol Java_com_onisonge_vtuberforge_LocalLlmBridge_nativeRequest harus
# tetap ada; R8 tidak boleh menghapus/rename kelas pemiliknya.
-keepclasseswithmembernames,includedescriptorclasses class * {
    native <methods>;
}
-keep class com.onisonge.vtuberforge.LocalLlmBridge {
    native <methods>;
}

# ------------------------------------------------------- Paket aplikasi (luas)
# Aplikasi ini digerakkan JavaScript lewat WebView + JNI, jadi nama kelas dan
# method di paket aplikasi dipakai sebagai string (refleksi, addJavascriptInterface,
# Java_com_onisonge_vtuberforge_*). Rename/remove akan memutus jembatan itu.
# Konsekuensi: R8 tidak menyusutkan kelas kita sendiri — itu disengaja.
-keep class com.onisonge.vtuberforge.** { *; }
-keep interface com.onisonge.vtuberforge.** { *; }

# ------------------------------------------------------------ Android basics
-keep public class * extends android.app.Activity
-keep public class * extends android.app.Application
-keep public class * extends android.app.Service
-keep public class * extends android.content.BroadcastReceiver
-keep public class * extends android.view.View {
    public <init>(android.content.Context);
    public <init>(android.content.Context, android.util.AttributeSet);
    public <init>(android.content.Context, android.util.AttributeSet, int);
}
-keepattributes *Annotation*
-keepattributes Signature
-keepattributes InnerClasses
-keepattributes EnclosingMethod
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Java 17 / Kotlin metadata (AGP sudah menangani sebagian, ini jaring aman).
-dontwarn org.jetbrains.annotations.**
-dontwarn kotlin.**
-keep class kotlin.Metadata { *; }

# ------------------------------------------------- WebView client (BH-67)
# Thinking UI hilang di rilis bukan karena JS-nya di-shrink (aset tidak pernah
# disentuh R8), tapi karena bridge + client WebView bisa di-rename sehingga
# kelas yang dipanggil dari JS tidak lagi punya nama yang sama dengan
# `addJavascriptInterface(nama)`. Keempat aturan di bawah menutup celah itu.
-keep class * extends android.webkit.WebViewClient { *; }
-keep class * extends android.webkit.WebChromeClient { *; }
-keepattributes JavascriptInterface
-keep class org.json.** { *; }

# Kotlinx serialization (kalau nanti dipakai untuk payload bridge).
-keep class kotlinx.serialization.** { *; }
-dontwarn kotlinx.serialization.**

# WebView & Chromium memakai refleksi internal pada beberapa versi.
-dontwarn android.webkit.**
-dontwarn org.chromium.**

# JSON: aplikasi memakai org.json bawaan Android, bukan Gson, jadi tidak ada
# model yang perlu di-keep. Kalau nanti menambah library JSON, tambahkan di sini.

# Buang log verbose di rilis (pesan debug tetap muncul saat debug build).
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
}
