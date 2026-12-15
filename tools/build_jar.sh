#!/usr/bin/env bash
# ============================================================================
# tools/build_jar.sh — rekonstruksi & build ulang .jar proyek (tanpa black box)
# ============================================================================
# Kebijakan repo:
#   - `.jar` hasil build  -> TIDAK di-commit (.gitignore) + dicatat di DELETE.md
#   - `.jar` dependensi   -> disimpan di app/libs/, asal-usul didokumentasikan
#   - tidak pernah menambal .class biner; selalu: decompile -> edit source ->
#     recompile -> `jar cf`
#
# Struktur yang diharapkan untuk setiap jar yang dibangun ulang:
#
#   tools/<nama_jar>/
#       src/                 # sumber hasil dekompilasi / rekonstruksi
#       manifest.mf          # opsional (Main-Class, dsb.)
#       build.sh             # opsional, dipanggil bila ada
#
# Pakai:
#   tools/build_jar.sh --list                       # inventaris .jar
#   tools/build_jar.sh --inspect <file.jar>         # manifest + daftar kelas
#   tools/build_jar.sh --decompile <file.jar> <dst> # cfr/jadx/javap
#   tools/build_jar.sh --build <nama_jar>           # javac + jar cf
#   tools/build_jar.sh --verify <lama.jar> <baru.jar>
# ============================================================================
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="$ROOT/tools"

RED=$'\033[31m'; GRN=$'\033[32m'; YEL=$'\033[33m'; RST=$'\033[0m'
[ -t 1 ] || { RED=''; GRN=''; YEL=''; RST=''; }
die() { printf '%s%s%s\n' "$RED" "$1" "$RST" >&2; exit 1; }
info() { printf '%s\n' "$1"; }

need() { command -v "$1" >/dev/null 2>&1 || die "butuh '$1' di PATH"; }

sha() { sha256sum "$1" | cut -d' ' -f1; }

