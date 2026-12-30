# Java2APK

Turn a `.java` file, a Java project ZIP or a web project into an Android APK, **right on your phone**.

## Trademark and attribution

Created by Claude. Designed by ChatGPT. Owner and credited author: **Shan Yamiguchi**.

<img src="docs/images/phone.jpg" alt="Java2APK on a phone" width="320">

## Download

**[Download Java2APK for Android](https://github.com/jjixi999/Java2APK/releases/download/v6.1/Java2APK-v6.1.apk)** (Android 8.0 or newer)

1. Open the downloaded APK and allow your browser to install apps.
2. Tap **Start my phone server**.
3. Choose a `.java` or `.zip` file and tap **Build APK**, then **Offline build**.

| | |
|---|---|
| Offline build | Android Java code, web projects and Swing / JFrame programs (Swing needs a 64-bit ARM phone). The finished app works without internet. |
| Online build | Swing / JFrame programs, run by [CheerpJ](https://cheerpj.com) (a third-party product with [its own licence](https://cheerpj.com/docs/licensing)). The finished app needs internet. |

Not supported on the phone: Gradle projects, `res/` folders and external JAR/AAR libraries.
This app is distributed here and not through Google Play, so Android will warn you before installing.

If this is useful to you, a ⭐ helps other people find it. Problems and ideas go in Issues.

## The web platform

This repository also holds a self-hosted, invite-only web version with accounts, upload approval and a build
queue. The rest of this page is about that.

A private platform that turns Java, Gradle or web projects into signed Android APKs.
There is no registration: the owner (`OWNER_EMAIL` in `.env`)
creates every account. Uploads must be approved before they can be built.

## Run it locally (Ubuntu 24.04, or Windows with WSL Ubuntu)

Needs Node.js 22.13 or newer.

```bash
sudo apt-get install openjdk-21-jdk-headless aapt apksigner zipalign dalvik-exchange android-sdk-platform-23
npm ci
cp .env.example .env          # set KEYSTORE_PASSWORD (12+ characters)
npm run owner-password        # set the owner's password
npm start                     # terminal 1: web server
npm run worker                # terminal 2: build worker
```

Open http://localhost:3000 and log in. Google sign-in also works if `GOOGLE_CLIENT_ID` is set.

Tests: `npm test`. Browser walk-through: `npm run test:ui` (needs Playwright with Chromium).
Production: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). What changed and what it borrows: [docs/UPGRADE.md](docs/UPGRADE.md).

## Roles

| Role | Can do |
|---|---|
| Owner | Everything, including settings and roles |
| Delegated admin (off by default) | Review uploads, manage ordinary users, see builds and logs |
| User | Upload, build and download their own projects |

## Two build engines

| Upload | Engine | Notes |
|---|---|---|
| `.java` files (ZIP or single file) | Native Android, built-in builder | Activity or console program |
| `settings.gradle` / `build.gradle(.kts)` | Native Android, Gradle (Java/Kotlin, multi-module) | **Off by default and not tested**; needs Docker |
| `index.html` | Web-to-APK | A WebView wrapper, not native code |

Flutter and Swing/AWT are not supported. With the Ubuntu `dx` toolchain (process mode) lambdas are refused
and only API 23 classes exist. Lifecycle: `PENDING_APPROVAL -> APPROVED -> QUEUED -> PREPARING -> BUILDING ->
SIGNING -> COMPLETED / FAILED / CANCELLED` (or `REJECTED`).

## Security

`BUILD_ISOLATION=process` is **not a sandbox**; production refuses to start with it. Docker mode runs each
build without capabilities, read-only, non-root, with memory, CPU, process, time and disk limits, and without
network (except Gradle, on the network you name). The Docker socket given to the worker is equivalent to root
on the host, so run the worker on a machine dedicated to this. No system is completely secure; get an
independent review before giving accounts to people you do not trust.

Five wrong passwords lock an account for 15 minutes. This also means someone who knows an address can
lock it temporarily; Google sign-in is not affected.

## Not included

MySQL (SQLite only), e-mail notifications, app bundles for Google Play, uploading your own release keystore,
scheduled backups.

## Phone app source

`android-app/` holds the phone app. First download `ecj-3.26.jar` from the
[v6.0 release](https://github.com/jjixi999/Java2APK/releases/tag/v6.0) into `android-app/libs/`. Build it on Ubuntu with
`KEYSTORE=your.p12 KEYSTORE_PASSWORD=... bash android-app/build.sh` (packages are listed at the top of the
script; also run `npm ci` first). Tests: `ICON=$PWD/android-app/res/drawable/icon.png bash android-app/test/run.sh`.

## Desktop app

The cross-platform Java desktop edition and its setup instructions are in
[docs/DESKTOP.md](docs/DESKTOP.md). It targets Windows 10/11 and current Linux distributions
and packages a Windows `.exe` with a bundled Java runtime and Android API 23. Download
`Java2APK-v6.1-windows-x64.zip` or `Java2APK-v6.1-linux-x64.tar.gz` from the release.
Release signing setup is documented in [docs/RELEASE.md](docs/RELEASE.md).

## Licence

[MIT](LICENSE). Bundled third-party parts keep their own licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
