#!/usr/bin/env bash
# Builds swing.zip, the offline Swing runtime that is put inside Java2APK. Needs JDK 21, clang, lld,
# dalvik-exchange, libxz-java, libasm-java, fonts-dejavu-core and the Android Java runtime from
# https://github.com/AngelAuraMC/angelauramc-openjdk-build/releases/download/download_jre21/jre21-android-arm64.tar.xz
# Usage: JRE_TAR=jre21-android-arm64.tar.xz ./build.sh
set -euo pipefail
R="$(cd "$(dirname "$0")" && pwd)"
"$R/native/build.sh" "$JRE_TAR"; "$R/toolkit/build.sh"
t="$(mktemp -d)"; jar=/usr/lib/android-sdk/platforms/android-23/android.jar
mkdir -p $t/rt/jre $t/rt/fonts $t/assets $t/classes
tar -xJf "$JRE_TAR" -C $t/rt/jre
rm -rf $t/rt/jre/lib/src.zip $t/rt/jre/lib/ct.sym
find $t/rt/jre -type l -delete
"$R/slim.sh" $t/rt/jre/lib/modules
cp /usr/share/fonts/truetype/dejavu/DejaVuSans{,-Bold}.ttf /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf $t/rt/fonts/
cp $R/toolkit.jar $R/toolkit/fontconfig.properties.in $t/rt/
rm -rf $t/rt/jre/lib/fonts $t/rt/jre/lib/classlist
(cd $t/rt && zip -qr -X -0 $t/runtime.zip .)
xz -c --check=crc32 --lzma2=preset=9e,dict=16MiB $t/runtime.zip > $t/assets/runtime.zip.xz
cp_asm=/usr/share/java/asm.jar:/usr/share/java/asm-tree.jar
xz=/usr/share/java/xz.jar
javac -nowarn --release 8 -cp $jar:$xz -d $t/classes $(find $R/shell/src -name '*.java')
javac -nowarn --release 8 -cp $cp_asm -d $t/tools $R/tools/*.java $R/../android-app/engine/app/java2apk/engine/Desugar.java
java -cp $t/tools:$cp_asm Run $t/classes
unzip -qo $xz -x "META-INF/*" -d $t/classes
dalvik-exchange --dex --min-sdk-version=26 --output=$t/classes.dex $t/classes
mkdir -p $t/zip/assets $t/zip/lib/arm64-v8a
cp $t/classes.dex $t/zip/
cp $t/assets/runtime.zip.xz $t/zip/assets/
cp $R/native/out/*.so $t/zip/lib/arm64-v8a/
rm -f $R/swing.zip
# stored, so the phone can copy the entries straight into the app it builds
(cd $t/zip && zip -qr -X -0 $R/swing.zip classes.dex lib assets)
rm -rf $t