# ------------------------------------------------------------------- list
cmd_list() {
    info "Inventaris .jar (tanpa build/, target/, .gradle/, node_modules/):"
    local found=0
    while IFS= read -r j; do
        found=1
        local rel="${j#$ROOT/}"
        printf '  %-58s %8s  %s\n' "$rel" "$(du -h "$j" | cut -f1)" "$(sha "$j" | cut -c1-16)…"
        # Dokumentasi asal-usul wajib untuk dependensi runtime.
        case "$rel" in
            gradle/wrapper/*) printf '      %s(asli Gradle — jangan diubah)%s\n' "$YEL" "$RST" ;;
            app/libs/*)       printf '      %sdependensi runtime: catat asal & versi di AGENTS_GUIDE.md%s\n' "$YEL" "$RST" ;;
        esac
    done < <(find "$ROOT" -name '*.jar' \
                -not -path '*/build/*' -not -path '*/target/*' \
                -not -path '*/.gradle/*' -not -path '*/node_modules/*' | sort)
    [ "$found" -eq 1 ] || info "  (tidak ada .jar)"
}

# ---------------------------------------------------------------- inspect
cmd_inspect() {
    local jar="$1"; [ -f "$jar" ] || die "tidak ada: $jar"
    need jar
    info "Berkas   : ${jar#$ROOT/}"
    info "Ukuran   : $(du -h "$jar" | cut -f1) ($(stat -c %s "$jar") byte)"
    info "SHA-256  : $(sha "$jar")"
    info ""
    info "MANIFEST:"
    if unzip -p "$jar" META-INF/MANIFEST.MF 2>/dev/null | sed 's/^/  /'; then :; else info "  (tidak ada manifest)"; fi
    info ""
    local n
    n="$(jar tf "$jar" | grep -c '\.class$' || true)"
    info "Kelas    : ${n:-0}"
    jar tf "$jar" | grep '\.class$' | sed 's|/|.|g; s|\.class$||' | sed 's/^/  /' | head -40
    [ "${n:-0}" -gt 40 ] && info "  … ($((n-40)) kelas lagi)"
    info ""
    info "Resource non-kelas:"
    jar tf "$jar" | grep -v '\.class$' | grep -v '/$' | sed 's/^/  /' | head -20
    info ""
    local base; base="$(basename "$jar" .jar)"
    if [ -d "$TOOLS/$base/src" ]; then
        info "${GRN}sumber tersedia${RST}: tools/$base/src (rebuild: tools/build_jar.sh --build $base)"
    else
        info "${YEL}sumber TIDAK ada${RST}: rekonstruksi dulu (--decompile), jangan dibiarkan black box"
    fi
}

# -------------------------------------------------------------- decompile
cmd_decompile() {
    local jar="$1" dst="${2:-}"
    [ -f "$jar" ] || die "tidak ada: $jar"
    [ -n "$dst" ] || dst="$TOOLS/$(basename "$jar" .jar)/src"
    mkdir -p "$dst"
    if command -v cfr >/dev/null 2>&1; then
        info "decompile dengan CFR → $dst"
        cfr "$jar" --outputdir "$dst" || die "cfr gagal"
    elif command -v jadx >/dev/null 2>&1; then
        info "decompile dengan jadx → $dst"
        jadx -d "$dst" --no-res "$jar" || die "jadx gagal"
    elif command -v javap >/dev/null 2>&1; then
        info "CFR/jadx tidak ada — memakai javap -c -p (bytecode, bukan Java)"
        mkdir -p "$dst/bytecode"
        local tmp; tmp="$(mktemp -d)"; (cd "$tmp" && jar xf "$jar") || die "gagal ekstrak"
        while IFS= read -r c; do
            local out="$dst/bytecode/${c%.class}.txt"
            mkdir -p "$(dirname "$out")"
            javap -c -p -classpath "$tmp" "${c%.class}" > "$out" 2>/dev/null || true
        done < <(cd "$tmp" && find . -name '*.class' | sed 's|^\./||')
        rm -rf "$tmp"
        info "javap selesai. Rekonstruksi manual ke .java lalu build."
    else
        die "tidak ada cfr/jadx/javap — pasang JDK 17 (javap) minimal"
    fi
    info "Hasil di: ${dst#$ROOT/}"
}

# ------------------------------------------------------------------ build
cmd_build() {
    local name="$1"
    local dir="$TOOLS/$name"
    [ -d "$dir/src" ] || die "tidak ada $dir/src"
    if [ -x "$dir/build.sh" ]; then
        info "memakai $dir/build.sh"
        (cd "$dir" && ./build.sh) || die "build.sh gagal"
        return
    fi
    need javac; need jar
    local out="$dir/$name.jar" classes; classes="$(mktemp -d)"
    local -a srcdirs=()
    while IFS= read -r d; do srcdirs+=("$d"); done < <(find "$dir/src" -type d)
    local files; files="$(find "$dir/src" -name '*.java')"
    [ -n "$files" ] || die "tidak ada .java di $dir/src"
    info "javac → $classes"
    # shellcheck disable=SC2086
    javac -encoding UTF-8 -d "$classes" -sourcepath "$(IFS=:; echo "${srcdirs[*]}")" $files || die "javac gagal"
    if [ -f "$dir/manifest.mf" ]; then
        jar cfm "$out" "$dir/manifest.mf" -C "$classes" . || die "jar gagal"
    else
        jar cf "$out" -C "$classes" . || die "jar gagal"
    fi
    rm -rf "$classes"
    info "${GRN}OK${RST} $out ($(du -h "$out" | cut -f1)) sha256=$(sha "$out" | cut -c1-16)…"
    info "Verifikasi: tools/build_jar.sh --verify <jar_lama> $out"
}

# ----------------------------------------------------------------- verify
cmd_verify() {
    local a="$1" b="$2"
    need jar
    [ -f "$a" ] && [ -f "$b" ] || die "kedua jar harus ada"
    local la lb; la="$(mktemp)"; lb="$(mktemp)"
    jar tf "$a" | sort > "$la"; jar tf "$b" | sort > "$lb"
    info "== perbandingan isi"
    if diff -u "$la" "$lb" > /tmp/jar_diff.txt; then
        info "  ${GRN}identik${RST} (daftar kelas/resource sama)"
    else
        info "  ${YEL}berbeda${RST}: lihat /tmp/jar_diff.txt"
        sed 's/^/    /' /tmp/jar_diff.txt | head -30
    fi
    local ma mb; ma="$(unzip -p "$a" META-INF/MANIFEST.MF 2>/dev/null | grep -v '^$' | sort)"
    mb="$(unzip -p "$b" META-INF/MANIFEST.MF 2>/dev/null | grep -v '^$' | sort)"
    [ "$ma" = "$mb" ] && info "  manifest sama" || info "  ${YEL}manifest berbeda${RST}"
    info "  sha256 lama: $(sha "$a")"
    info "  sha256 baru: $(sha "$b")"
    rm -f "$la" "$lb"
}

# ------------------------------------------------------------------- main
case "${1:-}" in
    --list) cmd_list ;;
    --inspect) shift; [ $# -ge 1 ] || die "pakai: --inspect <file.jar>"; cmd_inspect "$1" ;;
    --decompile) shift; [ $# -ge 1 ] || die "pakai: --decompile <file.jar> [dst]"; cmd_decompile "$1" "${2:-}" ;;
    --build) shift; [ $# -ge 1 ] || die "pakai: --build <nama_jar>"; cmd_build "$1" ;;
    --verify) shift; [ $# -ge 2 ] || die "pakai: --verify <lama.jar> <baru.jar>"; cmd_verify "$1" "$2" ;;
    *) sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
