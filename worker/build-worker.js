'use strict';
// Separate process from the web server. Claims queued builds, compiles in a sandbox, signs, verifies.
// Lifecycle: QUEUED -> PREPARING -> BUILDING -> SIGNING -> COMPLETED | FAILED | CANCELLED
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { load, OWNER_EMAIL } = require('../backend/config');
const { open } = require('../backend/database/db');
const { diagnose } = require('../backend/services/diagnose');
const { configSha } = require('../backend/routes/admin');
const { createQueue, connection, NAME } = require('../backend/services/queue');

const APP = path.resolve(__dirname, '..');
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const PROGRESS = { 'Extracting archive': 20, 'Generating Android wrapper': 30, 'Packaging resources': 45, 'Compiling Java': 55, 'Running Gradle': 50, 'Converting to DEX': 70, Aligning: 80, Compiled: 85 };

class Cancelled extends Error {}

function sandboxCommand(cfg, s, job, inputs, work, env) {
  if (cfg.buildIsolation === 'docker') {
    const name = `j2a-build-${job.id}`;
    const gradle = job.project_type === 'gradle';
    const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
    return {
      name, cmd: 'docker',
      args: ['run', '--rm', '--name', name, '--network', gradle ? cfg.gradleNetwork : 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--pids-limit', '1024', '--memory', `${s.buildMemoryMb}m`, '--memory-swap', `${s.buildMemoryMb}m`, '--cpus', String(s.buildCpus),
        '--user', `${process.getuid()}:${process.getgid()}`,
        // tmpfs sizes are the disk quota; everything else in the container is read-only
        '--tmpfs', `/tmp:size=${Math.ceil(s.buildDiskMb / 4)}m,mode=1777`, '--tmpfs', `/work:size=${s.buildDiskMb}m,mode=1777,exec`, ...envArgs,
        '-v', `${inputs.zip}:/input.zip:ro`, ...(inputs.icon ? ['-v', `${inputs.icon}:/icon.png:ro`] : []), '-v', `${path.join(work, 'out')}:/work/out`,
        gradle ? cfg.gradleImage : cfg.builderImage, 'node', '/app/worker/compiler/compile.js', '/input.zip', '/work'],
      opts: {},
    };
  }
  if (cfg.buildIsolation === 'process') {
    // DEVELOPMENT ONLY: resource limits but no filesystem/network isolation. Gradle is refused.
    return {
      cmd: 'prlimit',
      args: [`--as=${8 * 1024 ** 3}`, `--cpu=${s.buildTimeoutSec}`, `--fsize=${1024 ** 3}`, '--', process.execPath, path.join(APP, 'worker/compiler/compile.js'), inputs.zip, work],
      // scrubbed environment: no secrets reach the compiler
      opts: { env: { PATH: process.env.PATH, ANDROID_HOME: process.env.ANDROID_HOME || '', _JAVA_OPTIONS: `-Xmx${s.buildMemoryMb}m`, ...env }, detached: true },
    };
  }
  throw new Error(`Unknown BUILD_ISOLATION: ${cfg.buildIsolation}`);
}

function compile(cfg, s, job, inputs, work, env, onLine, cancelled) {
  const { cmd, args, opts, name } = sandboxCommand(cfg, s, job, inputs, work, env);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let bytes = 0;
    let rest = '';
    const feed = (chunk) => {
      if (bytes > 1024 * 1024) return;
      bytes += chunk.length;
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      lines.forEach(onLine);
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    let stopped = null;
    const kill = (why) => {
      stopped = why;
      try {
        if (name) execFileSync('docker', ['kill', name], { stdio: 'ignore' });
        else process.kill(-child.pid, 'SIGKILL');
      } catch { /* already gone */ }
    };
    const timer = setTimeout(() => kill(new Error('Build exceeded the time limit')), s.buildTimeoutSec * 1000);
    const watch = setInterval(() => { if (cancelled()) kill(new Cancelled()); }, 500);
    const done = () => { clearTimeout(timer); clearInterval(watch); };
    child.on('error', (e) => { done(); reject(new Error(`Could not start the sandbox: ${e.code}`)); });
    child.on('close', (code) => {
      done();
      if (rest) onLine(rest);
      if (stopped) reject(stopped);
      else if (code !== 0) reject(new Error('Compilation failed'));
      else resolve();
    });
  });
}

