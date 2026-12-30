// Accounts, roles, approvals, queue lifecycle, app options, detection, migrations and the folder packer.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const yazl = require('yazl');
const { load } = require('../backend/config');
const { open } = require('../backend/database/db');
const { createApp } = require('../backend/app');
const { processNext } = require('../worker/build-worker');
const { analyse } = require('../backend/services/detect');
const { diagnose } = require('../backend/services/diagnose');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'j2a-p-'));
const cfg = load({ STORAGE_DIR: dir, BUILD_ISOLATION: 'process', KEYSTORE_PASSWORD: 'test-password-123456', NODE_ENV: 'test' });
const db = open(cfg.dbFile);
let base; let server;

test.before(async () => {
  server = createApp({ cfg, db, verifyGoogleToken: async () => { throw new Error('unused'); } }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  cfg.origin = base;
});
test.after(() => { server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

async function call(s, method, url, body, headers = {}) {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(base + url, {
    method,
    headers: { ...(s ? { cookie: s.cookie, 'x-csrf-token': s.csrf } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers },
    body: raw ? body : body && JSON.stringify(body),
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
async function login(email, pw) {
  const res = await call(null, 'POST', '/api/auth/login', { email, password: pw });
  if (res.status !== 200) return { status: res.status, body: res.body };
  const cookie = res.headers.getSetCookie().find((x) => x.startsWith('j2a=') && !x.startsWith('j2a=;')).split(';')[0];
  const me = await (await fetch(`${base}/api/auth/me`, { headers: { cookie } })).json();
  return { status: 200, cookie, csrf: me.csrf, me, body: res.body };
}
const makeZip = (files) => new Promise((resolve) => {
  const z = new yazl.ZipFile();
  for (const [name, content] of Object.entries(files)) z.addBuffer(Buffer.from(content), name);
  const chunks = [];
  z.outputStream.on('data', (d) => chunks.push(d)).on('end', () => resolve(Buffer.concat(chunks)));
  z.end();
});
const upload = (s, buf, meta = {}, name = 'app.zip') => call(s, 'POST', '/api/uploads', buf, { 'content-type': 'application/zip', 'x-file-name': name, 'x-project-meta': encodeURIComponent(JSON.stringify(meta)) });
function png(size) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.alloc(size * (size * 3 + 1)))), chunk('IEND', Buffer.alloc(0))]);
}

let owner; let alice; let carol;
const HELLO = { 'Main.java': 'public class Main { public static void main(String[] a) { System.out.println("hi"); } }' };
const approved = async (s, files, meta) => {
  const up = await upload(s, await makeZip(files), meta);
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal((await call(owner, 'POST', `/api/admin/approvals/${up.body.id}/approve`)).status, 200);
  return up.body.id;
};
const build = async (s, pid, variant = 'release') => (await call(s, 'POST', `/api/projects/${pid}/build`, { variant })).body.id;

test('owner is provisioned from the server console; temporary passwords must be changed', async () => {
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/set-owner-password.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, STORAGE_DIR: dir }, input: 'owner-password-123\n' });
  owner = await login('owner@example.com', 'owner-password-123');
  assert.equal(owner.me.role, 'OWNER');
  const made = await call(owner, 'POST', '/api/users', { email: 'Alice@Example.com', name: 'Alice' });
  assert.equal(made.status, 201);
  const first = await login('alice@example.com', made.body.temporaryPassword);
  assert.equal(first.body.mustChangePassword, true);
  assert.equal((await call(first, 'GET', '/api/projects')).status, 403);
  assert.equal((await call(first, 'POST', '/api/auth/password', { current: made.body.temporaryPassword, next: 'short' })).status, 400);
  assert.equal((await call(first, 'POST', '/api/auth/password', { current: 'wrong-password-1', next: 'alice-password-123' })).status, 403);
  assert.equal((await call(first, 'POST', '/api/auth/password', { current: made.body.temporaryPassword, next: 'alice-password-123' })).status, 200);
  assert.equal((await call(first, 'GET', '/api/auth/me')).status, 401, 'old session is revoked');
  alice = await login('alice@example.com', 'alice-password-123');
  assert.equal((await call(alice, 'GET', '/api/projects')).status, 200);
  assert.ok(!db.get("SELECT password_hash h FROM users WHERE email = 'alice@example.com'").h.includes('alice'));
});

