#!/usr/bin/env bash
# ============================================================================
# tools/check_arm_compat.sh — audit .so Android untuk arm64-v8a & armeabi-v7a
# ============================================================================
# Dipakai lokal dan di CI. Memeriksa, untuk setiap .so:
#   1. ELF class + machine      (ELF64/AArch64 vs ELF32/ARM)
#   2. Flag float ABI armv7     (EABI5 + VFP; Android armeabi-v7a = softfp)
#   3. Page alignment 16 KB     (p_align LOAD >= 0x4000, syarat Android 15+)
#   4. Dependensi               (tidak ada libggml.so/libllama.so liar saat link
#                                statis; libc++_shared.so harus ikut bila dipakai)
#   5. Simbol JNI               (Java_com_onisonge_vtuberforge_* ada)
#   6. Simbol llama.cpp         (> 1000 simbol llama_/ggml_; pada link statis
#                                simbol bersifat lokal, jadi tabel dinamis DAN
#                                tabel penuh diperiksa)
#   7. Instruksi x86            (tidak boleh ada AVX/SSE di binari ARM)
#
# Pakai:
#   tools/check_arm_compat.sh                    # auto-deteksi jniLibs
#   tools/check_arm_compat.sh path/ke/lib.so ... # audit berkas tertentu
#   STRICT=1 tools/check_arm_compat.sh           # warning diperlakukan gagal
#
# Exit: 0 = semua lulus, 1 = ada kegagalan (atau warning saat STRICT=1).
# ============================================================================
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
JNI_DIR="$ROOT/app/src/main/jniLibs"
STRICT="${STRICT:-0}"

RED=$'\033[31m'; GRN=$'\033[32m'; YEL=$'\033[33m'; DIM=$'\033[2m'; RST=$'\033[0m'
[ -t 1 ] || { RED=''; GRN=''; YEL=''; DIM=''; RST=''; }

