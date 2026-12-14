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
        jniLibs {
            useLegacyPackaging = false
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
val vtfRustFeatures = (System.getenv("VTF_RUST_FEATURES") ?: "jni-bridge")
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
}

// Build Rust otomatis hanya bila diminta eksplisit (VTF_BUILD_RUST=1).
if (System.getenv("VTF_BUILD_RUST") == "1") {
    tasks.named("preBuild") { dependsOn("buildRustNdk") }
}
