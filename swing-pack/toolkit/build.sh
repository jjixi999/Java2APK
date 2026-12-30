#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; t="$(mktemp -d)"
javac -nowarn --release 21 --patch-module java.desktop="$here/src/main/java" -d "$t" $(find "$here/src/main/java" -name '*.java')
jar --create --file "$here/../toolkit.jar" -C "$t" .
rm -rf "$t"
