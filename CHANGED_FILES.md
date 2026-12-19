# CHANGED_FILES.md — delta v2.1.0 (sesi 19 Desember 2026)

Daftar berkas yang **berubah** dibanding commit `6699e3b` (HEAD repo).
ZIP `VTuberForge-2.1.0-changed-files.zip` hanya berisi status **M** dan **A**;
berkas **D** tidak ada di ZIP dan harus dihapus manual (`DELETED_FILES.md`).

Tidak ada `.so`/`.apk`/`.aab`/`.gguf`/`.jks`/`.b64`/`node_modules`/`target`/`build`
di ZIP. Tidak ada berkas > 24 MB. SHA-256 dicetak 12 karakter; nilai penuh
dapat dihitung ulang dengan skrip di bagian bawah.

| # | Path | Status | Ukuran (byte) | SHA-256 (12) | Ringkasan |
|---|---|---|---|---|---|
| 1 | `CHANGED_FILES.md` | A | 9563 | `(self)` | BARU: manifest delta (tabel path/status/ukuran/SHA-256) |
| 2 | `DELETED_FILES.md` | A | 667 | `4802e8616ee2` | BARU: daftar berkas yang harus dihapus di GitHub |
| 3 | `LAPORAN_V24.2.md` | A | 13738 | `1794eba6f65e` | BARU: laporan akhir per fase (jujur soal APK/redroid) |
| 4 | `RELEASE_BUILD_NOTES.md` | A | 2861 | `52a7aa3b2c8a` | BARU: status build nyata + langkah build di mesin bertoolchain |
| 5 | `USER_HUNTER_LOG.md` | A | 4804 | `4b8aeded5df7` | BARU: hasil uji pengguna normal/ceroboh/temuan |
| 6 | `app/src/main/assets/js/ai/effort_engine.js` | A | 16066 | `50eff4af05f9` | BARU: mesin Pengaturan Upaya 5 tingkat (preset, override, persist, MCP) |
| 7 | `app/src/main/assets/js/ui/crash_log.js` | A | 12385 | `d9df9b979e7d` | BARU: penangkap error/rejection global + panel Diagnostik (Ctrl/Cmd+Shift+E) |
| 8 | `app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml` | A | 614 | `ec05ff6d47ee` | BARU: ikon adaptif di folder yang benar (v26) |
| 9 | `app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml` | A | 614 | `ec05ff6d47ee` | BARU: varian bulat ikon adaptif |
| 10 | `app/src/main/res/mipmap-hdpi/ic_launcher_foreground.png` | A | 10715 | `905dbd42ad5b` | — |
| 11 | `app/src/main/res/mipmap-mdpi/ic_launcher_foreground.png` | A | 5818 | `f870fa57f18e` | — |
| 12 | `app/src/main/res/mipmap-xhdpi/ic_launcher_foreground.png` | A | 16654 | `1dc25b5c6f3a` | — |
| 13 | `app/src/main/res/mipmap-xxhdpi/ic_launcher_foreground.png` | A | 31023 | `e5f4660f515e` | — |
| 14 | `app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png` | A | 47130 | `c8b0bf741465` | — |
| 15 | `app/src/main/res/values/colors.xml` | A | 353 | `f211562f9639` | BARU: ic_launcher_background #09090B |
| 16 | `docs/effort_bench.json` | A | 4475 | `7be19018c291` | BARU: hasil 5 tingkat + perbandingan dengan/tanpa GBNF |
| 17 | `docs/llama_perf_profile.json` | A | 1941 | `248daf09000f` | BARU: pp/tg, FA, KV Q8, load, RSS (mesin sesi) |
| 18 | `docs/model_dissect_deepseek_r1_qwen_1_5b.json` | A | 8730 | `cc05a2e8e05f` | BARU: metadata+tensor model uji |
| 19 | `docs/model_dissect_deepseek_r1_qwen_1_5b.md` | A | 1409 | `b815f9ed3156` | BARU: ringkasan pembedahan + rencana mixed quant |
| 20 | `docs/security/release_cert.sha256` | A | 395 | `f72c16449fc7` | BARU: sidik jari sertifikat rilis (tanpa sandi) |
| 21 | `docs/upgrade_llama_core_v24.md` | A | 4913 | `c3e3c4fcaaa7` | BARU: sebelum/sesudah 7 berkas inti + alasan |
| 22 | `git_push_instructions.md` | A | 3252 | `fc1d8147baeb` | BARU: alur unggah delta via GitHub web, purge riwayat keystore, tanpa sandi |
| 23 | `instruksi_untuk_pengguna.md` | A | 3396 | `a6f818250812` | BARU: panduan pasang/pakai (dirujuk README) |
| 24 | `native-engine/src/llm/llama/prompt.rs` | A | 8857 | `a7353e3252f7` | BARU: deteksi template chat + validasi KV/batch/ctx + saran n_ctx (murni, teruji) |
| 25 | `tests/test_crash_log.js` | A | 6594 | `73b368ebf76a` | BARU: ring buffer, guard/wrap, panel |
| 26 | `tests/test_effort_engine.js` | A | 8231 | `51d2ac617787` | BARU: mapping 5 tingkat + persist + override |
| 27 | `tests/test_effort_ui.js` | A | 8398 | `f64b1b0ed34a` | BARU: UI 3 viewport, badge, readout, MCP sinkron |
| 28 | `tests/test_file_size.js` | A | 4774 | `ff6f026c9399` | BARU: gerbang FILE_SIZE_POLICY (24 MB, ekstensi terlarang, pola sandi) |
| 29 | `tests/test_model_optimizer_load.js` | A | 6169 | `529baa1390ab` | BARU: optimize → validate → pesan jujur |
| 30 | `tests/test_nlu_no_fc.js` | A | 6833 | `6b093b60329b` | BARU: NLU tidak pernah melempar (8 masukan ekstrem, JNI mati) |
| 31 | `tests/test_user_hunter_abuse.js` | A | 7997 | `37115c45f748` | BARU: pengguna ceroboh (spam kirim, buka-tutup, tombol mati, 10k karakter) |
| 32 | `tests/test_user_hunter_fc.js` | A | 10468 | `9894f9eb1ce6` | BARU: 7 skenario FC jalur model |
| 33 | `tools/dissect_gguf.py` | A | 11175 | `34113b4ca237` | BARU: pembedahan GGUF read-only → JSON+MD |
| 34 | `tools/effort_bench.py` | A | 7594 | `1242edaecc04` | BARU: benchmark 5 tingkat dengan model nyata |
| 35 | `app/src/main/res/mipmap-hdpi/ic_launcher.xml` | D | - | `-` | DIHAPUS: adaptive-icon di folder densitas ditolak aapt |
| 36 | `app/src/main/res/mipmap-hdpi/ic_launcher_round.xml` | D | - | `-` | DIHAPUS: duplikat salah tempat |
| 37 | `BUG_HUNT_LOG.md` | M | 74309 | `8b88dd357aa7` | BH-96..BH-103 (FC, NLU, stop ganda, header, optimizer, cert, ikon) |
| 38 | `HANDOFF.md` | M | 33439 | `4e406c8a8c88` | — |
| 39 | `INCONSISTENCY_LOG.md` | M | 10672 | `9f05c3f27d39` | INC-11..INC-14 (dokumen hilang, sertifikat dicabut, handoff, libcxx) |
| 40 | `R8_RELEASE_POLICY.md` | M | 8467 | `0659dc56b62c` | tabel sertifikat diperbarui (EC:1B…), ketiga kunci lama dicabut |
| 41 | `app/src/main/assets/app.html` | M | 16048 | `4bcae6bac199` | muat crash_log.js lebih dulu, effort_engine.js setelah escalation.js |
| 42 | `app/src/main/assets/css/studio.css` | M | 42904 | `99f53d197855` | gaya badge/segmen Effort + panel crash; header 320px dipadatkan |
| 43 | `app/src/main/assets/js/ai/chat_popup.js` | M | 31218 | `a34b2a095d07` | badge Effort di header + binder buka panel; paintEffort diekspor |
| 44 | `app/src/main/assets/js/ai/local_ai.js` | M | 37402 | `f8c0f62a8b3e` | chat() jadi pintu anti-lempar; generate memakai parameter Effort; label log dibersihkan |
| 45 | `app/src/main/assets/js/ai/mcp.js` | M | 90873 | `89b360d07ed5` | tool baru effort.setLevel / effort.status / effort.setOverride |
| 46 | `app/src/main/assets/js/ui/ai_models_ui.js` | M | 76515 | `a1c0ef418bfe` | section Pengaturan Upaya, timeout per operasi, doLoad melepas model lama + try/finally |
| 47 | `app/src/main/assets/js/ui/model_optimizer_ui.js` | M | 25099 | `b79d4c4a8710` | verifikasi hasil sebelum menyatakan sukses (optimize_validate) |
| 48 | `docs/distill_bench.json` | M | 10050 | `bef1d3ec03a1` | diperbarui oleh jalannya uji (data benchmark) |
| 49 | `docs/guardrails_stress_0.1b.json` | M | 1211 | `1326eaaf6a40` | diperbarui oleh jalannya uji (data stress guardrails) |
| 50 | `gradlew` | M | 8762 | `a3648413b47e` | bit executable dipulihkan (mode 100755) |
| 51 | `native-engine/src/llm/core.rs` | M | 14832 | `545cac64d9cf` | GenerationConfig.effort |
| 52 | `native-engine/src/llm/jni_bridge.rs` | M | 35511 | `d83e5f460300` | op optimize_validate + quant_targets, effort di cfg_from, respons optimize memuat valid/valid_tensors |
| 53 | `native-engine/src/llm/llama.rs` | M | 9162 | `e7359d8670f7` | daftar modul prompt + re-export |
| 54 | `native-engine/src/llm/llama/context.rs` | M | 25770 | `e26347ecc773` | pembungkus template_for/validate_kv ke prompt.rs |
| 55 | `native-engine/src/llm/llama/grammar.rs` | M | 16954 | `c71a15683261` | cache GBNF per skema (FNV-1a), extract_json sadar-string, looks_repairable |
| 56 | `native-engine/src/llm/llama/hardening.rs` | M | 29476 | `13642758f8ca` | ErrorFamily, EscalationLadder, confidence, stop bawaan idempoten, clamp anggaran pikir |
| 57 | `native-engine/src/llm/llama/metrics.rs` | M | 11739 | `439592069d76` | mem_stats, kv_cache_bytes, Profile+JSON, percent_delta, ambang 2% |
| 58 | `native-engine/src/llm/llama/sampling.rs` | M | 14742 | `1c71ad7d412e` | enum Effort + preset + max_think_tokens + uji paritas tabel JS |
| 59 | `native-engine/src/llm/llama/session.rs` | M | 23507 | `f4e09d2cd1fe` | generate_stream_batched, think_budget, should_reset_kv, turns_tokens |
| 60 | `native-engine/src/llm/llama/streaming.rs` | M | 25473 | `dce4232ab900` | ThinkBudget, StreamBatch (60 ms), stop bawaan di validate, effort di GenOptions |
| 61 | `native-engine/src/llm/llama_backend.rs` | M | 7877 | `fe89b56c62db` | teruskan cfg.effort ke GenOptions |
| 62 | `native-engine/src/llm/optimizer.rs` | M | 32262 | `07c2cbe99457` | validasi keluaran (header/offset/block_count/split.*), target kuantisasi, hapus berkas tidak valid |
| 63 | `tools/audit_libcxx.sh` | M | 10880 | `f9e71573f55d` | bit executable dipulihkan |
| 64 | `tools/build_jar.sh` | M | 7796 | `b18aebb6028d` | bit executable dipulihkan |
| 65 | `tools/check_arm_compat.sh` | M | 12944 | `c8b77de4e1a3` | bit executable dipulihkan |
| 66 | `tools/collect_thinking_corpus.sh` | M | 3152 | `ef09caacaa35` | bit executable dipulihkan |
| 67 | `tools/make_source_zip.sh` | M | 2810 | `9cd40c6fa4f2` | bit executable dipulihkan |
| 68 | `tools/stage_native_libs.sh` | M | 3749 | `e2cbeb292540` | bit executable dipulihkan |
| 69 | `tools/test_keystore_rotation.sh` | M | 3890 | `97b209793213` | bit executable dipulihkan |

**Total: 69 berkas — 33 modified · 34 added · 2 deleted.**

Verifikasi ulang SHA-256 penuh:

```bash
cd Avatar_Mod
python3 - <<'EOF'
import hashlib,json
for r in json.load(open('.vtf_changed.json')):
    if r['status']=='D': continue
    print(hashlib.sha256(open(r['path'],'rb').read()).hexdigest(), r['path'])
EOF
```

Catatan: `docs/distill_bench.json` dan `docs/guardrails_stress_0.1b.json` berubah
karena ditulis ulang oleh uji benchmark. Tangkapan layar tidak disertakan.