test('no registration route; wrong passwords lock the account', async () => {
  for (const url of ['/api/auth/register', '/api/auth/signup', '/api/register']) assert.equal((await call(null, 'POST', url, { email: 'x@y.zz' })).status, 404, url);
  const made = await call(owner, 'POST', '/api/users', { email: 'lock@example.com' });
  for (let i = 0; i < 5; i++) assert.equal((await login('lock@example.com', 'wrong-password-x')).status, 401);
  assert.equal((await login('lock@example.com', made.body.temporaryPassword)).status, 401, 'locked even with the right password');
});

test('delegated admins only work when the owner switches them on, and cannot touch the owner', async () => {
  assert.equal((await call(owner, 'POST', '/api/users', { email: 'carol@example.com', role: 'ADMIN' })).status, 403);
  assert.equal((await call(owner, 'PATCH', '/api/admin/settings', { allowDelegatedAdmin: true })).status, 200);
  const made = await call(owner, 'POST', '/api/users', { email: 'carol@example.com', role: 'ADMIN' });
  let first = await login('carol@example.com', made.body.temporaryPassword);
  await call(first, 'POST', '/api/auth/password', { current: made.body.temporaryPassword, next: 'carol-password-123' });
  carol = await login('carol@example.com', 'carol-password-123');
  assert.equal(carol.me.role, 'ADMIN');
  assert.equal((await call(carol, 'GET', '/api/admin/approvals')).status, 200);
  assert.equal((await call(carol, 'PATCH', '/api/admin/settings', { maxUploadMb: 5 })).status, 403);
  assert.equal((await call(carol, 'POST', '/api/users', { email: 'd@example.com', role: 'ADMIN' })).status, 403);
  assert.equal((await call(carol, 'PATCH', `/api/users/${owner.me.id}/status`, { status: 'SUSPENDED' })).status, 403);
  assert.equal((await call(carol, 'POST', `/api/users/${owner.me.id}/password`)).status, 403);
  assert.equal((await call(carol, 'PATCH', `/api/users/${alice.me.id}`, { role: 'ADMIN' })).status, 403);
  await call(owner, 'PATCH', '/api/admin/settings', { allowDelegatedAdmin: false });
  assert.equal((await call(carol, 'GET', '/api/admin/approvals')).status, 403);
});

test('project details are validated', async () => {
  const zip = await makeZip(HELLO);
  for (const meta of [{ packageName: 'Bad Name' }, { packageName: 'com.class.app' }, { versionCode: 0 }, { app: { statusBarColor: 'red' } }, { status: 'APPROVED' }, { app: { extra: 1 } }]) {
    assert.equal((await upload(alice, zip, meta)).status, 400, JSON.stringify(meta));
  }
  assert.equal(db.get('SELECT COUNT(*) n FROM projects').n, 0);
});

