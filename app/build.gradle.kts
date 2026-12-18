import org.gradle.api.tasks.Exec
import java.io.FileInputStream
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.onisonge.vtuberforge"
    compileSdk = 35
    // NDK dipatok supaya hasil build lokal = CI = rilis (toolchain menentukan
    // kode NEON yang dihasilkan).
    ndkVersion = "27.2.12479018"

    defaultConfig {
        applicationId = "com.onisonge.vtuberforge"
        minSdk = 26
        targetSdk = 35
        versionCode = 210
        versionName = "2.1.0"

        // ABI diatur oleh `splits { abi { ... } }` di bawah. Menaruh
        // abiFilters di sini juga akan bentrok dengan splits (AGP error).
    }

    // ---------------------------------------------------------------------
    // Signing: template. Salin keystore.properties.example -> keystore.properties
    // lalu isi. Kalau berkas tidak ada, rilis tetap bisa di-build (unsigned)
    // supaya CI/fork tidak gagal.
    // ---------------------------------------------------------------------
    val keystorePropsFile = rootProject.file("keystore.properties")
    val keystoreProps = Properties().apply {
        if (keystorePropsFile.exists()) {
            FileInputStream(keystorePropsFile).use { load(it) }
        }
    }
    signingConfigs {
        if (keystorePropsFile.exists()) {
            create("release") {
                storeFile = file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
                // minSdk 26 -> skema v1 tidak diperlukan; v3 wajib untuk rotasi
                // kunci dan diterima semua perangkat Android 9+.
                enableV1Signing = false
                enableV2Signing = true
                enableV3Signing = true
                enableV4Signing = false
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            if (keystorePropsFile.exists()) {
                signingConfig = signingConfigs.getByName("release")
            }
            // Jangan simpan debug symbols di APK rilis.
            ndk { debugSymbolLevel = "none" }
        }
    }

    // APK per-ABI: pengguna hanya mengunduh arsitektur perangkatnya
    // (arm64 ~ separuh ukuran APK universal).
    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a", "armeabi-v7a")
            isUniversalApk = false
        }
    }

    packaging {
        resources {
            excludes += setOf(
                "META-INF/*.kotlin_module",
                "META-INF/DEPENDENCIES",
                "META-INF/LICENSE*",
                "META-INF/NOTICE*",
                "**/*.so.debug"
            )
        }
        // useLegacyPackaging = true  =>  .so diekstrak ke nativeLibraryDir saat
        // instalasi. Penting untuk llama.cpp: pustaka 6–7 MB lebih andal di-dlopen
        // dari direktori nyata (bukan mmap langsung dari dalam APK), dan
        // dlopen dari APK gagal di sebagian perangkat ARM 32-bit / Android 15
        // dengan page size 16 KB bila ELF belum align.
        jniLibs {
            useLegacyPackaging = true
        }
    }

    buildFeatures {
        buildConfig = true
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

/**
 * Build pustaka Rust (engine native + LLM lokal) memakai NDK.
 *
 *   ./gradlew buildRustNdk          (atau: VTF_BUILD_RUST=1 ./gradlew assembleDebug)
 *
 * Hasil .so disalin ke app/src/main/jniLibs/<abi>/ sehingga WebView bisa
 * memuat "playcanvas_mali_gles3" lewat System.loadLibrary.
 * Dipisah dari build normal supaya developer tanpa NDK tetap bisa build UI.
 */
// Rilis WAJIB memuat backend LLM asli: tanpa `llm`, `llm/mod.rs` menolak
// dikompilasi bersama `jni-bridge` (compile_error!) supaya APK tidak pernah
// lagi menampilkan badge "stub".
val vtfRustFeatures = (System.getenv("VTF_RUST_FEATURES") ?: "llm,jni-bridge")
val vtfNdkHome = System.getenv("ANDROID_NDK_HOME")
    ?: System.getenv("ANDROID_NDK_ROOT")
    ?: ""

tasks.register<Exec>("buildRustNdk") {
    group = "vtf"
    description = "Build Rust native engine + LLM (cargo-ndk)"
    workingDir = rootProject.file("native-engine")
    val cargoBin = File(System.getenv("HOME") ?: "/root", ".cargo/bin")
    environment("ANDROID_NDK_HOME", vtfNdkHome)
    environment("PATH", "${cargoBin.absolutePath}:${System.getenv("PATH")}")
    doFirst {
        if (vtfNdkHome.isEmpty()) {
            throw GradleException("ANDROID_NDK_HOME belum diset. Contoh: export ANDROID_NDK_HOME=\$HOME/android-ndk/android-ndk-r26c")
        }
    }
    commandLine(
        "cargo", "ndk",
        "-t", "arm64-v8a",
        "-t", "armeabi-v7a",
        "-o", rootProject.file("app/src/main/jniLibs").absolutePath,
        "build", "--release",
        "--features", vtfRustFeatures
    )
    // BH-68: tanpa langkah ini libc++_shared.so tidak pernah ikut ke APK dan
    // System.loadLibrary("playcanvas_mali_gles3") gagal di perangkat.
    doLast {
        val script = rootProject.file("tools/stage_native_libs.sh")
        if (script.exists()) {
            exec {
                commandLine("bash", script.absolutePath)
                environment("ANDROID_NDK_HOME", vtfNdkHome)
            }
        }
    }
}

/**
 * Penjaga rilis: APK tanpa .so asli pernah terkirim dan membuat panel AI
 * menampilkan "pustaka native belum dibangun". Task ini menghentikan
 * assembleRelease bila jniLibs kosong atau hanya berisi stub kecil.
 *
 *   lewati (tidak disarankan): -PVTF_ALLOW_NO_NATIVE=1
 *   audit ABI lengkap       : tools/check_arm_compat.sh
 */
tasks.register("verifyNativeLibs") {
    group = "vtf"
    description = "Pastikan jniLibs berisi .so arm64-v8a & armeabi-v7a yang realistis + libc++_shared.so"
    doLast {
        if (project.hasProperty("VTF_ALLOW_NO_NATIVE")) {
            logger.warn("VTF_ALLOW_NO_NATIVE=1 -> verifikasi jniLibs dilewati (APK tanpa LLM native)")
            return@doLast
        }
        val abis = listOf("arm64-v8a" to 3_000_000L, "armeabi-v7a" to 2_000_000L)
        val missing = mutableListOf<String>()
        abis.forEach { (abi, minBytes) ->
            val dir = rootProject.file("app/src/main/jniLibs/$abi")
            val sos = dir.listFiles { f -> f.isFile && f.name.endsWith(".so") } ?: emptyArray()
            if (sos.isEmpty()) {
                missing += "$abi: tidak ada .so (jalankan ./gradlew buildRustNdk)"
            } else if (sos.none { it.length() >= minBytes }) {
                missing += "$abi: .so terlalu kecil (<${minBytes / 1_000_000} MB) — curigai stub"
            }
            // BH-68: libc++_shared.so WAJIB ada di setiap ABI yang punya .so.
            if (sos.isNotEmpty() && !File(dir, "libc++_shared.so").exists()) {
                missing += "$abi: libc++_shared.so tidak ada → tools/stage_native_libs.sh"
            }
        }
        if (missing.isNotEmpty()) {
            throw GradleException(
                "Rilis dibatalkan:\n  " + missing.joinToString("\n  ") +
                "\n\nBangun pustaka native dulu (butuh NDK 27.2.12479018 + llama.cpp statis):" +
                "\n  ./gradlew buildRustNdk" +
                "\nAudit: tools/check_arm_compat.sh && tools/stage_native_libs.sh --check"
            )
        }
        // Verifikasi kedua: seluruh NEEDED setiap .so tersedia di lib/<abi>/.
        val script = rootProject.file("tools/stage_native_libs.sh")
        if (script.exists()) {
            exec {
                commandLine("bash", script.absolutePath, "--check",
                    rootProject.file("app/src/main/jniLibs").absolutePath)
                environment("ANDROID_NDK_HOME", vtfNdkHome)
                isIgnoreExitValue = false
            }
        }
        // ------------------------------------------------------------------
        // Audit libc++ (time bomb, BH-88): ELF machine per ABI, p_align 16 KB,
        // SHA libc++_shared.so vs NDK, rantai NEEDED, simbol C++/cxxabi & JNI,
        // dan jumlah simbol llama_/ggml_ (> 1000 = bukan stub).
        // Dulu semuanya "hijau" karena APK ter-sign rapi lalu gagal saat dlopen.
        // ------------------------------------------------------------------
        val audit = rootProject.file("tools/audit_libcxx.sh")
        if (!audit.exists()) {
            throw GradleException("tools/audit_libcxx.sh hilang — audit libc++ wajib ada untuk rilis")
        }
        val jniDir = rootProject.file("app/src/main/jniLibs")
        val pb = ProcessBuilder("bash", audit.absolutePath, "--dir", jniDir.absolutePath)
        pb.environment()["ANDROID_NDK_HOME"] = System.getenv("ANDROID_NDK_HOME") ?: ""
        pb.redirectErrorStream(true)
        val proc = pb.start()
        val auditOut = proc.inputStream.bufferedReader().use { it.readText() }
        val auditCode = proc.waitFor()
        logger.lifecycle(auditOut.trim())
        if (auditCode != 0) {
            throw GradleException("Audit libc++ gagal (exit $auditCode). Rilis dibatalkan.\n$auditOut")
        }
    }
}

tasks.matching { it.name.startsWith("assembleRelease") || it.name.startsWith("bundleRelease") }
    .configureEach { dependsOn("verifyNativeLibs") }

// Build Rust otomatis hanya bila diminta eksplisit (VTF_BUILD_RUST=1).
if (System.getenv("VTF_BUILD_RUST") == "1") {
    tasks.named("preBuild") { dependsOn("buildRustNdk") }
}
