$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$classes = Join-Path $PSScriptRoot "build/classes"
$libDir = if ($env:JAVA2APK_LIB_DIR) { $env:JAVA2APK_LIB_DIR } else { Join-Path $PSScriptRoot "lib" }

$androidJar = $env:JAVA2APK_ANDROID_JAR
if (-not $androidJar) {
    $sdk = if ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { $env:ANDROID_HOME }
    if ($sdk) { $androidJar = Join-Path $sdk "platforms/android-23/android.jar" }
}
if (-not $androidJar -or -not (Test-Path $androidJar)) {
    throw "Android API 23 not found. Set ANDROID_SDK_ROOT or JAVA2APK_ANDROID_JAR."
}

$apksig = if ($env:JAVA2APK_APKSIG_JAR) { $env:JAVA2APK_APKSIG_JAR } else { Join-Path $libDir "apksig.jar" }
$asm = if ($env:JAVA2APK_ASM_JAR) { $env:JAVA2APK_ASM_JAR } else { Join-Path $libDir "asm.jar" }
$asmTree = if ($env:JAVA2APK_ASM_TREE_JAR) { $env:JAVA2APK_ASM_TREE_JAR } else { Join-Path $libDir "asm-tree.jar" }
$dx = $env:JAVA2APK_DX_JAR
if (-not $dx) {
    $dx = Get-ChildItem $libDir -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -eq "dx.jar" -or $_.Name -match "^com\.android\.dx-.*\.jar$" } |
        Select-Object -First 1 -ExpandProperty FullName
}
$ecj = Join-Path $root "android-app/libs/ecj-3.26.jar"
$jars = @($apksig, $asm, $asmTree, $dx, $ecj)
foreach ($jar in $jars) {
    if (-not $jar -or -not (Test-Path $jar)) { throw "Required Java library not found: $jar. Set JAVA2APK_LIB_DIR or its specific *_JAR variable." }
}

New-Item -ItemType Directory -Force $classes | Out-Null
node (Join-Path $root "android-app/templates.js") $classes
if ($LASTEXITCODE -ne 0) { throw "Could not generate APK templates." }
$engine = Get-ChildItem (Join-Path $root "android-app/engine/app/java2apk/engine") -Filter *.java -Recurse | ForEach-Object FullName
$desktop = Get-ChildItem (Join-Path $PSScriptRoot "src") -Filter *.java -Recurse | ForEach-Object FullName
$sources = @($engine) + @($desktop)
$classpath = (@($classes, $ecj, $apksig, $dx, $asm, $asmTree) -join [IO.Path]::PathSeparator)
javac -encoding UTF-8 -cp $classpath -d $classes $sources
if ($LASTEXITCODE -ne 0) { throw "Desktop app compilation failed." }
$env:JAVA2APK_ANDROID_JAR = $androidJar
java -cp $classpath app.java2apk.desktop.DesktopApp