test('web app: options, icon, review, debug and release APKs', async () => {
  const up = await upload(alice, await makeZip({ 'index.html': '<h1>Hi</h1>' }), {
    name: 'My Site', packageName: 'com.example.site', versionName: '2.1', versionCode: 7, description: 'demo',
    app: { orientation: 'portrait', internet: true, splashMs: 1000, externalLinks: 'inapp', zoom: true },
  });
  assert.equal(up.body.status, 'PENDING_APPROVAL');
  assert.equal(up.body.kind, 'WEB');
  const id = up.body.id;
  const icon = (buf, s = alice) => call(s, 'PUT', `/api/projects/${id}/icon`, buf, { 'content-type': 'image/png' });
  assert.equal((await icon(Buffer.from('<svg/>'.repeat(10)))).status, 400);
  assert.equal((await icon(png(96))).status, 200);
  assert.equal((await call(owner, 'GET', `/api/admin/projects/${id}/file?name=index.html`)).body.text, '<h1>Hi</h1>');
  assert.equal((await call(owner, 'GET', `/api/admin/projects/${id}/file?name=../../etc/passwd`)).status, 404);
  assert.equal((await call(alice, 'GET', `/api/admin/projects/${id}/file?name=index.html`)).status, 403);
  assert.equal((await call(owner, 'POST', `/api/admin/approvals/${id}/reject`, {})).status, 400, 'a reason is required');
  await call(owner, 'POST', `/api/admin/approvals/${id}/approve`);
  assert.equal((await icon(png(96))).status, 409, 'locked after review');

  for (const variant of ['release', 'debug']) {
    const bid = await build(alice, id, variant);
    await processNext(cfg, db);
    const b = (await call(alice, 'GET', `/api/builds/${bid}`)).body;
    assert.equal(b.status, 'COMPLETED', (await call(alice, 'GET', `/api/builds/${bid}/logs`)).body.log);
    assert.equal(b.progress, 100);
    assert.deepEqual([b.artifact.package, b.artifact.versionName, b.artifact.versionCode], ['com.example.site', '2.1', 7]);
    const apk = path.join(dir, `${variant}.apk`);
    fs.writeFileSync(apk, (await call(alice, 'GET', `/api/builds/${bid}/download`)).body);
    execFileSync('apksigner', ['verify', apk]);
    const badging = execFileSync('aapt', ['dump', 'badging', apk]).toString();
    assert.match(badging, /uses-permission: name='android.permission.INTERNET'/);
    assert.match(badging, /application-icon/);
    assert.equal(/application-debuggable/.test(badging), variant === 'debug');
    if (process.env.KEEP_APK && variant === 'release') fs.copyFileSync(apk, process.env.KEEP_APK);
  }
  const list = (await call(alice, 'GET', '/api/downloads')).body;
  assert.equal(list.artifacts.length, 2);
  assert.equal(list.history.length, 2);
});

test('a changed APK is never served; settings changed after approval stop the build', async () => {
  const b = (await call(alice, 'GET', '/api/builds')).body[0];
  const stored = db.get('SELECT stored_name s FROM apk_artifacts WHERE build_id = ?', b.id).s;
  fs.appendFileSync(path.join(dir, 'apks', stored), 'x');
  assert.equal((await call(alice, 'GET', `/api/builds/${b.id}/download`)).status, 410);
  const id = await approved(alice, HELLO);
  db.run("UPDATE projects SET package_name = 'com.evil.swap' WHERE id = ?", id);
  const bid = await build(alice, id);
  await processNext(cfg, db);
  const after = (await call(alice, 'GET', `/api/builds/${bid}`)).body;
  assert.equal(after.status, 'FAILED');
  assert.match(after.error, /changed after approval/);
  assert.equal(after.artifact, null);
});

test('cancel and retry', async () => {
  const id = await approved(alice, HELLO);
  const first = await build(alice, id);
  assert.equal((await call(alice, 'POST', `/api/builds/${first}/retry`)).status, 409);
  assert.equal((await call(alice, 'POST', `/api/builds/${first}/cancel`)).status, 200);
  assert.equal((await call(alice, 'POST', `/api/builds/${first}/cancel`)).status, 409);
  assert.equal(await processNext(cfg, db), false);
  // cancel while it is running
  const second = (await call(alice, 'POST', `/api/builds/${first}/retry`)).body.id;
  const running = processNext(cfg, db);
  assert.equal((await call(alice, 'POST', `/api/builds/${second}/cancel`)).body.pending, true);
  await running;
  const b = (await call(alice, 'GET', `/api/builds/${second}`)).body;
  assert.equal(b.status, 'CANCELLED');
  assert.equal(b.retry_of, first);
  assert.equal(b.artifact, null);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'work')), []);
});

