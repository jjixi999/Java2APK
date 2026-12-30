#!/usr/bin/env bash
# Usage: slim.sh <lib/modules>   Relinks the runtime in place without the translations, developer tools
# and debug data a Swing program does not need.
set -euo pipefail
R="$(cd "$(dirname "$0")" && pwd)"; t="$(mktemp -d)"; asm=/usr/share/java/asm.jar
jimage extract --dir "$t/x" "$1"
javac -cp $asm -d "$t/t" "$R/tools/NoHashes.java"
java -cp "$t/t:$asm" NoHashes "$t/x/java.base/module-info.class"
mkdir "$t/mods"
for m in "$t"/x/*; do jar --create --file "$t/mods/$(basename "$m").jar" -C "$m" .; done
jlink --module-path "$t/mods" \
  --add-modules java.se,jdk.unsupported,jdk.charsets,jdk.crypto.ec,jdk.zipfs,jdk.accessibility,jdk.xml.dom,jdk.net \
  --disable-plugin generate-jli-classes --strip-debug --no-header-files --no-man-pages --output "$t/img"
cp "$t/img/lib/modules" "$1"
rm -rf "$t"
