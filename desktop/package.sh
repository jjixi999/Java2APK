#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
script_dir="$root/desktop"
libdir="${JAVA2APK_LIB_DIR:-/usr/share/java}"
out="${1:-$root/desktop/dist}"
classes="$root/desktop/build/classes"
stage="$root/desktop/build/package-input"

fail() { printf 'Java2APK Desktop: %s\n' "$1" >&2; exit 1; }
android_jar="${JAVA2APK_ANDROID_JAR:-}"
if [[ -z "$android_jar" ]]; then
  sdk="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
  [[ -n "$sdk" ]] && android_jar="$sdk/platforms/android-23/android.jar"
fi
[[ -f "$android_jar" ]] || fail "Android API 23 not found. Set ANDROID_SDK_ROOT or JAVA2APK_ANDROID_JAR."

apksig="${JAVA2APK_APKSIG_JAR:-$libdir/apksig.jar}"
asm="${JAVA2APK_ASM_JAR:-$libdir/asm.jar}"
asm_tree="${JAVA2APK_ASM_TREE_JAR:-$libdir/asm-tree.jar}"
dx="${JAVA2APK_DX_JAR:-}"
if [[ -z "$dx" ]]; then
  for candidate in "$libdir/dx.jar" "$libdir"/com.android.dx-*.jar; do
    [[ -f "$candidate" ]] && dx="$candidate" && break
  done
fi
for jar in "$apksig" "$asm" "$asm_tree" "$dx" "$root/android-app/libs/ecj-3.26.jar"; do
  [[ -f "$jar" ]] || fail "Required Java library not found: $jar."
done

mkdir -p "$out"
out="$(cd "$out" && pwd)"
[[ ! -e "$out/Java2APK" ]] || fail "Remove the existing $out/Java2APK image before packaging again."
rm -rf "$classes" "$stage"
mkdir -p "$classes" "$stage"
node "$root/android-app/templates.js" "$classes"
classpath="$classes:$root/android-app/libs/ecj-3.26.jar:$apksig:$dx:$asm:$asm_tree"
mapfile -t sources < <(find "$root/android-app/engine/app/java2apk/engine" "$script_dir/src" -name '*.java' -type f | sort)
javac -encoding UTF-8 -cp "$classpath" -d "$classes" "${sources[@]}"
jar --create --file "$stage/java2apk-desktop.jar" --main-class app.java2apk.desktop.DesktopApp -C "$classes" .
cp "$root/android-app/libs/ecj-3.26.jar" "$apksig" "$dx" "$asm" "$asm_tree" "$stage/"
cp "$android_jar" "$stage/android.jar"
cp "$root/THIRD_PARTY_NOTICES.md" "$stage/"

separator=':'
if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* || "$(uname -s)" == CYGWIN* ]]; then
  separator=';'
fi
app_classpath="java2apk-desktop.jar${separator}ecj-3.26.jar${separator}$(basename "$apksig")${separator}$(basename "$dx")${separator}$(basename "$asm")${separator}$(basename "$asm_tree")"
jpackage --type app-image --name Java2APK --app-version 6.1 --input "$stage" \
  --main-jar java2apk-desktop.jar --main-class app.java2apk.desktop.DesktopApp \
  --class-path "$app_classpath" --dest "$out" --vendor "Java2APK"
if [[ "$(uname -s)" != MINGW* && "$(uname -s)" != MSYS* && "$(uname -s)" != CYGWIN* ]]; then
  tar -C "$out" -czf "$out/Java2APK-v6.1-linux-x64.tar.gz" Java2APK
fi