// One signing key per owner and variant, so users cannot produce "updates" to each other's apps.
function sign(cfg, ownerId, variant, unsigned, signed) {
  const ks = path.join(cfg.storage, 'keys', `user-${ownerId}${variant === 'debug' ? '-debug' : ''}.p12`);
  const env = { ...process.env, J2A_KS: cfg.keystorePassword };
  if (!fs.existsSync(ks)) {
    execFileSync('keytool', ['-genkeypair', '-keystore', ks, '-storetype', 'PKCS12', '-alias', 'app', '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000', '-dname', `CN=Java2APK user ${ownerId}${variant === 'debug' ? ' debug' : ''}`, '-storepass:env', 'J2A_KS'], { env, stdio: 'ignore' });
    fs.chmodSync(ks, 0o600);
  }
  execFileSync('apksigner', ['sign', '--ks', ks, '--ks-key-alias', 'app', '--ks-pass', 'env:J2A_KS', '--out', signed, unsigned], { env, stdio: 'pipe' });
  execFileSync('apksigner', ['verify', signed], { stdio: 'pipe' });
  const badging = execFileSync('aapt', ['dump', 'badging', signed], { encoding: 'utf8' });
  const pkg = /^package: name='([^']+)' versionCode='(\d*)' versionName='([^']*)'/m.exec(badging);
  if (!pkg) throw new Error('APK validation failed');
  return { package: pkg[1], versionCode: Number(pkg[2]) || null, versionName: pkg[3],
    minSdk: Number(/^sdkVersion:'(\d+)'/m.exec(badging)?.[1]) || null, targetSdk: Number(/^targetSdkVersion:'(\d+)'/m.exec(badging)?.[1]) || null };
}

async function processNext(cfg, db, wanted = null) {
  const job = db.get(`UPDATE builds SET status = 'PREPARING', stage = 'Checking the approved upload', progress = 5, started_at = ${NOW}
    WHERE id = (SELECT id FROM builds WHERE status = 'QUEUED' AND (?1 IS NULL OR id = ?1) ORDER BY id LIMIT 1) AND status = 'QUEUED' RETURNING *`, wanted);
  if (!job) return false;
  const p = db.get(`SELECT p.*, u.status AS owner_status, u.email, f.stored_name, f.project_type, f.detection FROM projects p
    JOIN uploads f ON f.project_id = p.id JOIN users u ON u.id = p.owner_id WHERE p.id = ?`, job.project_id);
  job.project_type = p.project_type;
  let logText = '';
  const log = (text) => {
    logText += `${text}\n`;
    db.run('INSERT INTO build_logs (build_id, text) VALUES (?,?)', job.id, text.slice(0, 4000));
  };
  const cancelled = () => !!db.get('SELECT cancel_requested AS c FROM builds WHERE id = ?', job.id)?.c;
  const stage = (status, label, progress) => db.run('UPDATE builds SET status = ?, stage = ?, progress = MAX(progress, ?) WHERE id = ?', status, label, progress, job.id);
  const work = fs.mkdtempSync(path.join(cfg.storage, 'work', 'build-'));
  db.notify(p.owner_id, `APK build started: ${p.name}`);
  let apk;
  try {
    if (p.email !== OWNER_EMAIL && p.owner_status !== 'ACTIVE') throw new Error('Account is not active');
    const zipFile = path.join(cfg.storage, 'uploads', p.stored_name);
    const actual = crypto.createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex');
    const approval = db.get("SELECT config_sha256 FROM approvals WHERE project_id = ? AND decision = 'APPROVED' AND sha256 = ? ORDER BY id DESC", p.id, actual);
    if (!approval || p.status !== 'APPROVED') throw new Error('The archive does not match an approved version');
    if (approval.config_sha256 && approval.config_sha256 !== configSha(p)) throw new Error('The project settings changed after approval');
    fs.mkdirSync(path.join(work, 'out'));
    const detection = JSON.parse(p.detection);
    log(`Engine: ${detection.engine || p.project_type}. Variant: ${job.variant}.`);
    for (const w of detection.warnings || []) log(`Warning: ${w}`);
    const env = {
      J2A_APP_NAME: p.name.replace(/[^\p{L}\p{N} .-]/gu, ' '),
      J2A_PACKAGE: p.package_name || '',
      J2A_DEFAULT_PACKAGE: `app.java2apk.u${p.owner_id}.p${p.id}`,
      J2A_VERSION_NAME: p.version_name,
      J2A_VERSION_CODE: String(p.version_code),
      J2A_VARIANT: job.variant,
      J2A_CONFIG: p.config,
    };
    if (p.project_type === 'gradle' && detection.toolchain) Object.assign(env, { J2A_GRADLE: detection.toolchain.gradle || '', J2A_JDK: String(detection.toolchain.jdk) });
    const inputs = { zip: zipFile, icon: p.icon_name ? path.join(cfg.storage, 'icons', p.icon_name) : null };
    if (cfg.buildIsolation === 'docker') { env.J2A_SANDBOX = 'container'; if (inputs.icon) env.J2A_ICON = '/icon.png'; }
    else if (inputs.icon) env.J2A_ICON = inputs.icon;
    stage('BUILDING', 'Starting the sandbox', 10);
    await compile(cfg, db.settings(), job, inputs, work, env, (line) => {
      if (line.startsWith('##stage ')) {
        const label = line.slice(8, 80);
        stage('BUILDING', label, PROGRESS[Object.keys(PROGRESS).find((k) => label.startsWith(k))] || 0);
      } else if (line.trim() && !line.startsWith('Picked up ')) log(line);
    }, cancelled);
    if (cancelled()) throw new Cancelled();
    const unsigned = path.join(work, 'out', 'unsigned.apk');
    // the sandbox wrote this path: accept a regular file only, never a link to something else
    if (!fs.lstatSync(unsigned).isFile() || fs.statSync(unsigned).size > 300 * 1024 * 1024) throw new Error('Invalid build artifact');
    stage('SIGNING', 'Signing and verifying', 90);
    const stored = `${crypto.randomUUID()}.apk`;
    apk = path.join(cfg.storage, 'apks', stored);
    const info = sign(cfg, p.owner_id, job.variant, unsigned, apk);
    fs.rmSync(`${apk}.idsig`, { force: true });
    const bytes = fs.readFileSync(apk);
    db.run('INSERT INTO apk_artifacts (build_id, stored_name, size, sha256, package_name, version_name, version_code, min_sdk, target_sdk) VALUES (?,?,?,?,?,?,?,?,?)',
      job.id, stored, bytes.length, crypto.createHash('sha256').update(bytes).digest('hex'), info.package, info.versionName, info.versionCode, info.minSdk, info.targetSdk);
    log(`APK signed and verified: ${info.package} ${info.versionName} (${bytes.length} bytes)`);
    db.run(`UPDATE builds SET status = 'COMPLETED', stage = 'Done', progress = 100, finished_at = ${NOW} WHERE id = ?`, job.id);
    db.notify(p.owner_id, `APK build completed: ${p.name}`);
    db.audit(null, 'BUILD_SUCCESS', `build ${job.id}`);
  } catch (e) {
    if (apk) fs.rmSync(apk, { force: true });
    if (e instanceof Cancelled) {
      log('Build cancelled.');
      db.run(`UPDATE builds SET status = 'CANCELLED', stage = 'Cancelled', finished_at = ${NOW} WHERE id = ?`, job.id);
      db.audit(null, 'BUILD_CANCELLED', `build ${job.id}`);
    } else {
      const reason = e.status !== undefined ? 'Signing or validation tool error' : e.message;
      log(`Build failed: ${reason}`);
      const detail = /^ERROR: (.*)$/m.exec(logText)?.[1] || reason;
      db.run(`UPDATE builds SET status = 'FAILED', stage = 'Failed', error = ?, diagnosis = ?, finished_at = ${NOW} WHERE id = ?`, detail.slice(0, 500), diagnose(logText), job.id);
      db.notify(p.owner_id, `APK build failed: ${p.name}`);
      db.audit(null, 'BUILD_FAILED', `build ${job.id}`);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  return true;
}

// Jobs interrupted by a restart are marked failed (they can be retried). Run one worker per database.
function recover(cfg, db) {
  db.run(`UPDATE builds SET status = 'FAILED', stage = 'Interrupted', error = 'The worker restarted during this build', finished_at = ${NOW} WHERE status IN ('PREPARING','BUILDING','SIGNING')`);
  for (const d of fs.readdirSync(path.join(cfg.storage, 'work'))) fs.rmSync(path.join(cfg.storage, 'work', d), { recursive: true, force: true });
}

async function main() {
  const cfg = load();
  if (cfg.keystorePassword.length < 12) throw new Error('Set KEYSTORE_PASSWORD (12+ characters) before starting the worker');
  const db = open(cfg.dbFile);
  recover(cfg, db);
  const beat = () => db.run("INSERT INTO system_settings (key, value) VALUES ('workerSeen', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", String(Date.now()));
  setInterval(beat, 5000);
  beat();
  const run = (id) => processNext(cfg, db, id).catch((e) => { console.error('Worker error:', e.message); return false; });
  console.log(`Build worker ready (isolation: ${cfg.buildIsolation}, queue: ${cfg.redisUrl ? 'redis' : 'database'})`);
  if (cfg.redisUrl) {
    const { Worker } = require('bullmq');
    // The build blocks on the child process asynchronously, so BullMQ can keep renewing its lock.
    const worker = new Worker(NAME, (j) => run(Number(j.data.buildId)), { connection: { ...connection(cfg.redisUrl), maxRetriesPerRequest: null }, concurrency: 1 });
    worker.on('error', (e) => console.error('Queue:', e.message));
    const queue = createQueue(cfg);
    const sweep = () => { for (const b of db.all("SELECT id FROM builds WHERE status = 'QUEUED'")) queue.add(b.id); };
    setTimeout(sweep, 1000);
    setInterval(sweep, 30000);
    return;
  }
  for (;;) {
    if (!(await run(null))) await new Promise((r) => setTimeout(r, 2000));
  }
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { processNext, recover, sandboxCommand };
