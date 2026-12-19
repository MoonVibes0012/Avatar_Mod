# CHANGED_FILES.md — VTuber Forge 2.1.0 (v25.2)

Unggah lewat GitHub web UI, struktur folder dipertahankan. ZIP berisi hanya
berkas **M** (modified) dan **A** (added). Tidak ada berkas **D** (deleted).

| Path | Status | SHA-256 | Ringkasan |
|---|---|---|---|
| `BUG_HUNT_LOG.md` | M | `326ef56a69f60957…` | BH-104…109 |
| `CHANGED_FILES.md` | M | `24103a04c2cfb712…` | manifest delta |
| `DELETED_FILES.md` | M | `efb218cd3701ab0f…` | tidak ada berkas dihapus |
| `HANDOFF.md` | M | `fe645e489a93b984…` | §0-F toolchain, .so, status fase, bug build-blocking |
| `INCONSISTENCY_LOG.md` | M | `c886f6f328f8e5b1…` | INC-15…18 |
| `RELEASE_BUILD_NOTES.md` | M | `0f26ae322c6b6ea0…` | hasil build nyata + SHA-256 APK |
| `USER_HUNTER_LOG.md` | M | `9ef455b40afaa646…` | §5 pengujian perilaku ceroboh pada model nyata |
| `app/src/main/assets/js/ai/distill_engine.js` | M | `209bad995fa24e23…` | adaptivePlan, batas system per ukuran model |
| `app/src/main/assets/js/ai/image_to_3d_engine.js` | M | `21d00fd66fc4c1d3…` | portraitPlan proporsi |
| `app/src/main/assets/js/ai/loop_guard.js` | M | `8393b18f7be2e680…` | paraphraseLoop + karakter teks panjang |
| `app/src/main/assets/js/ai/output_guard.js` | M | `8eb70053eea187f9…` | repairBySchema + confidence |
| `app/src/main/assets/js/ai/thinking_engine.js` | M | `9dddd9b0ccca6b9d…` | planBudget/decide, prefill, stop sadar-template |
| `app/src/main/assets/js/ai/tool_call_engine.js` | M | `1bea2dc10ba2e991…` | GBNF nama↔args, ws terbatas, batch |
| `catatan_release.md` | M | `58da37cbc58f1fe6…` | sidik jari & ukuran APK diperbarui |
| `docs/distill_bench.json` | M | `8bad4507ec03fefb…` | perubahan sesi ini |
| `docs/guardrails_stress_0.1b.json` | M | `10a7c4b33246bd50…` | perubahan sesi ini |
| `docs/llama_perf_profile.json` | M | `ccee52df672a6081…` | audit .so + ukur ulang |
| `git_push_instructions.md` | M | `61396c8e7dc989a7…` | alur unggah changed-files + purge riwayat |
| `gradlew` | M | `a3648413b47ef77a…` | perubahan sesi ini |
| `native-engine/Cargo.lock` | M | `11857f4ef37e45d3…` | lock |
| `native-engine/Cargo.toml` | M | `1d3fabb7b9cfcf7e…` | serde_json |
| `native-engine/src/llm/llama.rs` | M | `b6127f8755ff2205…` | plan_route, load_reusing |
| `native-engine/src/llm/llama/context.rs` | M | `76e40995133cc5ce…` | modul llama/* (FASE 1) |
| `native-engine/src/llm/llama/grammar.rs` | M | `926be605256f3570…` | modul llama/* (FASE 1) |
| `native-engine/src/llm/llama/hardening.rs` | M | `d6a97a92f6147f6e…` | modul llama/* (FASE 1) |
| `native-engine/src/llm/llama/metrics.rs` | M | `831318226bc36564…` | modul llama/* (FASE 1) |
| `native-engine/src/llm/llama/prompt.rs` | M | `9c0f46a2726d6c25…` | modul llama/* (FASE 1) |
| `native-engine/src/llm/llama/sampling.rs` | M | `6f82af587a9f9904…` | modul llama/* (FASE 1) |
| `native-engine/src/llm/llama/session.rs` | M | `302d424a3d4a4d8c…` | modul llama/* (FASE 1) |
| `native-engine/src/llm/llama/streaming.rs` | M | `f468282eb69e53b0…` | modul llama/* (FASE 1) |
| `native-engine/src/llm/llama_backend.rs` | M | `aebefdf84fb4af81…` | uji stop idempoten |
| `tests/test_file_size.js` | M | `a0945a0028329460…` | perubahan sesi ini |
| `tools/audit_libcxx.sh` | M | `f9e71573f55d3df5…` | bit eksekusi/skrip |
| `tools/build_jar.sh` | M | `b18aebb6028d924c…` | bit eksekusi/skrip |
| `tools/check_arm_compat.sh` | M | `c8b77de4e1a3b4b1…` | bit eksekusi/skrip |
| `tools/collect_thinking_corpus.sh` | M | `ef09caacaa352f49…` | bit eksekusi/skrip |
| `tools/make_source_zip.sh` | M | `9cd40c6fa4f29f66…` | bit eksekusi/skrip |
| `tools/stage_native_libs.sh` | M | `e2cbeb292540d2c5…` | bit eksekusi/skrip |
| `tools/test_keystore_rotation.sh` | M | `97b209793213eb53…` | bit eksekusi/skrip |
| `app/src/main/res/mipmap-hdpi/ic_launcher_foreground.png` | A | `a66771c871e05c45…` | PNG foreground ikon adaptif |
| `app/src/main/res/mipmap-mdpi/ic_launcher_foreground.png` | A | `af68add01d5ef731…` | PNG foreground ikon adaptif |
| `app/src/main/res/mipmap-xhdpi/ic_launcher_foreground.png` | A | `3729d84c81246480…` | PNG foreground ikon adaptif |
| `app/src/main/res/mipmap-xxhdpi/ic_launcher_foreground.png` | A | `f275edb312ae0fa0…` | PNG foreground ikon adaptif |
| `app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png` | A | `919f2cf472503aae…` | PNG foreground ikon adaptif |
| `app/src/main/res/values/colors.xml` | A | `dd1fb51addee2c3f…` | warna ikon adaptif |
| `docs/force_features_bench.json` | A | `0611ee54a23f307e…` | overhead 0,051 ms/permintaan |
| `docs/llama_bench_qwen15b.json` | A | `e68d2d700593eb18…` | uji 5 fitur Qwen 1.5B |
| `docs/optimization_cycles.md` | A | `4b2c172d48d3c3bd…` | C-01…C-22 |
| `docs/security/release_cert.sha256` | A | `692faeb2ec8f0618…` | fingerprint sertifikat |
| `tests/test_force_features_v25.js` | A | `daae724a6d496cf9…` | 15 uji pengunci |
| `tools/bench_force_features.js` | A | `717d00058e708817…` | benchmark overhead |
| `tools/run_qwen_features.js` | A | `81d3d9506838252c…` | harness uji GGUF |

**Total: 39 modified · 13 added · 0 deleted** — ZIP 52 berkas, 0.33 MB; berkas terbesar `BUG_HUNT_LOG.md` 0.08 MB (batas 24 MB).

## Tidak ikut ZIP

| Path | Alasan |
|---|---|
| `app/src/main/jniLibs/*/libplaycanvas_mali_gles3.so` | biner build; sudah ada di APK |
| `docs/screenshots/**` | tangkapan layar uji (bukti, bukan kode) |

## Dokumen terpisah

| Berkas | Isi |
|---|---|
| `DELETED_FILES.md` | daftar berkas yang harus dihapus (kosong) |
| `git_push_instructions.md` | alur unggah + pembersihan riwayat |
| `VTuberForge-2.1.0-release-files.zip` | APK + catatan rilis |

## Verifikasi

```
unzip -l VTuberForge-2.1.0-changed-files.zip
sha256sum <berkas>   # bandingkan dengan tabel
```
