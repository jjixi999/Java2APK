#!/usr/bin/env bash
# Builds the phone app. Ubuntu packages: openjdk aapt apksigner zipalign dalvik-exchange
# android-sdk-platform-23 libecj-java libapksig-java libasm-java, plus Node.js for the templates.
# libxz-java, and ../swing-pack/swing.zip (see ../swing-pack/build.sh).
# Usage: KEYSTORE=my.p12 KEYSTORE_PASSWORD=... ./build.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
jar="${JAVA2APK_ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}"
apksig="${JAVA2APK_APKSIG_JAR:-/usr/share/java/apksig.jar}"
dx="${JAVA2APK_DX_JAR:-/usr/share/java/com.android.dx-10.0.0.jar}"
asm="${JAVA2APK_ASM_JAR:-/usr/share/java/asm.jar}"
asm_tree="${JAVA2APK_ASM_TREE_JAR:-/usr/share/java/asm-tree.jar}"
xz="${JAVA2APK_XZ_JAR:-/usr/share/java/xz.jar}"
libs="$here/libs/ecj-3.26.jar $apksig $dx $asm $asm_tree"
cp_libs="$(echo $libs | tr ' ' ':')"
tmp="$(mktemp -d)"
mkdir -p "$tmp/engine" "$tmp/gen" "$tmp/classes" "$tmp/assets" "$tmp/res_java"

for file in "$jar" $libs "$xz"; do
  [[ -f "$file" ]] || { echo "Required build file not found: $file" >&2; exit 1; }
done

javac -nowarn --release 8 -cp "$cp_libs" -d "$tmp/engine" "$here"/engine/app/java2apk/engine/*.java
java -cp "$tmp/engine:$cp_libs" app.java2apk.engine.BuildLibs "$tmp/libs.jar" $libs

cp "$here/assets/page.html" "$tmp/assets/"
bash "$here/compile-jar.sh" "$jar" "$tmp/assets/android.jar"
bash "$here/icon-template.sh" "$jar" "$tmp/assets"
node "$here/templates.js" "$tmp/assets"
cp "$here"/online/*.txt "$tmp/assets/"
javac -nowarn -d "$tmp/makejdk" "$here/online/MakeJdk.java"
java -cp "$tmp/makejdk" MakeJdk "$tmp/assets/jdk.jar"

# the two class libraries shrink far more with xz when they are not compressed one class at a time
for name in android jdk; do
  mkdir "$tmp/$name" && (cd "$tmp/$name" && unzip -qo "$tmp/assets/$name.jar" $([ $name = android ] && echo "*.class") && zip -qr -X -0 "$tmp/$name.stored" .)
  rm "$tmp/assets/$name.jar"
  xz -c --check=crc32 --lzma2=preset=9e,dict=16MiB "$tmp/$name.stored" > "$tmp/assets/$name.jar.xz"
done
cp "$here/../swing-pack/swing.zip" "$tmp/assets/"

aapt package -f -m -0 arsc -0 xz -0 zip -M "$here/AndroidManifest.xml" -S "$here/res" -A "$tmp/assets" -I "$jar" -J "$tmp/gen" -F "$tmp/app.apk"
javac -nowarn -source 8 -target 8 -bootclasspath "$jar" -cp "$tmp/engine:$cp_libs:$xz" -d "$tmp/classes" $(find "$here/src" "$tmp/gen" -name '*.java')
rm "$tmp/engine/app/java2apk/engine/BuildLibs.class"
unzip -qo "$xz" -x "META-INF/*" -d "$tmp/classes"
dalvik-exchange --dex --min-sdk-version=26 --output="$tmp/classes.dex" "$tmp/libs.jar" "$tmp/engine" "$tmp/classes"

# the compiler loads its parser tables and messages as Java resources
(cd "$tmp/res_java" && unzip -q "$tmp/libs.jar" -x '*.class')
(cd "$tmp" && aapt add app.apk classes.dex >/dev/null)
(cd "$tmp/res_java" && zip -qr "$tmp/app.apk" .)
zipalign -f 4 "$tmp/app.apk" "$tmp/aligned.apk"
apksigner sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASSWORD --out "$here/Java2APK.apk" "$tmp/aligned.apk"
apksigner verify "$here/Java2APK.apk"
echo "Built $here/Java2APK.apk"
