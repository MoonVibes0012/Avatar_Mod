#!/usr/bin/env bash
# =============================================================================
# tools/stage_native_libs.sh — lengkapi jniLibs setelah `cargo ndk`
# =============================================================================
# Masalah yang diperbaiki (BH-68):
#   cargo-ndk hanya menyalin .so hasil build Rust. `libvtf_llm.so` menautkan
#   libc++ secara dinamis (build.rs: `dylib=c++`, crate cc: `c++_shared`),
#   jadi perangkat mencoba dlopen("libc++_shared.so") → gagal:
#     dlopen failed: library "libc++_shared.so" not found
#
# Skrip ini:
#   1. menyalin libc++_shared.so dari NDK untuk SETIAP ABI yang ada
#   2. memverifikasi seluruh NEEDED setiap .so tersedia di lib/<abi>/ APK
#      (gagal = exit 1, jadi build/CI berhenti)
#
# Pemakaian:
#   ANDROID_NDK_HOME=<ndk> tools/stage_native_libs.sh
#   ANDROID_NDK_HOME=<ndk> tools/stage_native_libs.sh --check app/build/.../base/lib
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
JNI="$ROOT/app/src/main/jniLibs"
NDK="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"

ABI_TRIPLES=(
  "arm64-v8a:aarch64-linux-android"
  "armeabi-v7a:arm-linux-androideabi"
)

die() { echo "✗ $*" >&2; exit 1; }
info() { echo "· $*"; }

find_readelf() {
  if [ -n "$NDK" ] && [ -x "$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-readelf" ]; then
    echo "$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-readelf"
    return
  fi
  command -v llvm-readelf || command -v readelf || true
}

READELF="$(find_readelf)"
[ -n "$READELF" ] || die "llvm-readelf/readelf tidak ditemukan (set ANDROID_NDK_HOME)"

MODE="${1:-stage}"
TARGET_DIR="${2:-$JNI}"

if [ "$MODE" = "stage" ]; then
  [ -n "$NDK" ] || die "ANDROID_NDK_HOME belum diset — tidak bisa menyalin libc++_shared.so"
  for pair in "${ABI_TRIPLES[@]}"; do
    ABI="${pair%%:*}"; TRIPLE="${pair##*:}"
    SRC="$NDK/toolchains/llvm/prebuilt/linux-x86_64/sysroot/usr/lib/$TRIPLE/libc++_shared.so"
    [ -f "$SRC" ] || die "libc++_shared.so tidak ada di NDK untuk $ABI ($SRC)"
    mkdir -p "$JNI/$ABI"
    cp -f "$SRC" "$JNI/$ABI/libc++_shared.so"
    info "disalin libc++_shared.so → jniLibs/$ABI ($(du -h "$SRC" | cut -f1))"
  done
elif [ "$MODE" != "--check" ]; then
  die "mode tidak dikenal: $MODE (pakai tanpa argumen atau --check <dir>)"
fi

# ---------------------------------------------------------------- verifikasi
# Setiap NEEDED (kecuali pustaka sistem Android) harus ada di folder ABI.
SYSTEM_ALLOW='^(liblog|libm|libdl|libc|libz|libstdc\+\+|libandroid|libGLESv[0-9]|libEGL|libvulkan|libOpenSLES|libjnigraphics|libmediandk|libandroid_support)\.so$'
FAIL=0

for pair in "${ABI_TRIPLES[@]}"; do
  ABI="${pair%%:*}"
  DIR="$TARGET_DIR/$ABI"
  [ -d "$DIR" ] || { info "lewati $ABI (folder tidak ada)"; continue; }
  mapfile -t SOS < <(find "$DIR" -maxdepth 1 -name '*.so' -printf '%f\n' | sort)
  [ "${#SOS[@]}" -gt 0 ] || { info "lewati $ABI (tidak ada .so)"; continue; }

  for so in "${SOS[@]}"; do
    while read -r need; do
      [ -n "$need" ] || continue
      if echo "$need" | grep -Eq "$SYSTEM_ALLOW"; then continue; fi
      if [ -f "$DIR/$need" ]; then
        info "$ABI/$so → NEEDED $need ✓"
      else
        echo "✗ $ABI/$so membutuhkan $need, tetapi tidak ada di lib/$ABI/" >&2
        FAIL=1
      fi
    done < <("$READELF" -d "$DIR/$so" 2>/dev/null | sed -n 's/.*NEEDED.*\[\(.*\)\]/\1/p' | sort -u)
  done
done

if [ "$FAIL" -ne 0 ]; then
  echo "✗ Verifikasi NEEDED gagal — APK akan crash saat System.loadLibrary." >&2
  echo "  Jalankan ulang: ANDROID_NDK_HOME=<ndk> tools/stage_native_libs.sh" >&2
  exit 1
fi

echo "✓ Semua NEEDED library tersedia untuk setiap ABI di $TARGET_DIR"
