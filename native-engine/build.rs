use std::env;
use std::path::PathBuf;

fn main() {
    // Backend llama.cpp hanya dibangun kalau fitur `llm` aktif. Build default
    // memakai stub, jadi CI dan `cargo ndk` tidak butuh toolchain 4 GB.
    println!("cargo:rerun-if-changed=llm_shim/vtf_llm_shim.cpp");
    println!("cargo:rerun-if-env-changed=VTF_LLAMA_CPP_DIR");
    println!("cargo:rerun-if-env-changed=VTF_LLAMA_BUILD_DIR");

    if env::var_os("CARGO_FEATURE_LLM").is_none() {
        println!("cargo:rustc-cfg=vtf_llm_stub");
        return;
    }

    let llama_dir = env::var("VTF_LLAMA_CPP_DIR")
        .or_else(|_| env::var("LLAMA_CPP_DIR"))
        .unwrap_or_else(|_| "/tmp/llama.cpp".to_string());
    let llama_dir = PathBuf::from(llama_dir);
    if !llama_dir.join("include/llama.h").exists() {
        panic!(
            "llama.cpp tidak ditemukan di {}. Set VTF_LLAMA_CPP_DIR ke folder source llama.cpp.",
            llama_dir.display()
        );
    }

    let build_dir = env::var("VTF_LLAMA_BUILD_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| llama_dir.join("build"));
    if !build_dir.exists() {
        panic!(
            "build llama.cpp tidak ditemukan di {}. Jalankan: cmake -B build -DBUILD_SHARED_LIBS=OFF && cmake --build build -j",
            build_dir.display()
        );
    }

    cc::Build::new()
        .file("llm_shim/vtf_llm_shim.cpp")
        .include(llama_dir.join("include"))
        .include(llama_dir.join("ggml/include"))
        .flag_if_supported("-std=c++17")
        .warnings(false)
        .compile("vtf_llm_shim");

    println!("cargo:rustc-link-search=native={}", build_dir.display());
    for sub in ["src", "ggml/src", "ggml/src/ggml-cpu"] {
        println!("cargo:rustc-link-search=native={}", build_dir.join(sub).display());
    }
    for lib in ["llama", "ggml", "ggml-base", "ggml-cpu"] {
        println!("cargo:rustc-link-lib=static={}", lib);
    }
    // Android butuh libc++ dan log; host Linux butuh stdc++.
    let target = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target == "android" {
        println!("cargo:rustc-link-lib=dylib=c++");
        println!("cargo:rustc-link-lib=dylib=log");
    } else {
        println!("cargo:rustc-link-lib=dylib=stdc++");
        println!("cargo:rustc-link-lib=dylib=pthread");
        println!("cargo:rustc-link-lib=dylib=m");
        // llama.cpp host biasanya dibangun dengan OpenMP (ggml-cpu memakai
        // `#pragma omp parallel for`). Android memakai -DGGML_OPENMP=OFF di CI,
        // jadi runtime ini hanya diperlukan di Linux/macOS.
        println!("cargo:rustc-link-lib=dylib=gomp");
    }
}
