'use strict';
// End-to-end over real HTTP, real SQLite and a real Android compile.
// The only stand-in is Google's token verifier (no real Google accounts in automated tests).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const yazl = require('yazl');
const { load } = require('../backend/config');
const { open } = require('../backend/database/db');
const { createApp } = require('../backend/app');
const { processNext } = require('../worker/build-worker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'j2a-'));
const cfg = load({ STORAGE_DIR: dir, BUILD_ISOLATION: 'process', KEYSTORE_PASSWORD: 'test-password-123456', NODE_ENV: 'test' });
const db = open(cfg.dbFile);
let base; let server;

const fakeGoogle = async (credential) => {
  const data = JSON.parse(Buffer.from(credential, 'base64url'));
  if (data.forged) throw new Error('bad signature');
  return data;
};

test.before(async () => {
  server = createApp({ cfg, db, verifyGoogleToken: fakeGoogle }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  cfg.origin = base;
});
test.after(() => { server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

async function login(email, extra = {}) {
  const c = await fetch(`${base}/api/auth/config`);
  const nonceCookie = c.headers.getSetCookie()[0].split(';')[0];
  const { nonce } = await c.json();
  const credential = Buffer.from(JSON.stringify({ sub: `sub-${email}`, email, email_verified: true, name: email, nonce, ...extra })).toString('base64url');
  const res = await fetch(`${base}/api/auth/google`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: nonceCookie }, body: JSON.stringify({ credential }) });
  const cookie = res.headers.getSetCookie().find((x) => x.startsWith('j2a=') && !x.startsWith('j2a=;'))?.split(';')[0];
  const session = { status: res.status, cookie, csrf: '', body: await res.json() };
  if (cookie) session.csrf = (await (await fetch(`${base}/api/auth/me`, { headers: { cookie } })).json()).csrf;
  return session;
}

async function call(s, method, url, body, headers = {}) {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(base + url, {
    method,
    headers: { ...(s ? { cookie: s.cookie, 'x-csrf-token': s.csrf } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers },
    body: raw ? body : body && JSON.stringify(body),
    redirect: 'manual',
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}

function makeZip(files, options = {}) {
  return new Promise((resolve) => {
    const z = new yazl.ZipFile();
    for (const [name, content] of Object.entries(files)) z.addBuffer(Buffer.from(content), name, options[name]);
    const chunks = [];
    z.outputStream.on('data', (d) => chunks.push(d)).on('end', () => resolve(Buffer.concat(chunks)));
    z.end();
  });
}
const upload = (s, buf, name = 'app.zip') => call(s, 'POST', '/api/uploads', buf, { 'content-type': 'application/zip', 'x-file-name': name });

let admin; let alice; let bob; let pid; let buildId;
const HELLO = { 'Main.java': 'public class Main { public static void main(String[] a) { System.out.println("hello"); } }' };

test('sign-in: verification, roles, bootstrap', async () => {
  assert.equal((await login('x@gmail.com', { email_verified: false })).status, 401);
  assert.equal((await login('owner@example.com', { forged: true })).status, 401);
  assert.equal((await login('owner@example.com', { nonce: 'stolen' })).status, 401);
  admin = await login('owner@example.com');
  assert.equal(admin.body.admin, true);
  // no self-registration: an unknown Google account is refused and no row is created
  assert.equal((await login('alice@example.com')).status, 403);
  for (const lookalike of ['OWNER@example.com', 'own.er@example.com', 'owner+x@example.com']) {
    assert.equal((await login(lookalike)).status, 403, lookalike);
  }
  assert.equal(db.get('SELECT COUNT(*) AS n FROM users').n, 1);
  assert.equal((await call(admin, 'POST', '/api/users', { email: 'alice@example.com', withPassword: false })).status, 201);
  alice = await login('alice@example.com');
  assert.deepEqual(alice.body, { admin: false, status: 'ACTIVE', mustChangePassword: false });
});

test('non-admins and anonymous callers cannot reach admin functions', async () => {
  const routes = [['GET', '/api/users'], ['POST', '/api/users'], ['PATCH', '/api/users/1/status'], ['DELETE', '/api/users/1'],
    ['GET', '/api/admin/approvals'], ['POST', '/api/admin/approvals/1/approve'], ['POST', '/api/admin/approvals/1/reject'],
    ['DELETE', '/api/admin/projects/1'], ['GET', '/api/admin/projects/1/archive'], ['GET', '/api/admin/dashboard'],
    ['GET', '/api/admin/security'], ['GET', '/api/admin/logs'], ['GET', '/api/admin/settings'], ['PATCH', '/api/admin/settings']];
  for (const [m, u] of routes) {
    assert.equal((await call(alice, m, u)).status, 403, `${m} ${u}`);
    assert.equal((await call(null, m, u)).status, 401, `${m} ${u}`);
  }
  for (const p of ['/admin.html', '/admin%2Ehtml', '/Admin.html', '//admin.html']) {
    assert.notEqual((await call(alice, 'GET', p)).status, 200, p);
  }
  assert.equal((await call(admin, 'GET', '/admin.html')).status, 200);
});

test('second user', async () => {
  await call(admin, 'POST', '/api/users', { email: 'bob@example.com', withPassword: false });
  bob = await login('bob@example.com');
  assert.equal(bob.body.status, 'ACTIVE');
});

test('CSRF, origin and mass-assignment protections', async () => {
  assert.equal((await call({ ...admin, csrf: 'wrong' }, 'POST', '/api/users', { email: 'z@example.com' })).status, 403);
  assert.equal((await call(admin, 'POST', '/api/users', { email: 'z@example.com' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(admin, 'POST', '/api/users', { email: 'z@example.com', role: 'OWNER' })).status, 400);
});

test('hostile uploads are rejected', async () => {
  const cases = {
    'not a zip': Buffer.from('hello world, definitely not a zip'),
    symlink: await makeZip({ 'Main.java': 'x', link: '/etc/passwd' }, { link: { mode: 0o120777 } }),
    bomb: await makeZip({ 'Main.java': 'x', 'big.bin': Buffer.alloc(20 * 1024 * 1024) }),
    'no project': await makeZip({ 'readme.txt': 'nothing here' }),
  };
  // yazl refuses to write "..", so patch the names in a finished archive
  const t = await makeZip({ 'Main.java': 'x', 'aa/evil.txt': 'x' });
  cases.traversal = Buffer.from(t.toString('latin1').replaceAll('aa/evil.txt', '../evil.txt'), 'latin1');
  for (const [label, buf] of Object.entries(cases)) assert.equal((await upload(alice, buf)).status, 400, label);
  assert.equal((await upload(alice, await makeZip(HELLO), 'app.exe')).status, 400);
  assert.equal(fs.readdirSync(path.join(dir, 'uploads')).length, 0);
});

test('no build before approval; users are isolated', async () => {
  const up = await upload(alice, await makeZip(HELLO), 'hello.zip');
  assert.equal(up.status, 201);
  pid = up.body.id;
  assert.equal((await call(alice, 'POST', `/api/projects/${pid}/build`)).status, 409);
  assert.equal((await call(bob, 'GET', `/api/projects/${pid}`)).status, 404);
  assert.equal((await call(bob, 'POST', `/api/projects/${pid}/build`)).status, 404);
  assert.deepEqual((await call(bob, 'GET', '/api/projects')).body, []);
});

test('approve, compile a real APK, download it privately', async () => {
  assert.equal((await call(admin, 'POST', `/api/admin/approvals/${pid}/approve`)).status, 200);
  assert.equal((await call(admin, 'POST', `/api/admin/approvals/${pid}/reject`)).status, 409);
  const started = await call(alice, 'POST', `/api/projects/${pid}/build`);
  assert.equal(started.status, 202);
  buildId = started.body.id;
  assert.equal((await call(alice, 'POST', `/api/projects/${pid}/build`)).status, 409);
  await processNext(cfg, db);
  const b = (await call(alice, 'GET', `/api/builds/${buildId}`)).body;
  assert.equal(b.status, 'COMPLETED', (await call(alice, 'GET', `/api/builds/${buildId}/logs`)).body.log);
  const dl = await call(alice, 'GET', `/api/builds/${buildId}/download`);
  assert.equal(dl.status, 200);
  const apk = path.join(dir, 'check.apk');
  fs.writeFileSync(apk, dl.body);
  execFileSync('apksigner', ['verify', apk]);
  assert.match(execFileSync('aapt', ['dump', 'badging', apk]).toString(), /targetSdkVersion:'34'/);
  if (process.env.KEEP_APK) fs.copyFileSync(apk, process.env.KEEP_APK);
  for (const url of [`/api/builds/${buildId}`, `/api/builds/${buildId}/logs`, `/api/builds/${buildId}/download`]) {
    assert.equal((await call(bob, 'GET', url)).status, 404, url);
  }
  assert.deepEqual(fs.readdirSync(path.join(dir, 'work')), []);
});

for (const [label, files, status] of [
  ['hybrid web project with a Java bridge', { 'site/index.html': '<h1>Hi</h1>', 'site/app.js': '1', 'site/java/Bridge.java': 'package demo; public class Bridge { @android.webkit.JavascriptInterface public String hi() { return "hi"; } }', 'site/java2apk.json': '{"bridgeClass":"demo.Bridge","appName":"Web Demo"}' }, 'COMPLETED'],
  ['Android Activity with its own package and resources', { 'src/com/demo/app/A.java': 'package com.demo.app; public class A extends android.app.Activity { protected void onCreate(android.os.Bundle b) { super.onCreate(b); android.widget.TextView t = new android.widget.TextView(this); t.setText(R.string.hi); setContentView(t); } }', 'res/values/s.xml': '<resources><string name="hi">Hi</string></resources>', 'java2apk.json': '{"packageName":"com.demo.app"}' }, 'COMPLETED'],
  ['compile error', { 'Main.java': 'public class Main { public static void main(String[] a) { oops } }' }, 'FAILED'],
  ['Swing program', { 'Main.java': 'import javax.swing.JFrame; public class Main { public static void main(String[] a) { new JFrame(); } }' }, 'FAILED'],
]) {
  test(`build: ${label} -> ${status}`, async () => {
    const id = (await upload(alice, await makeZip(files))).body.id;
    await call(admin, 'POST', `/api/admin/approvals/${id}/approve`);
    const bid = (await call(alice, 'POST', `/api/projects/${id}/build`)).body.id;
    await processNext(cfg, db);
    const log = (await call(alice, 'GET', `/api/builds/${bid}/logs`)).body.log;
    assert.equal((await call(alice, 'GET', `/api/builds/${bid}`)).body.status, status, log);
  });
}

test('a single .java file with keyboard input becomes an APK', async () => {
  const code = 'import java.util.Scanner; public class Greet { public static void main(String[] a) { Scanner in = new Scanner(System.in); System.out.print("Name? "); System.out.println("Hi " + in.nextLine()); } }';
  const send = (name, body) => call(alice, 'POST', '/api/uploads', Buffer.from(body), { 'content-type': 'text/x-java', 'x-file-name': name });
  assert.equal((await send('bad name.java', code)).status, 400);
  const up = await send('Greet.java', code);
  assert.equal(up.status, 201);
  assert.equal((await call(alice, 'POST', `/api/projects/${up.body.id}/build`)).status, 409);
  await call(admin, 'POST', `/api/admin/approvals/${up.body.id}/approve`);
  const bid = (await call(alice, 'POST', `/api/projects/${up.body.id}/build`)).body.id;
  await processNext(cfg, db);
  const log = (await call(alice, 'GET', `/api/builds/${bid}/logs`)).body.log;
  assert.equal((await call(alice, 'GET', `/api/builds/${bid}`)).body.status, 'COMPLETED', log);
});

test('rejection, settings, suspension, expiry, logout', async () => {
  const id = (await upload(bob, await makeZip(HELLO))).body.id;
  await call(admin, 'POST', `/api/admin/approvals/${id}/reject`, { reason: 'Not allowed' });
  assert.equal((await call(bob, 'GET', `/api/projects/${id}`)).body.reject_reason, 'Not allowed');
  assert.equal((await call(bob, 'POST', `/api/projects/${id}/build`)).status, 409);
  assert.equal((await call(admin, 'PATCH', '/api/admin/settings', { maxUploadMb: 1 })).status, 200);
  assert.equal((await upload(bob, Buffer.alloc(2 * 1024 * 1024))).status, 413);
  const bobId = (await call(bob, 'GET', '/api/auth/me')).body.id;
  await call(admin, 'PATCH', `/api/users/${bobId}/status`, { status: 'SUSPENDED' });
  assert.equal((await call(bob, 'GET', '/api/projects')).status, 401);
  assert.equal((await login('bob@example.com')).status, 403);
  const adminId = (await call(admin, 'GET', '/api/auth/me')).body.id;
  assert.equal((await call(admin, 'DELETE', `/api/users/${adminId}`)).status, 403);
  db.run('UPDATE user_sessions SET expires_at = 0 WHERE user_id <> ?', adminId);
  assert.equal((await call(alice, 'GET', '/api/auth/me')).status, 401);
  await call(admin, 'POST', '/api/auth/logout');
  assert.equal((await call(admin, 'GET', '/api/admin/logs')).status, 401);
});

test('SQL injection strings are treated as data', async () => {
  const s = await login("x'; DROP TABLE users;--@example.com");
  assert.equal(s.status, 403);
  assert.ok(db.get('SELECT COUNT(*) AS n FROM users').n > 1);
});

test('rate limit on sign-in', async () => {
  let status;
  for (let i = 0; i < 40; i++) status = (await call(null, 'GET', '/api/auth/config')).status;
  assert.equal(status, 429);
});
