#!/usr/bin/env bash
# The library user code compiles against: android.jar plus placeholders that lambdas need.
# usage: compile-jar.sh android.jar out.jar
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
t="$(mktemp -d)"
javac -nowarn -source 8 -target 8 -bootclasspath "$1" -d "$t" "$here"/stubs/java/lang/invoke/*.java
cp "$1" "$2"
chmod u+w "$2"
(cd "$t" && zip -qr "$(realpath "$2")" java)
