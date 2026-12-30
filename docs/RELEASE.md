# Publishing a release

Pushing the `v6.1` tag runs `.github/workflows/release.yml`. It builds the self-contained
Windows and Linux desktop bundles and the Android APK, then attaches all three files to the
GitHub release.

Before tagging, configure these repository Actions secrets:

- `ANDROID_RELEASE_KEYSTORE_BASE64`: the base64-encoded PKCS#12 release keystore used to sign
  the v6.0 APK.
- `ANDROID_RELEASE_KEYSTORE_PASSWORD`: its password.

The v6.0 keystore must be used: Android will not install v6.1 as an update if it is signed
with a different key. Never commit or attach the keystore or password. The workflow stops
before publishing if either secret is missing.

The release artifacts are `Java2APK-v6.1.apk`, `Java2APK-v6.1-windows-x64.zip` (contains
`Java2APK.exe` and its runtime), and `Java2APK-v6.1-linux-x64.tar.gz`.
