// Browser walk-through against a real server and worker:  npm run test:ui  (needs Playwright + Chromium)
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'j2a-ui-'));
const shots = process.env.SHOTS || dir;
const env = { ...process.env, STORAGE_DIR: dir, BUILD_ISOLATION: 'process', KEYSTORE_PASSWORD: 'test-password-123456', PORT: '3111', APP_ORIGIN: 'http://localhost:3111', GOOGLE_CLIENT_ID: '' };
const node = (script) => spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script], { cwd: root, env, stdio: 'ignore' });
const BASE = env.APP_ORIGIN;

(async () => {
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/set-owner-password.js'], { cwd: root, env, input: 'owner-password-123\n' });
  const procs = [node('backend/server.js'), node('worker/build-worker.js')];
  const browser = await chromium.launch();
  const errors = [];
  try {
    await new Promise((r) => setTimeout(r, 1500));
    const open = async (viewport) => {
      const page = await (await browser.newContext({ viewport })).newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      // a signed-out visit to /api/auth/me is expected to answer 401
      page.on('console', (m) => { if (m.type() === 'error' && !/status of 401/.test(m.text())) errors.push(m.text()); });
      page.on('dialog', (d) => d.accept());
      return page;
    };
    const signIn = async (page, email, password) => {
      await page.goto(`${BASE}/login.html`);
      await page.fill('#email', email);
      await page.fill('#password', password);
      await page.click('#form button');
    };
    const shot = (page, name) => page.screenshot({ path: path.join(shots, `${name}.png`) });

    const admin = await open({ width: 1280, height: 800 });
    for (const p of ['/', '/features.html', '/how-it-works.html', '/docs.html', '/faq.html']) {
      assert.equal((await admin.goto(BASE + p)).status(), 200, p);
    }
    await signIn(admin, 'owner@example.com', 'owner-password-123');
    await admin.waitForURL('**/admin.html');
    await admin.click('a[href="#create"]');
    await admin.fill('input[type=email]', 'alice@example.com');
    await admin.click('text=Create user >> nth=-1');
    const temp = await admin.locator('dialog pre').innerText();

    const user = await open({ width: 390, height: 844 });
    await signIn(user, 'alice@example.com', temp);
    await user.waitForURL('**/app.html#account');
    const pw = user.locator('input[type=password]');
    await pw.nth(0).fill(temp);
    await pw.nth(1).fill('alice-password-123');
    await pw.nth(2).fill('alice-password-123');
    await user.click('text=Update password');
    await user.waitForURL('**#overview');
    await user.waitForSelector('text=Recent builds');

    await user.goto(`${BASE}/app.html#new`);
    const site = path.join(dir, 'My Site');
    fs.mkdirSync(path.join(site, 'css'), { recursive: true });
    fs.writeFileSync(path.join(site, 'index.html'), '<link rel="stylesheet" href="css/a.css"><h1>Hello</h1>');
    fs.writeFileSync(path.join(site, 'css/a.css'), 'h1{color:teal}');
    await user.locator('input[webkitdirectory]').setInputFiles(site);
    await user.waitForSelector('text=Folder My Site (2 files)');
    await user.locator('label.check', { hasText: 'I have the right' }).locator('input').check();
    await user.click('text=Submit for approval');
    await user.waitForSelector('text=Submitted as project #1');
    await shot(user, 'mobile-new');

    await admin.goto(`${BASE}/admin.html#approvals`);
    await admin.click('button:has-text("Review")');
    await admin.click('.files button:has-text("index.html")');
    await admin.waitForSelector('dialog pre:has-text("Hello")');
    await shot(admin, 'admin-review');
    await admin.click('dialog button:has-text("Approve")');
    await admin.waitForSelector('text=Nothing is waiting for review');

    await user.goto(`${BASE}/app.html#projects`);
    await user.click('button:has-text("Open")');
    await user.click('button:has-text("Build APK")');
    await user.waitForSelector('dialog .pill.COMPLETED', { timeout: 90000 });
    const [download] = await Promise.all([user.waitForEvent('download'), user.click('dialog .note ~ a, dialog a:has-text("APK") >> nth=0')]);
    const apk = path.join(dir, 'ui.apk');
    await download.saveAs(apk);
    execFileSync('apksigner', ['verify', apk]);

    // every page of both areas opens, and nothing scrolls sideways on a phone
    for (const [page, file, names] of [[user, 'app.html', ['overview', 'new', 'projects', 'history', 'downloads', 'account']],
      [admin, 'admin.html', ['overview', 'users', 'create', 'approvals', 'projects', 'queue', 'active', 'history', 'logs', 'settings', 'audit']]]) {
      for (const n of names) {
        await page.goto(`${BASE}/${file}#${n}`);
        await page.waitForFunction(() => document.querySelector('main .stack-v')?.childElementCount > 0);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(over <= 0, `${file}#${n} overflows by ${over}px`);
        if (n === 'overview') await shot(page, file === 'app.html' ? 'mobile-overview' : 'admin-overview');
      }
    }
    await admin.setViewportSize({ width: 390, height: 844 });
    for (const n of ['overview', 'users', 'audit']) {
      await admin.goto(`${BASE}/admin.html#${n}`);
      await admin.waitForFunction(() => document.querySelector('main .stack-v')?.childElementCount > 0);
      assert.ok(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `mobile admin ${n}`);
    }
    await admin.click('.burger');
    await admin.click('text=Sign out');
    await admin.waitForURL('**/login.html');
    assert.equal((await user.goto(`${BASE}/admin.html`)).status(), 403);
    assert.deepEqual(errors.filter((e) => !/status of 403/.test(e)), []);
    console.log('UI walk-through passed');
  } finally {
    await browser.close();
    for (const p of procs) p.kill();
    if (!process.env.SHOTS) fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
