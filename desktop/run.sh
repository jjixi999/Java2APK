#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
classes="$root/desktop/build/classes"
libdir="${JAVA2APK_LIB_DIR:-/usr/share/java}"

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
  [[ -f "$jar" ]] || fail "Required Java library not found: $jar (set JAVA2APK_LIB_DIR or its specific *_JAR variable)."
done

mkdir -p "$classes"
node "$root/android-app/templates.js" "$classes"
classpath="$classes:$root/android-app/libs/ecj-3.26.jar:$apksig:$dx:$asm:$asm_tree"
mapfile -t sources < <(find "$root/android-app/engine/app/java2apk/engine" "$root/desktop/src" -name '*.java' -type f | sort)
javac -encoding UTF-8 -cp "$classpath" -d "$classes" "${sources[@]}"
export JAVA2APK_ANDROID_JAR="$android_jar"
exec java -cp "$classpath" app.java2apk.desktop.DesktopApp
