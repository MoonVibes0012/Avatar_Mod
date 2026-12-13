import org.gradle.api.tasks.Exec

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.onisonge.vtuberforge"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.onisonge.vtuberforge"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"

        // Optimasi ABI untuk CPU ARM64 & ARMv7
        ndk {
            abiFilters.add("arm64-v8a")
            abiFilters.add("armeabi-v7a")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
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
