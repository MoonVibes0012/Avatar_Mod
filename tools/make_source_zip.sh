#!/usr/bin/env bash
# ============================================================================
# Membuat paket SOURCE CODE ONLY untuk VTuber Forge.
# ============================================================================
# Yang dibuang (sesuai permintaan):
#   - semua berkas .so (biner Rust)
#   - native-engine/target/
#   - app/build/ dan build/
#   - *.apk
# Ditambah: node_modules, .git, local.properties, keystore.
#
# Pakai:
#   bash tools/make_source_zip.sh [nama.zip]
# Hasil: dist/<nama.zip> + daftar isi + checksum.
# ============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NAME="${1:-VTuberForge-2.1.0-source.zip}"
DIST="$ROOT/dist"
OUT="$DIST/$NAME"

mkdir -p "$DIST"
rm -f "$OUT"

cd "$ROOT"
if command -v zip >/dev/null 2>&1; then
  zip -r -q "$OUT" . \
    -x "*/node_modules/*" "node_modules/*" \
    -x "*/.git/*" ".git/*" \
    -x "native-engine/target/*" "*/.gradle/*" ".gradle/*" \
    -x "app/build/*" "build/*" "dist/*" \
    -x "*.so" "*.apk" "*.aab" "*.jks" "*.keystore" \
    -x "keystore.properties" "local.properties" \
    -x ".release-assets/*" "*/.release-assets/*" \
    -x "*.log" "*/.DS_Store"
else
  # Fallback tanpa zip: python zipfile dengan filter yang sama.
  python3 - "$ROOT" "$OUT" <<'PY'
import os, sys, zipfile
root, out = sys.argv[1], sys.argv[2]
SKIP_DIRS = {'node_modules', '.git', 'target', 'build', '.gradle', 'dist', '.release-assets'}
SKIP_EXT = ('.so', '.apk', '.aab', '.jks', '.keystore', '.log')
SKIP_FILES = {'keystore.properties', 'local.properties', '.DS_Store'}
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for base, dirs, files in os.walk(root):
        rel = os.path.relpath(base, root)
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for f in files:
            if f in SKIP_FILES or f.endswith(SKIP_EXT):
                continue
            p = os.path.join(base, f)
            z.write(p, os.path.relpath(p, root))
PY
fi

echo "== Verifikasi isi paket =="
python3 - "$OUT" <<'PY'
import sys, zipfile
out = sys.argv[1]
bad = []
with zipfile.ZipFile(out) as z:
    names = z.namelist()
    for n in names:
        if n.endswith('.so') or n.endswith('.apk'):
            bad.append(n)
        if '/target/' in n or n.startswith('node_modules/') or '/build/' in n:
            bad.append(n)
print(f"berkas: {len(names)}")
print(f"ukuran : {round(sum(i.file_size for i in z.infolist())/1048576, 2)} MB (sebelum kompresi)")
if bad:
    print("TERLARANG MASIH ADA:")
    for b in bad[:10]:
        print("  -", b)
    sys.exit(1)
print("bersih: tidak ada .so/.apk/target/build/node_modules")
PY

cd "$DIST"
sha256sum "$NAME" | tee "$NAME.sha256"
unzip -l "$NAME" | tail -3
echo "Selesai: $OUT"
