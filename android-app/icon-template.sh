#!/usr/bin/env bash
# Usage: icon-template.sh <android.jar> <assets dir>
# Makes a one-entry resource table, so APKs built on the phone can carry their own launcher icon without aapt.
set -euo pipefail
t="$(mktemp -d)"
mkdir -p "$t/res/drawable" "$t/gen"
cp "$(dirname "$0")/res/drawable/icon.png" "$t/res/drawable/j2a_icon.png"
echo '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="app.java2apk.tpl"/>' > "$t/AndroidManifest.xml"
aapt package -f -m -0 arsc -M "$t/AndroidManifest.xml" -S "$t/res" -I "$1" -J "$t/gen" -F "$t/tpl.apk"
unzip -p "$t/tpl.apk" resources.arsc > "$2/icon.arsc"
grep -o 'j2a_icon=0x[0-9a-f]*' "$t/gen/app/java2apk/tpl/R.java" | cut -d= -f2 > "$2/icon.id"
rm -rf "$t"
