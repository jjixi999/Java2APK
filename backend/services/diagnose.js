'use strict';
// Turns a failed build log into a short explanation. The category idea comes from AndroidForge's
// diagnose_failure.py (MIT); the patterns here are our own.
const RULES = [
  [/uses Swing\/AWT/, 'Desktop UI', 'Android has no Swing or AWT. The screens have to be rewritten with Android views, or shown as a web page.'],
  [/time limit/, 'Time limit', 'The build ran longer than allowed. The owner can raise the limit in System settings.'],
  [/OutOfMemoryError|Metaspace|Cannot allocate memory|exit 137/, 'Out of memory', 'Raise the build memory limit in System settings.'],
  [/No space left on device/, 'Disk full', 'Raise the build disk limit or free space on the worker.'],
  [/Could not resolve|Could not GET|UnknownHostException|No cached version/, 'Dependencies', 'A library could not be downloaded. Gradle builds need the restricted network set by GRADLE_NETWORK, or a pre-filled cache.'],
  [/SDK location not found|failed to find target|Failed to find (target|Build Tools)|licen[cs]es? (have|has) not been accepted/i, 'Android SDK', 'The builder image lacks this SDK platform or build-tools version. Add it to the image.'],
  [/Unsupported class file major version|requires Java \d+|Android Gradle plugin requires Java/, 'JDK version', 'The project and the Java version do not match.'],
  [/Minimum supported Gradle version|could not be run with|Gradle [\d.]+ is not installed/i, 'Gradle version', 'The Gradle version does not fit the project, or is not installed in the builder image.'],
  [/Manifest merger failed|AndroidManifest\.xml:\d+/, 'Manifest', 'AndroidManifest.xml has an error; see the lines above.'],
  [/aapt2? failed|AAPT:|resource .* not found|invalid resource/i, 'Resources', 'A file under res/ is invalid or a resource is missing.'],
  [/^e: .*\.kt:/m, 'Kotlin compile error', 'Fix the first "e:" line in the log.'],
  [/\.java:\d+: error:|javac failed/, 'Java compile error', 'Fix the first "error:" line in the log.'],
  [/Lambdas and method references/, 'Builder limitation', 'This worker needs the full Android SDK to compile lambdas. Use the Docker builder.'],
  [/container sandbox|Could not start the sandbox/, 'Build environment', 'The build sandbox is not available on the worker.'],
];

function diagnose(log) {
  const hit = RULES.find(([re]) => re.test(log));
  return hit ? `${hit[1]}: ${hit[2]}` : 'No known cause matched. Read the last lines of the build log.';
}

module.exports = { diagnose };
