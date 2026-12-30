#!/usr/bin/env bash
# Tests the phone engine on a PC, using the same rewritten libraries the app ships.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
jar=/usr/lib/android-sdk/platforms/android-23/android.jar
libs="$here/libs/ecj-3.26.jar /usr/share/java/apksig.jar /usr/share/java/com.android.dx-10.0.0.jar /usr/share/java/asm.jar /usr/share/java/asm-tree.jar"
cp_libs="$(echo $libs | tr ' ' ':')"
t="$(mktemp -d)"
mkdir -p "$t/engine" "$t/test" "$t/assets" "$t/out"
javac -nowarn --release 8 -cp "$cp_libs" -d "$t/engine" "$here"/engine/app/java2apk/engine/*.java
java -cp "$t/engine:$cp_libs" app.java2apk.engine.BuildLibs "$t/libs.jar" $libs
node "$here/templates.js" "$t/assets"
cp "$here"/online/*.txt "$t/assets/"
javac -nowarn -d "$t/makejdk" "$here/online/MakeJdk.java"
java -cp "$t/makejdk" MakeJdk "$t/assets/jdk.jar"
bash "$here/compile-jar.sh" "$jar" "$t/android.jar"
zip -qd "$t/android.jar" "res/*" "assets/*" resources.arsc AndroidManifest.xml 2>/dev/null || true  # the app ships classes only
bash "$here/icon-template.sh" "$jar" "$t/assets"
javac -nowarn --release 8 -cp "$t/engine:$t/libs.jar" -d "$t/test" "$here/test/EngineTest.java" "$here/test/DesugarTest.java"
export KEYSTORE_PASSWORD=test-password-123
keytool -genkeypair -keystore "$t/test.p12" -storetype PKCS12 -alias app -keyalg RSA -keysize 2048 -validity 100 -dname CN=test -storepass:env KEYSTORE_PASSWORD 2>/dev/null
java -Xverify:all -cp "$t/engine:$t/libs.jar:$t/test" EngineTest "$t/android.jar" "$t/assets" "$t/out" "$t/test.p12" "$@"
for f in "$t"/out/*.apk; do
  apksigner verify "$f"
  aapt dump badging "$f" | grep -E "^(package|launchable-activity|targetSdk)"
  echo "invoke-custom in $(basename "$f"): $(dexdump -d "$f" | grep -c invoke-custom || true)"
done
# rewritten lambdas must print exactly what the originals print
mkdir -p "$t/l1" "$t/l2"
for release in 8 17; do
  rm -f "$t"/l1/*.class "$t"/l2/*.class
  javac -nowarn --release $release -d "$t/l1" "$here/test/Lambdas.java" 2>/dev/null
  java -cp "$t/l1" Lambdas > "$t/before.txt"
  java -cp "$t/engine:$t/libs.jar:$t/test" DesugarTest "$t/l1" "$t/l2"
  java -Xverify:all -cp "$t/l2" Lambdas > "$t/after.txt"
  diff "$t/before.txt" "$t/after.txt" && echo "ok   lambda rewrite matches (Java $release)"
done
echo "OUTPUT=$t/out"
