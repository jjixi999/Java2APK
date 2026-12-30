'use strict';
// Uploads, projects, builds, downloads and notifications. Every lookup is scoped to the owner (or an admin).
const express = require('express');
const yazl = require('yazl');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { rateLimit } = require('express-rate-limit');
const { z } = require('zod');
const { HttpError } = require('../middleware/auth');
const zip = require('../services/zip');
const { detect } = require('../services/detect');
const { META } = require('../services/options');
const views = require('../services/views');
const { OWNER_EMAIL } = require('../config');

async function wrapSource(file, name) {
  const code = fs.readFileSync(file);
  if (code.includes(0)) throw new HttpError(400, 'This is not a Java source file');
  const archive = new yazl.ZipFile();
  archive.addBuffer(code, name);
  archive.end();
  await pipeline(archive.outputStream, fs.createWriteStream(file));
  return fs.statSync(file).size;
}

const sha256File = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const idOf = (v) => {
  if (!/^\d{1,12}$/.test(v)) throw new HttpError(404, 'Not found');
  return Number(v);
};

module.exports = ({ cfg, db, guard, queue }) => {
  const r = express.Router();
  const iconLimit = rateLimit({ windowMs: 60 * 60000, limit: 40, standardHeaders: 'draft-7', legacyHeaders: false, keyGenerator: (req) => `u${req.user.id}`, message: { error: 'Too many icon uploads. Try again later.' } });
  const uploadLimit = rateLimit({ windowMs: 60 * 60000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, keyGenerator: (req) => `u${req.user.id}`, message: { error: 'Upload limit reached. Try again later.' } });

  // 404 (not 403) for other people's records, so IDs cannot be probed.
  const owned = (req, sql, alias) => {
    const row = db.get(`${sql} WHERE ${alias}.id = ?`, idOf(req.params.id));
    if (!row || (!req.isAdmin && row.owner_id !== req.user.id)) throw new HttpError(404, 'Not found');
    return row;
  };
  // ?mine=1 narrows an administrator to their own records; users are always narrowed.
  const list = (req, sql, alias) => (req.isAdmin && req.query.mine !== '1'
    ? db.all(`${sql} ORDER BY ${alias}.id DESC LIMIT 500`)
    : db.all(`${sql} WHERE p.owner_id = ? ORDER BY ${alias}.id DESC LIMIT 500`, req.user.id));

  r.post('/uploads', guard.active, uploadLimit, async (req, res) => {
    const s = db.settings();
    let max = s.maxUploadMb * 1024 * 1024;
    let original;
    let meta;
    try {
      original = decodeURIComponent(String(req.headers['x-file-name'] || ''));
      meta = JSON.parse(decodeURIComponent(String(req.headers['x-project-meta'] || '%7B%7D')));
    } catch { throw new HttpError(400, 'Bad file name or project details'); }
    const parsed = META.safeParse(meta);
    if (!parsed.success) throw new HttpError(400, `Invalid project details: ${parsed.error.issues[0].path.join('.')}`);
    meta = parsed.data;
    original = path.basename(original).replace(/[^\w .()-]/g, '_').slice(0, 120);
    const single = /\.java$/i.test(original);
    if (!single && !/\.zip$/i.test(original)) throw new HttpError(400, 'Only .zip project archives or a single .java file are accepted');
    if (single && !/^[A-Za-z_$][\w$]*\.java$/.test(original)) throw new HttpError(400, 'Name the file after its class, for example Main.java');
    if (req.headers['content-type'] !== (single ? 'text/x-java' : 'application/zip')) throw new HttpError(415, 'Wrong content type for this file');
    if (single) max = Math.min(max, 1024 * 1024);
    const tooBig = single ? 'A .java file must be 1 MB or smaller' : `File exceeds ${s.maxUploadMb} MB`;
    if (Number(req.headers['content-length'] || 0) > max) throw new HttpError(413, tooBig);

    const stored = `${crypto.randomUUID()}.zip`;
    const file = path.join(cfg.storage, 'uploads', stored);
    let size = 0;
    const meter = new Transform({
      transform(chunk, _e, cb) {
        size += chunk.length;
        if (size > max) return cb(new HttpError(413, tooBig));
        cb(null, chunk);
      },
    });
    try {
      await pipeline(req, meter, fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }));
      // a single source file is wrapped into a ZIP, then goes through the same checks and approval
      if (single) size = await wrapSource(file, original);
      const limits = { maxEntries: s.maxEntries, maxUncompressed: s.maxUncompressedMb * 1024 * 1024 };
      const names = await zip.inspect(file, limits);
      const detection = await detect(file, names, limits);
      const allowed = { gradle: s.allowGradle, java: s.allowJava, hybrid: s.allowHybrid, flutter: false };
      if (detection.type === 'flutter') throw new HttpError(400, detection.problems[0]);
      if (!allowed[detection.type]) throw new HttpError(400, `${detection.type} projects are currently disabled by the administrator`);
      if (cfg.clamscan) {
        await new Promise((ok, no) => execFile(cfg.clamscan, ['--no-summary', file], { timeout: 120000 }, (e) => (e ? no(new HttpError(400, 'File failed the malware scan')) : ok())));
      }
      // the account may have been suspended while a long upload was running
      if (!req.isOwner && db.get('SELECT status FROM users WHERE id = ?', req.user.id).status !== 'ACTIVE') throw new HttpError(403, 'Your account is not active');
      const name = meta.name || original.replace(/\.(zip|java)$/i, '');
      const pid = db.run('INSERT INTO projects (owner_id, name, description, package_name, version_name, version_code, config) VALUES (?,?,?,?,?,?,?)',
        req.user.id, name, meta.description, meta.packageName, meta.versionName, meta.versionCode, JSON.stringify(meta.app)).lastInsertRowid;
      db.run('INSERT INTO uploads (project_id, original_name, stored_name, size, sha256, project_type, entries, detection) VALUES (?,?,?,?,?,?,?,?)',
        pid, single ? `${original}.zip` : original, stored, size, sha256File(file), detection.type, JSON.stringify(names.slice(0, 2000)), JSON.stringify(detection));
      db.audit(req.user.id, 'UPLOAD', `project ${pid} ${original}`, req.ip);
      db.notify(req.user.id, `Upload successful: ${original} is pending approval`);
      const owner = db.get('SELECT id FROM users WHERE email = ?', OWNER_EMAIL);
      if (owner) db.notify(owner.id, `Submission pending approval: ${original} from ${req.user.email}`);
      res.status(201).json({ id: Number(pid), status: 'PENDING_APPROVAL', type: detection.type, kind: detection.kind, warnings: detection.warnings, problems: detection.problems });
    } catch (e) {
      fs.rmSync(file, { force: true });
      if (e instanceof zip.ZipError) throw new HttpError(400, e.message);
      throw e;
    }
  });

  // The launcher icon can only be set before review, so the reviewer approves exactly what gets built.
  r.put('/projects/:id/icon', guard.active, iconLimit, express.raw({ type: 'image/png', limit: '512kb' }), (req, res) => {
    const p = owned(req, views.PROJECT_SQL, 'p');
    if (p.owner_id !== req.user.id || p.status !== 'PENDING_APPROVAL') throw new HttpError(409, 'The icon can only be changed by the uploader before review');
    const b = req.body;
    if (!Buffer.isBuffer(b) || b.length < 33 || b.readBigUInt64BE(0) !== 0x89504e470d0a1a0an || b.toString('latin1', 12, 16) !== 'IHDR') throw new HttpError(400, 'The icon must be a PNG image');
    const w = b.readUInt32BE(16); const h = b.readUInt32BE(20);
    if (w !== h || w < 48 || w > 1024) throw new HttpError(400, 'The icon must be square, 48 to 1024 pixels');
    const name = `${crypto.randomUUID()}.png`;
    fs.writeFileSync(path.join(cfg.storage, 'icons', name), b, { mode: 0o600 });
    const old = db.get('SELECT icon_name FROM projects WHERE id = ?', p.id).icon_name;
    if (old) fs.rmSync(path.join(cfg.storage, 'icons', old), { force: true });
    db.run('UPDATE projects SET icon_name = ? WHERE id = ?', name, p.id);
    res.json({ ok: true });
  });

  for (const base of ['/uploads', '/projects']) {
    r.get(base, guard.active, (req, res) => res.json(list(req, views.PROJECT_SQL, 'p').map(views.project)));
    r.get(`${base}/:id`, guard.active, (req, res) => {
      const p = owned(req, views.PROJECT_SQL, 'p');
      const more = db.get('SELECT p.config, f.detection, f.sha256 FROM projects p JOIN uploads f ON f.project_id = p.id WHERE p.id = ?', p.id);
      res.json({ ...views.project(p), app: JSON.parse(more.config), detection: JSON.parse(more.detection), sha256: more.sha256,
        history: db.all('SELECT a.decision, a.reason, a.created_at, u.email AS reviewer FROM approvals a JOIN users u ON u.id = a.admin_id WHERE a.project_id = ? ORDER BY a.id', p.id),
        builds: db.all(`${views.BUILD_SQL} WHERE b.project_id = ? ORDER BY b.id DESC`, p.id).map(views.build) });
    });
  }

  // The single gate to the queue: used by new builds and by retries.
  const enqueue = async (req, projectId, variant, retryOf = null) => {
    const p = db.get(`${views.PROJECT_SQL} WHERE p.id = ?`, projectId);
    const approved = db.get("SELECT 1 AS ok FROM approvals a JOIN uploads f ON f.project_id = a.project_id AND f.sha256 = a.sha256 WHERE a.project_id = ? AND a.decision = 'APPROVED'", p.id);
    if (!approved || p.status !== 'APPROVED') throw new HttpError(409, 'This project is not approved for building');
    if (db.get(`SELECT 1 AS ok FROM builds WHERE project_id = ? AND status IN (${views.ACTIVE})`, p.id)) throw new HttpError(409, 'A build of this project is already running');
    const busy = db.get(`SELECT COUNT(*) AS n FROM builds b JOIN projects p ON p.id = b.project_id WHERE p.owner_id = ? AND b.status IN (${views.ACTIVE})`, p.owner_id).n;
    if (busy >= db.settings().maxActiveBuildsPerUser) throw new HttpError(429, 'Wait for your current builds to finish');
    const id = Number(db.run('INSERT INTO builds (project_id, variant, requested_by, retry_of) VALUES (?,?,?,?)', p.id, variant, req.user.id, retryOf).lastInsertRowid);
    db.audit(req.user.id, retryOf ? 'BUILD_RETRIED' : 'BUILD_REQUESTED', `project ${p.id} build ${id} ${variant}`, req.ip);
    await queue.add(id);
    return id;
  };

  r.post('/projects/:id/build', guard.active, async (req, res) => {
    const p = owned(req, views.PROJECT_SQL, 'p');
    const { variant } = z.strictObject({ variant: z.enum(['debug', 'release']).default('release') }).parse(req.body || {});
    res.status(202).json({ id: await enqueue(req, p.id, variant) });
  });

  r.get('/builds', guard.active, (req, res) => res.json(list(req, views.BUILD_SQL, 'b').map(views.build)));
  r.get('/builds/:id', guard.active, (req, res) => res.json(views.build(owned(req, views.BUILD_SQL, 'b'))));
  r.get('/builds/:id/logs', guard.active, (req, res) => {
    const b = owned(req, views.BUILD_SQL, 'b');
    res.json({ status: b.status, progress: b.progress, stage: b.stage, log: db.all('SELECT text FROM build_logs WHERE build_id = ? ORDER BY id', b.id).map((l) => l.text).join('\n') });
  });
  r.post('/builds/:id/retry', guard.active, async (req, res) => {
    const b = owned(req, views.BUILD_SQL, 'b');
    if (!['FAILED', 'CANCELLED'].includes(b.status)) throw new HttpError(409, 'Only failed or cancelled builds can be retried');
    res.status(202).json({ id: await enqueue(req, b.project_id, b.variant, b.id) });
  });
  r.post('/builds/:id/cancel', guard.active, (req, res) => {
    const b = owned(req, views.BUILD_SQL, 'b');
    const queued = db.run("UPDATE builds SET status = 'CANCELLED', stage = 'Cancelled', finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND status = 'QUEUED'", b.id).changes;
    if (!queued) {
      // a running build is stopped by its worker; signing is too short to interrupt safely
      const asked = db.run("UPDATE builds SET cancel_requested = 1 WHERE id = ? AND status IN ('PREPARING','BUILDING')", b.id).changes;
      if (!asked) throw new HttpError(409, 'This build can no longer be cancelled');
    }
    db.audit(req.user.id, 'BUILD_CANCEL', `build ${b.id}`, req.ip);
    res.json({ ok: true, pending: !queued });
  });

  r.get('/builds/:id/download', guard.active, (req, res, next) => {
    const b = owned(req, views.BUILD_SQL, 'b');
    const a = db.get('SELECT * FROM apk_artifacts WHERE build_id = ?', b.id);
    if (b.status !== 'COMPLETED' || !a) throw new HttpError(409, 'No APK is available for this build');
    const file = path.join(cfg.storage, 'apks', a.stored_name);
    if (!fs.existsSync(file) || sha256File(file) !== a.sha256) {
      db.audit(req.user.id, 'ARTIFACT_INTEGRITY_FAILED', `build ${b.id}`, req.ip);
      throw new HttpError(410, 'The stored APK is missing or has changed. Rebuild the project.');
    }
    db.run('INSERT INTO downloads (artifact_id, user_id, ip) VALUES (?,?,?)', a.id, req.user.id, req.ip);
    db.audit(req.user.id, 'APK_DOWNLOAD', `build ${b.id}`, req.ip);
    res.type('application/vnd.android.package-archive');
    res.download(file, `${b.project.replace(/[^\w.-]/g, '_')}-${b.variant}.apk`, (e) => e && next(e));
  });

  r.get('/downloads', guard.active, (req, res) => {
    res.json({
      artifacts: list(req, views.BUILD_SQL, 'b').map(views.build).filter((b) => b.status === 'COMPLETED' && b.artifact),
      history: db.all(`SELECT d.created_at, b.id AS build_id, p.name AS project FROM downloads d JOIN apk_artifacts a ON a.id = d.artifact_id
        JOIN builds b ON b.id = a.build_id JOIN projects p ON p.id = b.project_id WHERE d.user_id = ? ORDER BY d.id DESC LIMIT 100`, req.user.id),
    });
  });

  r.get('/notifications', guard.signedIn, (req, res) => res.json(db.all('SELECT id, message, read, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30', req.user.id)));
  r.post('/notifications/read', guard.signedIn, (req, res) => {
    db.run('UPDATE notifications SET read = 1 WHERE user_id = ?', req.user.id);
    res.json({ ok: true });
  });

  return r;
};