test('a failed build records a diagnosis; Gradle is refused outside a container', async () => {
  const bad = await approved(alice, { 'Main.java': 'public class Main { public static void main(String[] a) { oops } }' });
  const bid = await build(alice, bad);
  await processNext(cfg, db);
  assert.match((await call(alice, 'GET', `/api/builds/${bid}`)).body.diagnosis, /Java compile error/);
  await call(owner, 'PATCH', '/api/admin/settings', { allowGradle: true });
  const gradle = await approved(alice, { 'settings.gradle': "include ':app'", 'app/build.gradle': "plugins { id 'com.android.application' }\nandroid { compileSdk 34 }" , 'build.gradle': "plugins { id 'com.android.application' version '8.5.2' apply false }" });
  const gid = await build(alice, gradle);
  await processNext(cfg, db);
  const g = (await call(alice, 'GET', `/api/builds/${gid}`)).body;
  assert.equal(g.status, 'FAILED');
  assert.match(g.error, /container sandbox/);
});

test('detection: modules, versions, Kotlin, missing wrapper, incompatible Gradle, not supported', () => {
  const run = (files) => analyse(Object.keys(files), new Map(Object.entries(files)));
  const multi = run({
    'p/settings.gradle.kts': 'include(":app", ":lib")',
    'p/build.gradle.kts': 'plugins { id("com.android.application") version "8.5.2" apply false\n id("org.jetbrains.kotlin.android") version "1.9.24" apply false }',
    'p/app/build.gradle.kts': 'plugins { id("com.android.application") }\nandroid { compileSdk = 34\n defaultConfig { minSdk = 24; targetSdk = 34 } }',
    'p/lib/build.gradle.kts': 'plugins { id("com.android.library") }',
    'p/gradle/wrapper/gradle-wrapper.properties': 'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.9-bin.zip',
    'p/app/src/main/java/A.kt': 'class A',
  });
  assert.deepEqual(multi.modules, [{ path: 'app', type: 'application' }, { path: 'lib', type: 'library' }]);
  assert.deepEqual([multi.agp, multi.kotlin, multi.compileSdk, multi.minSdk, multi.toolchain.jdk, multi.toolchain.gradle, multi.problems.length], ['8.5.2', '1.9.24', 34, 24, 17, '8.9', 0]);
  const old = run({ 'build.gradle': "buildscript { dependencies { classpath 'com.android.tools.build:gradle:7.4.2' } }", 'app/build.gradle': "apply plugin: 'com.android.application'" });
  assert.equal(old.hasWrapper, false);
  assert.deepEqual([old.toolchain.gradle, old.toolchain.jdk], ['7.5', 11]);
  const clash = run({ 'build.gradle': "classpath 'com.android.tools.build:gradle:8.5.0'", 'app/build.gradle': "apply plugin: 'com.android.application'", 'gradle/wrapper/gradle-wrapper.properties': 'distributionUrl=https\\://services.gradle.org/distributions/gradle-7.0-all.zip' });
  assert.equal(clash.toolchain.gradle, '8.7');
  assert.ok(clash.warnings.some((w) => /needs at least 8.7/.test(w)));
  assert.equal(run({ 'pubspec.yaml': 'name: x' }).type, 'flutter');
  assert.match(run({ 'A.kt': 'class A' }).problems[0], /Kotlin needs a Gradle project/);
  assert.match(run({ 'Main.java': 'import javax.swing.JFrame; class Main {}' }).problems[0], /Swing/);
  assert.throws(() => run({ 'readme.txt': '' }), /No Gradle build file/);
  assert.match(diagnose('* What went wrong:\nCould not resolve all files'), /Dependencies/);
});

