#!/usr/bin/env bash
# =============================================================================
# tools/test_keystore_rotation.sh — verifikasi rotasi kunci rilis (FASE 1)
# =============================================================================
# Mengunci tiga hal:
#   1. keystore AKTIF cocok dengan docs/security/release_cert.sha256
#   2. password keystore lama TIDAK ada di working tree maupun git history
#   3. APK rilis (bila ada) ditandatangani kunci yang sama
#
# Pemakaian:
#   VTF_KEYSTORE=/path/vtuber-forge-release.jks VTF_STOREPASS='…' \
#     tools/test_keystore_rotation.sh
# =============================================================================
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
PASS=0

ok()   { PASS=$((PASS+1)); echo "✓ $*"; }
bad()  { FAIL=$((FAIL+1)); echo "✗ $*"; }

CERT_FILE="$ROOT/docs/security/release_cert.sha256"
KEYSTORE="${VTF_KEYSTORE:-/home/user/build-assets/vtuber-forge-release.jks}"
STOREPASS="${VTF_STOREPASS:-}"
JAVA_HOME="${JAVA_HOME:-/home/user/tools/jdk}"
KEYTOOL="$JAVA_HOME/bin/keytool"
command -v "$KEYTOOL" >/dev/null 2>&1 || KEYTOOL="$(command -v keytool || true)"

# 1) berkas acuan ada & formatnya benar
if [ -f "$CERT_FILE" ]; then
  EXPECTED="$(tr -d '[:space:]' < "$CERT_FILE" | tr 'a-f' 'A-F')"
  if echo "$EXPECTED" | grep -Eq '^([0-9A-F]{2}:){31}[0-9A-F]{2}$'; then
    ok "berkas acuan SHA-256 valid ($CERT_FILE)"
  else
    bad "format SHA-256 di $CERT_FILE tidak valid"
  fi
else
  bad "$CERT_FILE tidak ada"
  EXPECTED=""
fi

# 2) sidik jari keystore aktif
if [ ! -f "$KEYSTORE" ]; then
  echo "… lewati sidik jari: keystore tidak ada di $KEYSTORE"
elif [ -z "$STOREPASS" ]; then
  echo "… lewati sidik jari: VTF_STOREPASS tidak diset"
elif [ -z "$KEYTOOL" ]; then
  echo "… lewati sidik jari: keytool tidak ditemukan"
else
  OUT="$("$KEYTOOL" -list -v -keystore "$KEYSTORE" -storepass "$STOREPASS" 2>&1)"
  GOT="$(echo "$OUT" | sed -n 's/.*SHA256: //p' | head -1 | tr -d '[:space:]' | tr 'a-f' 'A-F')"
  if [ "$GOT" = "$EXPECTED" ]; then
    ok "keystore aktif cocok dengan acuan"
  else
    bad "keystore aktif TIDAK cocok (ditemukan ${GOT:-?}, acuan ${EXPECTED:-?})"
  fi
  if echo "$OUT" | grep -q "Alias name: vtuberforge"; then
    ok "alias vtuberforge ada"
  else
    bad "alias vtuberforge tidak ditemukan"
  fi
  # kunci harus 4096 bit
  if echo "$OUT" | grep -qiE "4096-bit RSA|4096 bit RSA|\(4096\)"; then
    ok "kunci RSA 4096-bit"
  else
    bad "kunci bukan 4096-bit"
  fi
fi

# 3) password lama tidak boleh muncul di mana pun
OLD_PAT='[Vv]tuber[Ff]orge20[0-9][0-9]'
if git -C "$ROOT" grep -qE "$OLD_PAT" -- . 2>/dev/null; then
  bad "password lama masih ada di berkas ter-track"
else
  ok "working tree bersih dari password lama"
fi
if [ "$(git -C "$ROOT" log -S"$(echo "$OLD_PAT" | sed 's/\[Vv\]/V/;s/\[Ff\]/F/;s/\[0-9\]/2/g')" --all --oneline 2>/dev/null | wc -l)" -eq 0 ]; then
  ok "git history bersih dari password lama"
else
  bad "password lama masih ada di git history"
fi
if git -C "$ROOT" rev-list --objects --all | grep -qE 'release\.keystore|\.jks$|user_keystore\.md|\.b64$'; then
  bad "ada berkas keystore di git history"
else
  ok "tidak ada berkas keystore di git history"
fi

# 4) APK (opsional)
APK="$(find "$ROOT/app/build/outputs/apk" -name '*release*.apk' 2>/dev/null | head -1 || true)"
SIGNER="${ANDROID_HOME:-}/build-tools/35.0.0/apksigner"
[ -x "$SIGNER" ] || SIGNER="$(command -v apksigner || true)"
if [ -n "$APK" ] && [ -n "${SIGNER:-}" ]; then
  A="$(("$SIGNER" verify --print-certs "$APK") | sed -n 's/.*SHA-256 digest: //p' | head -1 | tr -d '[:space:]' | tr 'a-f' 'A-F')"
  if [ "$A" = "$EXPECTED" ]; then ok "APK ditandatangani kunci baru"; else bad "APK memakai kunci lain"; fi
else
  echo "… lewati verifikasi APK (APK atau apksigner belum ada)"
fi

echo
echo "$PASS lulus, $FAIL gagal"
[ "$FAIL" -eq 0 ] || exit 1