FAIL=0; WARN=0; PASS=0
ok()   { PASS=$((PASS+1)); printf '  %sOK%s   %s\n' "$GRN" "$RST" "$1"; }
warn() { WARN=$((WARN+1)); printf '  %sWARN%s %s\n' "$YEL" "$RST" "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  %sFAIL%s %s\n' "$RED" "$RST" "$1"; }

# ---------------------------------------------------------------- toolchain
# llvm-* dari NDK paling akurat untuk .so Android; readelf/binutils sebagai
# cadangan di mesin tanpa NDK.
pick() {
    for c in "$@"; do
        if command -v "$c" >/dev/null 2>&1; then echo "$c"; return 0; fi
    done
    return 1
}
if [ -n "${ANDROID_NDK_HOME:-}" ] && [ -d "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt" ]; then
    LLVM_BIN="$(find "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt" -maxdepth 2 -type d -name bin | head -1)"
    export PATH="$LLVM_BIN:$PATH"
fi
READELF="$(pick llvm-readelf readelf)" || { echo "readelf tidak ditemukan"; exit 1; }
NM="$(pick llvm-nm nm)" || NM=""
OBJDUMP="$(pick llvm-objdump objdump)" || OBJDUMP=""

# ------------------------------------------------------------------- target
declare -a FILES=()
if [ "$#" -gt 0 ]; then
    FILES=("$@")
else
    while IFS= read -r f; do FILES+=("$f"); done < <(find "$JNI_DIR" -type f -name '*.so' 2>/dev/null | sort)
fi

if [ "${#FILES[@]}" -eq 0 ]; then
    echo "Tidak ada .so di $JNI_DIR"
    echo "${DIM}Build dulu: ANDROID_NDK_HOME=... ./gradlew buildRustNdk${RST}"
    exit 1
fi

echo "Audit kompatibilitas ARM — ${#FILES[@]} berkas"
echo "readelf: $READELF | nm: ${NM:-tidak ada} | objdump: ${OBJDUMP:-tidak ada}"
echo ""

# Dependensi yang boleh muncul (semua disediakan Android atau dikirim aplikasi).
ALLOWED_NEEDED='^(libc\.so|libm\.so|libdl\.so|liblog\.so|libstdc\+\+\.so|libc\+\+_shared\.so|libandroid\.so|libEGL\.so|libGLESv3\.so|libGLESv2\.so|libjnigraphics\.so|libz\.so)$'

for f in "${FILES[@]}"; do
    rel="${f#$ROOT/}"
    echo "== $rel ($(du -h "$f" | cut -f1))"

    hdr="$("$READELF" -h "$f" 2>/dev/null)"
    if [ -z "$hdr" ]; then bad "bukan ELF yang bisa dibaca"; continue; fi
    host_build=0
    if printf '%s' "$hdr" | grep -Eq 'x86-64|Intel 80386|Advanced Micro Devices'; then
        host_build=1
        warn "binari host (x86), bukan target Android — audit dependensi Android dilewati"
    fi
    class="$(printf '%s\n' "$hdr" | sed -n 's/.*Class: *//p' | head -1)"
    machine="$(printf '%s\n' "$hdr" | sed -n 's/.*Machine: *//p' | head -1)"
    flags="$(printf '%s\n' "$hdr" | sed -n 's/.*Flags: *//p' | head -1)"
    type="$(printf '%s\n' "$hdr" | sed -n 's/.*Type: *//p' | head -1)"

    # ABI harapan diturunkan dari path (jniLibs/<abi>/) atau dari mesin ELF.
    case "$rel" in
        */arm64-v8a/*)  want="arm64" ;;
        */armeabi-v7a/*) want="armv7" ;;
        *) case "$machine" in
               *AArch64*) want="arm64" ;;
               *ARM*)     want="armv7" ;;
               *)         want="lain" ;;
           esac ;;
    esac

    case "$type" in
        *DYN*) ok "tipe ET_DYN (shared object)" ;;
        *) bad "tipe ELF bukan shared object: $type" ;;
    esac

    if [ "$want" = "arm64" ]; then
        case "$class" in *ELF64*) ok "ELF64";; *) bad "arm64 wajib ELF64, dapat: $class";; esac
        case "$machine" in *AArch64*) ok "machine AArch64";; *) bad "machine bukan AArch64: $machine";; esac
        ok "NEON/ASIMD wajib tersedia di AArch64 (tidak perlu flag khusus)"
        need_align=0x4000
    elif [ "$want" = "armv7" ]; then
        case "$class" in *ELF32*) ok "ELF32";; *) bad "armv7 wajib ELF32, dapat: $class";; esac
        case "$machine" in *ARM*) ok "machine ARM";; *) bad "machine bukan ARM: $machine";; esac
        # Android armeabi-v7a memakai konvensi SOFTFP (e_flags 0x5000200) — lihat
        # libc++_shared.so milik NDK sendiri. Yang wajib adalah EABI versi 5
        # (0x5000000) plus VFP; hard-float (0x400) adalah ABI Linux armhf dan
        # justru TIDAK dipakai Android. Aturan lama menolak .so yang benar.
        case "$flags" in
            *0x5000*|*0x50002*|*0x50004*)
                ok "ABI EABI5 + VFP (softfp, sesuai Android armeabi-v7a) — $flags" ;;
            *)
                bad "armv7 bukan EABI5 (flags: $flags) — Android akan menolak memuat" ;;
        esac
        need_align=0x4000   # Android 15+ memasang halaman 16 KB juga di 32-bit
    else
        warn "ABI tidak dikenali dari path; pemeriksaan arsitektur dilewati"
        need_align=0x1000
    fi

    # ------------------------------------------------- page alignment (16 KB)
    # `-W` mencegah readelf melipat baris segmen; tanpa itu kolom Align ada di
    # baris kedua dan parsing naif mengambil VirtAddr (bug audit lama).
    max_align=0
    while read -r a; do
        [ -z "$a" ] && continue
        v=$((a))
        [ "$v" -gt "$max_align" ] && max_align=$v
    done < <("$READELF" -lW "$f" 2>/dev/null | awk '$1=="LOAD"{print $NF}')
    if [ "$max_align" -ge "$((need_align))" ]; then
        ok "LOAD p_align $(printf '0x%x' "$max_align") >= $(printf '0x%x' "$need_align")"
    else
        if [ "$want" = "arm64" ]; then
            bad "p_align $(printf '0x%x' "$max_align") < 16 KB — gagal dlopen di Android 15+ (link dengan -Wl,-z,max-page-size=16384)"
        else
            warn "p_align $(printf '0x%x' "$max_align") kecil (4 KB) — normal untuk armv7"
        fi
    fi

    # --------------------------------------------------------- dependensi
    needed="$("$READELF" -d "$f" 2>/dev/null | sed -n 's/.*Shared library: \[\(.*\)\]/\1/p')"
    if [ "$host_build" -eq 1 ]; then
        ok "dependensi host diabaikan (bukan artefak Android)"
    elif [ -z "$needed" ]; then
        ok "tanpa NEEDED (fully static)"
    else
        while read -r lib; do
            [ -z "$lib" ] && continue
            if printf '%s' "$lib" | grep -Eq "$ALLOWED_NEEDED"; then
                ok "dep: $lib"
            else
                case "$lib" in
                    libggml*|libllama*)
                        bad "dep: $lib — link statis gagal (pakai libggml.a/libllama.a, atau kirim .so-nya ke jniLibs)" ;;
                    libc++_shared.so)
                        warn "dep: $lib — wajib disalin ke jniLibs/<abi>/ (NDK tidak menambahkannya otomatis)" ;;
                    *)
                        bad "dep tak dikenal: $lib (tidak ada di Android)" ;;
                esac
            fi
        done <<< "$needed"
    fi

    # ------------------------------------------------------ simbol JNI/LLM
    if [ -n "$NM" ]; then
        dyn="$("$NM" -D --defined-only "$f" 2>/dev/null || "$NM" -D "$f" 2>/dev/null)"
        jni="$(printf '%s\n' "$dyn" | grep -c 'Java_com_onisonge_vtuberforge' || true)"
        if [ "${jni:-0}" -ge 1 ]; then
            ok "simbol JNI: $jni (Java_com_onisonge_vtuberforge_*)"
            for s in native_request nativeRequest native_version nativeVersion; do
                if printf '%s\n' "$dyn" | grep -qi "$s"; then ok "simbol $s ada"; fi
            done
        else
            warn "tidak ada simbol Java_com_onisonge_vtuberforge_* (mungkin ini .so engine grafis, bukan LLM)"
        fi
        # PENTING: pada link STATIS, simbol llama.cpp menjadi lokal (tidak ada
        # di tabel dinamis) — memeriksa `nm -D` saja akan salah menyimpulkan
        # "stub". Jadi: hitung tabel dinamis dulu, lalu jatuh ke tabel penuh.
        dyn_llamas="$(printf '%s\n' "$dyn" | grep -Ec ' (llama_|ggml_)' || true)"
        # Dua hitungan, sengaja:
        #   c_llamas  = simbol C (`llama_decode`) — yang dipanggil shim Rust.
        #   all_llamas= simbol apa pun yang mengandung llama_/ggml_, termasuk
        #               nama C++ termangling (`_ZN...ggml_...`) — bukti objek
        #               llama.cpp benar-benar ikut tertaut.
        # LTO + --gc-sections memangkas banyak fungsi C yang tidak dipakai,
        # jadi ambang 1000 hanya masuk akal untuk hitungan gabungan.
        c_llamas="$("${NM:-nm}" -a "$f" 2>/dev/null | grep -Ec ' [TtWw] (llama_|ggml_)' || true)"
        all_llamas="$("${NM:-nm}" -a "$f" 2>/dev/null | grep -Ec ' [TtWw] .*(llama_|ggml_)' || true)"
        llamas=$(( dyn_llamas > all_llamas ? dyn_llamas : all_llamas ))
        if [ "${llamas:-0}" -gt 1000 ]; then
            ok "simbol llama.cpp/ggml: $llamas (>1000, backend asli; C=$c_llamas, dinamis=$dyn_llamas)"
        elif [ "${llamas:-0}" -gt 0 ]; then
            bad "hanya $llamas simbol llama_/ggml_ (C=$c_llamas) — backend LLM kemungkinan stub/terpotong"
        else
            # BH-73: .so rilis di-strip (tidak ada symtab), jadi nm buta
            # meski llama.cpp benar-benar tertaut. Bukti ketiga: string statis
            # khas ggml/llama (pesan assert, nama backend) yang hanya bisa
            # berasal dari objek C++ yang ikut ditautkan.
            ggml_str="$(strings -a "$f" 2>/dev/null | grep -Ec 'ggml_backend|llama_model_load|GGUF V3|ggml_abort|llama_sampler' || true)"
            # Nama method JNI: ..._LocalLlmBridge_nativeRequest (bukan "LLM").
            if printf '%s\n' "$dyn" | grep -qE 'Java_com_onisonge_vtuberforge.*[Ll][Ll]m'; then
                if [ "${ggml_str:-0}" -ge 5 ]; then
                    ok "backend llama.cpp terdeteksi lewat string ($ggml_str penanda ggml/llama; simbol di-strip)"
                else
                    bad "0 simbol llama_/ggml_ dan hanya $ggml_str penanda string — backend LLM kemungkinan stub"
                fi
            else
                warn "0 simbol llama_/ggml_ — pastikan ini bukan libvtf_llm.so"
            fi
        fi
        if printf '%s\n' "$dyn" | grep -q 'vtf_stub_backend\|stub_generate'; then
            bad "simbol stub backend ikut tertaut — rilis wajib --features llm,jni-bridge"
        fi
    else
        warn "nm tidak tersedia; audit simbol dilewati"
    fi

    # ----------------------------------------------------- instruksi x86
    if [ -n "$OBJDUMP" ] && [ "$want" != "lain" ]; then
        # Di binari ARM, mnemonik SSE/AVX tidak mungkin muncul. Kalau muncul,
        # ada objek x86 yang salah ikut tertaut (mis. libggml-cpu host).
        if "$OBJDUMP" -d "$f" 2>/dev/null | grep -Eqi '\b(vfmadd|vmovaps|vpaddd|movaps|addps|mulps)\b'; then
            bad "terdeteksi instruksi x86 (SSE/AVX) di binari ARM — objek host ikut tertaut"
        else
            ok "tidak ada instruksi x86 (SSE/AVX)"
        fi
    fi

    # ------------------------------------------------------------- ukuran
    size_b="$(stat -c %s "$f" 2>/dev/null || stat -f %z "$f")"
    size_mb=$(( size_b / 1024 / 1024 ))
    case "$want" in
        arm64) [ "$size_mb" -ge 3 ] && ok "ukuran ${size_mb} MB (realistis untuk arm64)" \
                                     || warn "ukuran ${size_mb} MB — <3 MB, curigai stub/strip berlebih" ;;
        armv7) [ "$size_mb" -ge 2 ] && ok "ukuran ${size_mb} MB (realistis untuk armv7)" \
                                     || warn "ukuran ${size_mb} MB — <2 MB, curigai stub/strip berlebih" ;;
    esac

    echo ""
done

echo "------------------------------------------------------------"
printf 'Lulus: %s%s%s  Warning: %s%s%s  Gagal: %s%s%s\n' \
    "$GRN" "$PASS" "$RST" "$YEL" "$WARN" "$RST" "$RED" "$FAIL" "$RST"

if [ "$FAIL" -gt 0 ]; then exit 1; fi
if [ "$STRICT" = "1" ] && [ "$WARN" -gt 0 ]; then exit 1; fi
exit 0