test('an existing version-1 database is backed up and migrated without losing data', () => {
  const old = path.join(dir, 'old.db');
  const v1 = new DatabaseSync(old);
  v1.exec(fs.readFileSync(path.join(__dirname, '../backend/database/migrations/001_initial.sql'), 'utf8'));
  v1.exec(`INSERT INTO users (email, status) VALUES ('owner@example.com','ACTIVE'), ('u@example.com','PENDING');
    INSERT INTO projects (owner_id, name, status) VALUES (2,'a','SUCCESS'), (2,'b','PENDING');
    INSERT INTO uploaded_files (project_id, original_name, stored_name, size, sha256, project_type, entries) VALUES (1,'a.zip','s1.zip',1,'h','java','[]'), (2,'b.zip','s2.zip',1,'h','java','[]');
    INSERT INTO approvals (project_id, admin_id, decision, sha256) VALUES (1,1,'APPROVED','h');
    INSERT INTO builds (project_id, status, apk_name, apk_sha256) VALUES (1,'SUCCESS','x.apk','abc');
    INSERT INTO build_logs (build_id, text) VALUES (1,'ok');
    INSERT INTO settings VALUES ('maxUploadMb','42');`);
  v1.close();
  const m = open(old);
  assert.deepEqual(m.all('SELECT role, status FROM users ORDER BY id').map((u) => [u.role, u.status]), [['OWNER', 'ACTIVE'], ['USER', 'PENDING']]);
  assert.deepEqual(m.all('SELECT status FROM projects ORDER BY id').map((p) => p.status), ['APPROVED', 'PENDING_APPROVAL']);
  assert.equal(m.get('SELECT status FROM builds').status, 'COMPLETED');
  assert.equal(m.get('SELECT stored_name s FROM apk_artifacts').s, 'x.apk');
  assert.equal(m.get('SELECT COUNT(*) n FROM build_logs').n, 1);
  assert.equal(m.get('SELECT COUNT(*) n FROM approvals').n, 1);
  assert.equal(m.settings().maxUploadMb, 42);
  assert.deepEqual(m.all('PRAGMA foreign_key_check'), []);
  m.close();
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('old.db.backup-v0')));
  open(old).close(); // running again changes nothing
});

test('the browser folder packer produces a ZIP the server accepts', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../frontend/js/zipfolder.js'), 'utf8');
  const { zipFolder } = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
  const file = (text) => new Blob([text]);
  const blob = await zipFolder([{ path: 'site/index.html', file: file('<p>é</p>') }, { path: 'site/js/a.js', file: file('1') }, { path: 'site/node_modules/x', file: file('skip') }], 1e6);
  const up = await upload(alice, Buffer.from(await blob.arrayBuffer()), {}, 'site.zip');
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal((await call(owner, 'GET', `/api/admin/projects/${up.body.id}/files`)).body.entries.length, 2);
});

test('redis queue delivers a build to a worker', { skip: !fs.existsSync('/usr/bin/redis-server') && !process.env.REDIS_TEST_URL }, async () => {
  const { spawn } = require('node:child_process');
  const { createQueue, connection, NAME } = require('../backend/services/queue');
  const { Worker } = require('bullmq');
  const redis = spawn('redis-server', ['--port', '6391', '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 700));
    const rcfg = { ...cfg, redisUrl: 'redis://127.0.0.1:6391' };
    const id = await approved(alice, HELLO);
    const bid = await build(alice, id);
    const queue = createQueue(rcfg);
    const done = new Promise((resolve) => {
      const w = new Worker(NAME, async (j) => processNext(cfg, db, j.data.buildId), { connection: { ...connection(rcfg.redisUrl), maxRetriesPerRequest: null } });
      w.on('completed', async () => { await w.close(); resolve(); });
    });
    await new Promise((r) => setTimeout(r, 300));
    await queue.add(bid);
    await done;
    await queue.close();
    assert.equal(db.get('SELECT status FROM builds WHERE id = ?', bid).status, 'COMPLETED');
  } finally {
    redis.kill();
  }
});
