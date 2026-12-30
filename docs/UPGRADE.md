# Version 2 upgrade

## Kept

Express, SQLite, Google sign-in, hashed rotating sessions, CSRF protection, defensive ZIP handling, the
separate worker, the built-in Java/web compiler and per-user signing keys. Existing data is migrated.

## Changed

- No self-registration. Password sign-in added for accounts the owner creates (scrypt, lockout, forced change).
- Owner / delegated admin / user roles, enforced on the server.
- Versioned database migrations with an automatic backup. `uploaded_files` is now `uploads`,
  `settings` is now `system_settings`; added `apk_artifacts` and `downloads`.
- Project detection and toolchain selection, app options, debug and release builds.
- Cancel, retry, progress, diagnosis, artifact integrity check on download, optional Redis/BullMQ queue.
- New public pages and dashboard. Old page addresses (`dashboard.html`, `projects.html`, `settings.html`) are gone.

## What came from the reference repositories

| Repository | Licence | Used |
|---|---|---|
| Professional-X/AndroidForge | MIT | The Android plugin to Gradle and JDK compatibility table (adapted in `backend/services/toolchain.js`); the list of project indicator files; the idea of categorising failures. Its self-healing, which edits uploaded projects, was deliberately not adopted. It runs on GitHub Actions, which this platform does not use. |
| Asutosh11/online-apk-compiler | Apache-2.0 | Only the idea of installing the Android SDK inside a Docker image. No code. It runs user-supplied Git URLs inside the web process, which was not copied. |
| 77axel/Web2APK | GPL-3.0 | Only the idea of a web wrapper with a custom name and icon. No code, template, apktool or signing key was copied. |

Bundled at run time: Lucide icons (ISC), Inter font (OFL-1.1), BullMQ (MIT).

### AndroidForge licence notice

MIT License, Copyright (c) 2026 AndroidForge. Permission is hereby granted, free of charge, to any person
obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software
without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions: The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT
WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Verification status

Tested here: `npm test` (accounts, roles, approvals, hostile ZIPs, real APK builds and signature checks,
options, cancel/retry, detection, migration, Redis queue) and the browser walk-through.

Not tested: any Docker image or Compose, Gradle or Kotlin builds (Google, Maven and Gradle download servers
were unreachable from the development machine), real Google sign-in, installing an APK on a phone, and an
independent security review.
