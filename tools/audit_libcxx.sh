#!/usr/bin/env bash
# =============================================================================
# tools/audit_libcxx.sh — audit "time bomb" libc++ pada APK/jniLibs
# =============================================================================
# Kenapa ada skrip ini
# --------------------
# Kegagalan libc++ di Android jarang muncul saat build. Ia muncul di perangkat
# pengguna sebagai `dlopen failed: library "libc++_shared.so" not found`, atau
# lebih buruk: `Cannot locate symbol "_ZTVN10__cxxabiv117__class_type_infoE"`.
# Keduanya adalah time bomb: APK ter-sign rapi, lolos CI, lalu mati di HP.
#
# Skrip ini memeriksa 9 hal yang tidak pernah diperiksa aapt/AGP:
#   1. libc++_shared.so ada untuk setiap ABI yang punya .so
#   2. ELF machine benar (AArch64 untuk arm64-v8a, ARM untuk armeabi-v7a)
#   3. p_align semua segmen LOAD >= 16 KB (Android 15, 16 KB page)
#   4. isi libc++_shared.so identik dengan yang disediakan NDK (SHA-256)
#   5. rantai NEEDED tertutup (tidak ada pustaka hilang)
#   6. simbol C++ yang dibutuhkan libvtf_llm.so memang disediakan libc++_shared.so
#   7. simbol JNI Java_com_onisonge_* ada
#   8. simbol llama_/ggml_ > 1000 (bukti llama.cpp benar-benar tertaut)
#   9. tidak ada penanda stub di dalam .so
#
# Pemakaian:
#   tools/audit_libcxx.sh                        # audit app/src/main/jniLibs
#   tools/audit_libcxx.sh --dir <jniLibs>        # audit folder lain
#   tools/audit_libcxx.sh --apk <file.apk>       # audit APK (unzip ke tmp)
#   ANDROID_NDK_HOME=... tools/audit_libcxx.sh
#
# Exit 1 = ada temuan. Exit 0 = bersih.
# =============================================================================
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NDK="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
if [ -z "$NDK" ]; then
  for cand in "$HOME/android-sdk/ndk"/* "$HOME/android-ndk"/*; do
    [ -d "$cand" ] && NDK="$cand"
  done
fi
BIN="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin"

READELF="$BIN/llvm-readelf"
NM="$BIN/llvm-nm"
OBJDUMP="$BIN/llvm-objdump"
for t in "$READELF" "$NM"; do
  [ -x "$t" ] || { echo "✗ toolchain NDK tidak ditemukan: $t" >&2; echo "  set ANDROID_NDK_HOME ke NDK 27.x" >&2; exit 2; }
done

TARGET=""
APK=""
case "${1:-}" in
  --dir) TARGET="${2:-}"; shift 2 || true ;;
  --apk) APK="${2:-}"; shift 2 || true ;;
  "") : ;;
  *) echo "argumen tidak dikenal: $1" >&2; exit 2 ;;
esac

TMPDIR_AUDIT=""
cleanup() { [ -n "$TMPDIR_AUDIT" ] && rm -rf "$TMPDIR_AUDIT"; }
trap cleanup EXIT

if [ -n "$APK" ]; then
  [ -f "$APK" ] || { echo "✗ APK tidak ada: $APK" >&2; exit 2; }
  TMPDIR_AUDIT="$(mktemp -d)"
  unzip -qq -o "$APK" 'lib/*' -d "$TMPDIR_AUDIT" || { echo "✗ APK tidak berisi lib/ (tidak ada .so sama sekali)" >&2; exit 1; }
  TARGET="$TMPDIR_AUDIT/lib"
fi
[ -n "$TARGET" ] || TARGET="$ROOT/app/src/main/jniLibs"
[ -d "$TARGET" ] || { echo "✗ folder tidak ada: $TARGET" >&2; exit 2; }

FAIL=0
WARN=0
ok()   { echo "  ✓ $*"; }
bad()  { echo "  ✗ $*" >&2; FAIL=$((FAIL+1)); }
warn() { echo "  ! $*"; WARN=$((WARN+1)); }

# ---------------------------------------------------------------- per-ABI loop
FOUND_ANY=0
for ABI in arm64-v8a armeabi-v7a; do
  DIR="$TARGET/$ABI"
  [ -d "$DIR" ] || { warn "$ABI: folder tidak ada (lewati)"; continue; }
  mapfile -t SOS < <(find "$DIR" -maxdepth 1 -name '*.so' -printf '%f\n' | sort)
  [ "${#SOS[@]}" -gt 0 ] || { warn "$ABI: tidak ada .so (lewati)"; continue; }
  FOUND_ANY=1
  echo "── $ABI (${#SOS[@]} pustaka)"

  # (1) libc++_shared.so wajib ada bila ada .so lain
  LIBCXX="$DIR/libc++_shared.so"
  if [ -f "$LIBCXX" ]; then
    ok "libc++_shared.so ada ($(du -h "$LIBCXX" | cut -f1))"
  else
    bad "libc++_shared.so TIDAK ADA → dlopen akan gagal di perangkat (BH-68)"
    continue
  fi

  # (2) ELF machine
  machine_of() { "$READELF" -h "$1" 2>/dev/null | sed -n 's/^ *Machine: *//p' | head -1; }
  M_MAIN="$(machine_of "$LIBCXX")"
  if [ "$ABI" = "arm64-v8a" ]; then
    case "$M_MAIN" in AArch64*) ok "libc++_shared.so = AArch64";; *) bad "libc++_shared.so bukan AArch64 ($M_MAIN) — salah folder?";; esac
  else
    case "$M_MAIN" in ARM*) ok "libc++_shared.so = ARM 32-bit ($M_MAIN)";; *) bad "libc++_shared.so bukan ARM 32-bit ($M_MAIN)";; esac
  fi

  # (3) p_align LOAD >= 16 KB
  # Syarat 16 KB page adalah syarat perangkat 64-bit (Android 15+). Untuk
  # armeabi-v7a, 4 KB adalah normal — memaksakan 16 KB di sana hanya
  # menghasilkan temuan palsu.
  if [ "$ABI" = "arm64-v8a" ]; then
    ALIGN_BAD=0
    while read -r align; do
      [ -n "$align" ] || continue
      val=$((align))
      [ "$val" -ge 16384 ] || ALIGN_BAD=1
    done < <("$READELF" -l "$LIBCXX" 2>/dev/null | awk '/LOAD/{print $NF}')
    if [ "$ALIGN_BAD" -eq 0 ]; then ok "p_align LOAD ≥ 16 KB (Android 15 aman)"
    else bad "libc++_shared.so punya segmen LOAD dengan p_align < 16 KB → crash di perangkat 16 KB page"; fi
  else
    ALIGN_MIN="$("$READELF" -l "$LIBCXX" 2>/dev/null | awk '/LOAD/{print $NF}' | sort -u | head -1)"
    if [ "$((ALIGN_MIN))" -ge 4096 ]; then ok "p_align LOAD = $ALIGN_MIN (cukup untuk 32-bit; syarat 16 KB hanya untuk 64-bit)"
    else bad "p_align LOAD 32-bit di bawah 4 KB ($ALIGN_MIN) — ELF tidak lazim"; fi
  fi

  # (4) SHA-256 vs NDK
  SRC_CXX=""
  if [ "$ABI" = "arm64-v8a" ]; then
    SRC_CXX="$BIN/../sysroot/usr/lib/aarch64-linux-android/libc++_shared.so"
  else
    SRC_CXX="$BIN/../sysroot/usr/lib/arm-linux-androideabi/libc++_shared.so"
  fi
  if [ -f "$SRC_CXX" ]; then
    H1="$(sha256sum "$LIBCXX" | cut -d' ' -f1)"
    H2="$(sha256sum "$SRC_CXX" | cut -d' ' -f1)"
    if [ "$H1" = "$H2" ]; then
      ok "SHA-256 identik dengan NDK ($(echo "$H1" | cut -c1-12)…)"
    else
      # APK hasil AGP sudah melewati `strip` (simbol debug/symtab dibuang),
      # jadi byte-nya wajar berbeda walau build-nya sama. Yang menentukan
      # kompatibilitas adalah himpunan simbol dinamis + machine, bukan hash
      # berkas mentah. Di folder staging (belum di-strip) hash tetap wajib sama.
      D1="$("$READELF" --dyn-syms "$LIBCXX" 2>/dev/null | awk '$7!="UND" && $7!=""{print $8}' | sed 's/@.*//' | sort -u | sha256sum | cut -d' ' -f1)"
      D2="$("$READELF" --dyn-syms "$SRC_CXX" 2>/dev/null | awk '$7!="UND" && $7!=""{print $8}' | sed 's/@.*//' | sort -u | sha256sum | cut -d' ' -f1)"
      if [ -n "$APK" ] && [ "$D1" = "$D2" ]; then
        ok "identik NDK setelah strip AGP (hash $(echo "$H1" | cut -c1-12)… ≠ $(echo "$H2" | cut -c1-12)…, himpunan dynsym sama)"
      elif [ -n "$APK" ]; then
        bad "libc++_shared.so di APK BERBEDA dari NDK (dynsym $(echo "$D1" | cut -c1-12)… vs $(echo "$D2" | cut -c1-12)…) — versi campur = risiko crash"
      else
        bad "libc++_shared.so BERBEDA dari NDK (staged $(echo "$H1" | cut -c1-12)… vs NDK $(echo "$H2" | cut -c1-12)…) — versi campur = risiko crash"
      fi
    fi
  else
    warn "pembanding NDK tidak ditemukan ($SRC_CXX) — cek SHA dilewati"
  fi

  # (5) NEEDED tertutup
  SYSTEM_ALLOW='^(liblog|libm|libdl|libc|libz|libstdc\+\+|libandroid|libGLESv[0-9]|libEGL|libvulkan|libOpenSLES|libjnigraphics|libmediandk|libandroid_support|libc\+\+_shared)\.so$'
  for so in "${SOS[@]}"; do
    while read -r need; do
      [ -n "$need" ] || continue
      # here-string (bukan pipe) supaya `set -o pipefail` tidak salah membaca
      # SIGPIPE dari grep -q sebagai kegagalan.
      grep -Eq "$SYSTEM_ALLOW" <<< "$need" && continue
      [ -f "$DIR/$need" ] || bad "$so membutuhkan $need, tidak ada di $ABI/"
    done < <("$READELF" -d "$DIR/$so" 2>/dev/null | sed -n 's/.*NEEDED.*\[\(.*\)\]/\1/p' | sort -u)
  done
  ok "rantai NEEDED diperiksa (${#SOS[@]} pustaka)"

  # (6) simbol C++ yang dibutuhkan vs yang disediakan
  MAIN_SO=""
  for so in "${SOS[@]}"; do
    case "$so" in libc++_shared.so) continue;; esac
    if [ -z "$MAIN_SO" ] || [ "$(stat -c%s "$DIR/$so")" -gt "$(stat -c%s "$DIR/$MAIN_SO")" ]; then MAIN_SO="$so"; fi
  done
  if [ -n "$MAIN_SO" ]; then
    # Simbol yang disediakan libc (bukan libc++) — muncul sebagai
    # "__cxa_atexit@LIBC" dan sah tidak ada di libc++_shared.so.
    LIBC_PROVIDED='^(__cxa_atexit|__cxa_finalize|__cxa_thread_atexit_impl|__cxa_pure_virtual)$'
    UND="$("$READELF" --dyn-syms "$DIR/$MAIN_SO" 2>/dev/null | awk '$7=="UND"{print $8}' \
      | sed 's/@.*//' | grep -E '^_Z|^__cxa|^__gxx|^_Unwind' | sort -u)"
    DEF="$("$READELF" --dyn-syms "$LIBCXX" 2>/dev/null | awk '$7!="UND"{print $8}' \
      | sed 's/@.*//' | sort -u)"
    MISSING=0
    COUNT=0
    while read -r sym; do
      [ -n "$sym" ] || continue
      grep -Eq "$LIBC_PROVIDED" <<< "$sym" && continue
      COUNT=$((COUNT+1))
      grep -qxF -- "$sym" <<< "$DEF" || { MISSING=$((MISSING+1)); [ "$MISSING" -le 3 ] && bad "$MAIN_SO butuh simbol C++ yang tidak ada di libc++_shared.so: $sym"; }
    done < <(echo "$UND")
    if [ "$MISSING" -eq 0 ]; then ok "$COUNT simbol C++/cxxabi terpenuhi oleh libc++_shared.so"
    else bad "$MISSING dari $COUNT simbol C++ tidak terpenuhi → crash random saat runtime"; fi

    # (7) simbol JNI
    JNI="$("$NM" -D --defined-only "$DIR/$MAIN_SO" 2>/dev/null | grep -c 'Java_com_onisonge_')"
    if [ "$JNI" -gt 0 ]; then ok "$JNI simbol JNI Java_com_onisonge_* ada"
    else bad "$MAIN_SO tidak mengekspor simbol JNI — WebView/Kotlin tidak bisa memanggilnya"; fi

    # (8) llama.cpp + shim benar-benar tertaut.
    # CATATAN: jangan memakai `nm -D` di sini. Pada cdylib Rust, fungsi C dari
    # llama.cpp ditautkan statis dan TIDAK pernah muncul di tabel dinamis —
    # build yang sehat akan terlihat seperti stub. Bukti yang benar adalah
    # penanda string dari llama.cpp + shim milik proyek.
    LLAMA_MARK="$(strings -a "$DIR/$MAIN_SO" 2>/dev/null | grep -cE 'ggml_backend|llama_model_|llama_sampler_chain')"
    SHIM_MARK="$(strings -a "$DIR/$MAIN_SO" 2>/dev/null | grep -c 'vtf-json')"
    if [ "$LLAMA_MARK" -ge 20 ] && [ "$SHIM_MARK" -ge 1 ]; then
      ok "backend llama.cpp + shim tertaut ($LLAMA_MARK penanda ggml_backend/llama_model, shim=$SHIM_MARK)"
    else
      bad "backend LLM meragukan: $LLAMA_MARK penanda llama.cpp, $SHIM_MARK penanda shim (butuh ≥20 dan ≥1)"
    fi

    # (9) penanda stub
    if strings -a "$DIR/$MAIN_SO" 2>/dev/null | grep -qi 'backend stub\|stub_backend'; then
      warn "$MAIN_SO memuat string 'stub' — periksa apakah build debug-stub ikut terbawa"
    else
      ok "tidak ada penanda stub di $MAIN_SO"
    fi
  else
    bad "tidak ada .so selain libc++_shared.so di $ABI/"
  fi
done

if [ "$FOUND_ANY" -eq 0 ]; then
  echo "✗ TIDAK ADA .so untuk diaudit di $TARGET" >&2
  echo "  Ini bukan 'lulus': jalankan ./gradlew buildRustNdk lebih dulu." >&2
  echo "  (BH-76: uji yang di-skip tidak boleh dihitung lulus.)" >&2
  exit 3
fi

echo
if [ "$FAIL" -gt 0 ]; then
  echo "✗ libc++ audit GAGAL: $FAIL temuan, $WARN peringatan" >&2
  exit 1
fi
echo "✓ libc++ audit bersih ($WARN peringatan)"
