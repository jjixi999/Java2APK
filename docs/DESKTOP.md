# Java2APK Desktop

The desktop edition is a native Java Swing application for Windows and Linux. It uses the
same APK builder as the Android app and can build signed APKs from a `.java` file or a ZIP
project containing Java sources or a web project.

## Supported systems

The release bundles a 64-bit Java runtime and **Android API 23**, so no Java or Android SDK
installation is needed to run the Windows or Linux desktop release.

To run from source, use a 64-bit JDK 17 or newer and an Android SDK installation containing **Android API 23**.
The desktop UI is Java/Swing and does not depend on Windows- or Linux-specific UI frameworks.
It is intended for supported Windows 10/11 and current Linux distributions; older operating
systems that cannot run the required JDK are not supported.

## Build dependencies

The build also needs Node.js 22.13 or newer (to generate the same Java activity templates used
by the phone app) and these Java libraries:

- Eclipse Compiler for Java 3.26 (`android-app/libs/ecj-3.26.jar` is included)
- Android `apksig.jar`
- Android `dx.jar` (or `com.android.dx-*.jar`)
- ASM `asm.jar` and `asm-tree.jar`

On Linux, set `ANDROID_SDK_ROOT` and install the Java libraries in `/usr/share/java`, or set
`JAVA2APK_LIB_DIR` to their folder. On Windows, set `ANDROID_SDK_ROOT` and put those libraries
in `desktop/lib`, or use the `JAVA2APK_*_JAR` environment variables to point to each file.
Both launch scripts also accept `JAVA2APK_ANDROID_JAR` to specify `android.jar` directly.

Run the app from source with:

```bash
# Linux
bash desktop/run.sh

# Windows PowerShell
powershell -ExecutionPolicy Bypass -File desktop/run.ps1
```

To create a self-contained desktop image from source, provide the dependencies above and run
`bash desktop/package.sh` on Linux or `powershell -ExecutionPolicy Bypass -File desktop/package.ps1`
on Windows. The Windows image contains `Java2APK.exe`; the release ZIP preserves its bundled
runtime and libraries, so do not extract and distribute the launcher by itself.

The first successful build creates a signing key at `~/.java2apk/desktop-signing.p12`
(Windows: `%USERPROFILE%\.java2apk\desktop-signing.p12`). Choose a password of at least
8 characters in the app and keep a backup of this file: APK updates must continue to use
the same signing key.

The desktop app builds Android Activity, console Java, and web projects. Swing/AWT projects
need the optional phone Swing runtime pack; set `JAVA2APK_SWING_APK` and
`JAVA2APK_DESKTOP_JAR` to enable that path. Gradle projects, external JAR/AAR libraries,
and online CheerpJ builds are not included in this desktop edition.
