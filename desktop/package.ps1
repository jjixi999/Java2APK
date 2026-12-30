$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$out = if ($args.Count -gt 0) { $args[0] } else { Join-Path $PSScriptRoot "dist" }
$classes = Join-Path $PSScriptRoot "build/classes"
$stage = Join-Path $PSScriptRoot "build/package-input"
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
foreach ($jar in @($apksig, $asm, $asmTree, $dx, $ecj)) {
    if (-not $jar -or -not (Test-Path $jar)) { throw "Required Java library not found: $jar." }
}

New-Item -ItemType Directory -Force $out | Out-Null
if (Test-Path (Join-Path $out "Java2APK")) { throw "Remove the existing Java2APK image before packaging again." }
if (Test-Path $classes) { Remove-Item -Recurse -Force $classes }
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $classes, $stage | Out-Null
node (Join-Path $root "android-app/templates.js") $classes
if ($LASTEXITCODE -ne 0) { throw "Could not generate APK templates." }
$engine = Get-ChildItem (Join-Path $root "android-app/engine/app/java2apk/engine") -Filter *.java -Recurse | ForEach-Object FullName
$desktop = Get-ChildItem (Join-Path $PSScriptRoot "src") -Filter *.java -Recurse | ForEach-Object FullName
$sources = @($engine) + @($desktop)
$classpath = (@($classes, $ecj, $apksig, $dx, $asm, $asmTree) -join [IO.Path]::PathSeparator)
javac -encoding UTF-8 -cp $classpath -d $classes $sources
if ($LASTEXITCODE -ne 0) { throw "Desktop app compilation failed." }
$manifest = @(
    "Manifest-Version: 1.0",
    "Class-Path: ecj-3.26.jar $([IO.Path]::GetFileName($apksig)) $([IO.Path]::GetFileName($dx)) $([IO.Path]::GetFileName($asm)) $([IO.Path]::GetFileName($asmTree))",
    ""
) -join "`r`n"
[IO.File]::WriteAllText((Join-Path $stage "MANIFEST.MF"), $manifest, [Text.Encoding]::ASCII)
jar --create --file (Join-Path $stage "java2apk-desktop.jar") --main-class app.java2apk.desktop.DesktopApp `
    --manifest (Join-Path $stage "MANIFEST.MF") -C $classes .
if ($LASTEXITCODE -ne 0) { throw "Could not package desktop classes." }
Copy-Item $ecj, $apksig, $dx, $asm, $asmTree, $androidJar, (Join-Path $root "THIRD_PARTY_NOTICES.md") -Destination $stage

jpackage --type app-image --name Java2APK --app-version 6.1 --input $stage `
    --main-jar java2apk-desktop.jar --main-class app.java2apk.desktop.DesktopApp `
    --dest $out --vendor Java2APK
if ($LASTEXITCODE -ne 0) { throw "Could not create the Windows application image." }
Compress-Archive -Path (Join-Path $out "Java2APK") -DestinationPath (Join-Path $out "Java2APK-v6.1-windows-x64.zip") -Force
