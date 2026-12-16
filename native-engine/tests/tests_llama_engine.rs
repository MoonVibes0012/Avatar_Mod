Rilis 2.1.0 sudah tuntas sampai APK, bukan cuma "belum bisa dibangun". Ringkasannya:
 
APK ter-sign benar-benar jadi
 
Artefak Ukuran Catatan 
 app-arm64-v8a-release.apk  4.457.756 B v2+v3, SHA-256  ddc0fde5…ff36cb  
 app-armeabi-v7a-release.apk  4.233.280 B v2+v3, SHA-256  21a10087…0a6fa  
 
Sertifikat:  D7:C9:F2:B5:B8:32:16:C4:8C:6E:6A:D2:E8:35:29:A4:15:AD:1E:5D:E1:88:A7:34:AB:22:DB:52:C6:2D:66:14  — cocok dengan  user_keystore.md . Keystore tidak di-regenerate;  release.keystore  +  keystore.properties  sudah dihapus dari sandbox.
 
Modul  llm/llama  (tidak ada di tree sebelumnya) — 7 berkas, 68 KB total, jauh di bawah batas 20 MB:
 
Berkas Ukuran 
 llama.rs  (Engine, switch model) 8.498 B 
 llama/context.rs  (FFI, RuntimeConfig, multipart GGUF) 24.374 B 
 llama/streaming.rs  (cancel, stops, ThinkSplitter) 13.608 B 
 llama/session.rs  (generate + catch_unwind) 11.845 B 
 llama/grammar.rs  (GBNF, validator multi-baris) 8.913 B 
 llama/sampling.rs  6.425 B 
 llama/metrics.rs  5.317 B 
 
 .so  final: 5,4 MiB (arm64) / 3,9 MiB (armv7), berisi llama.cpp statis — audit  llvm-nm  menemukan 5.044 dan 5.030 simbol  llama_* / ggml_*  (700/706 di antaranya simbol C), 2 simbol JNI, 0 kebocoran stub,  p_align 0x4000  (siap halaman 16 KB).
 
Matriks 6 model 0.1B Q1 (CPU host, greedy, seed tetap):
 
Model MB Load Gen tok/s KV reuse 
AclevoGPT-100M-Instruct IQ1_S 47 123 ms 204,3 25 
Falcon-H1-Tiny-90M IQ3_S 45,3 59 ms 139,6 0 (hibrida) 
SmolLM-135M-Instruct IQ1_S 78,5 155 ms 191,5 27 
SmolLM2-135M-Instruct IQ1_S 78,5 172 ms 173,8 27 
SmolLM2-135M (base) IQ1_S 78,5 158 ms 193,2 27 
2 model rusak (corrupt, truncated 10%) — — ditolak, 0 crash — 
 
Flash Attention: +11…12% gen tok/s pada model non-hibrida (184→204, 172→195); Falcon-H1 justru wajib FA ON — dengan FA OFF ia berhenti setelah 1 token. Ini sudah tercatat di  docs/flash_attn_bench.json .
 
Yang jujur belum tertutup: uji runtime di perangkat/emulator. Mesin ini tanpa KVM dan tanpa ADB, jadi verifikasi APK bersifat statis ( apksigner ,  unzip -l ,  readelf ,  llvm-nm ) plus Playwright 19/19. Risiko terbesar yang belum teruji:  dlopen  + GLES di Mali sungguhan.
 
Gate tooling:  run_all.js  36/36,  cargo test --lib  167 (183 dengan  llm ), integrasi  test_llama_engine  16/16, clippy  -D warnings  0,  node --check  bersih, Playwright 19/19 (0 pageerror, 0 console.error).
 
Bug Hunter menambah 14 bug nyata (BH-33…BH-46), tiga yang paling berbahaya:  android_main  demo yang mustahil dikompilasi untuk Android (memblokir seluruh  .so ), KV cache tak dibersihkan saat prefix=0 (semua prompt kedua gagal decode), dan  libc++_shared.so  tidak ikut APK (APK ter-sign tapi  dlopen  gagal di HP).
 
 VTuberForge-2.1.0-source.zip : 320 file, 3,9 MB, 0 file  .so/.apk/.gguf/.keystore/.jks/.o/.a/.rlib/.class  — sudah diverifikasi dengan  unzip -l . Semua  .so  hanya ada di dalam APK di  release-files.zip .
