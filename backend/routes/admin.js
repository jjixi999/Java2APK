'use strict';
// Users, approvals, dashboard, security, logs and settings. Admin only; some actions owner only.
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { z } = require('zod');
const { HttpError, isAdmin, isOwner } = require('../middleware/auth');
const password = require('../services/password');
const zip = require('../services/zip');
const views = require('../services/views');
const { OWNER_EMAIL } = require('../config');

const idOf = (v) => {
  if (!/^\d{1,12}$/.test(v)) throw new HttpError(404, 'Not found');
  return Number(v);
};
const int = (min, max) => z.number().int().min(min).max(max);
const SETTINGS = z.strictObject({
  maxUploadMb: int(1, 500), maxEntries: int(10, 20000), maxUncompressedMb: int(10, 2000),
  allowGradle: z.boolean(), allowJava: z.boolean(), allowHybrid: z.boolean(), allowDelegatedAdmin: z.boolean(),
  buildTimeoutSec: int(30, 3600), buildMemoryMb: int(512, 8192), buildCpus: int(1, 8), buildDiskMb: int(256, 20000),
  maxActiveBuildsPerUser: int(1, 20),
}).partial();

const configSha = (p) => crypto.createHash('sha256').update(JSON.stringify([p.name, p.package_name, p.version_name, p.version_code, p.config, p.icon_name])).digest('hex');

module.exports = ({ cfg, db, guard }) => {
  const r = express.Router();
  const only = guard.admin; // applied per route so unknown paths still 404

  // The owner can never be modified. A delegated admin can only manage ordinary users.
  const target = (req) => {
    const u = db.get("SELECT * FROM users WHERE id = ? AND status <> 'DELETED'", idOf(req.params.id));
    if (!u) throw new HttpError(404, 'User not found');
    if (isOwner(u)) throw new HttpError(403, 'The owner account cannot be modified');
    if (!req.isOwner && u.role !== 'USER') throw new HttpError(403, 'Only the owner can manage administrators');
    return u;
  };
  const revoke = (id) => db.run('DELETE FROM user_sessions WHERE user_id = ?', id);

  r.get('/users', only, (_req, res) => {
    const s = db.settings();
    res.json(db.all(`SELECT id, email, name, role, status, created_at, last_login_at, password_hash IS NOT NULL AS has_password,
      (SELECT COUNT(*) FROM projects p WHERE p.owner_id = users.id) AS projects,
      (SELECT COUNT(*) FROM builds b JOIN projects p ON p.id = b.project_id WHERE p.owner_id = users.id) AS builds,
      (SELECT COUNT(*) FROM user_sessions x WHERE x.user_id = users.id AND x.expires_at > CAST(strftime('%s','now') AS INTEGER) * 1000) AS sessions
      FROM users WHERE status <> 'DELETED' ORDER BY id DESC`).map((u) => ({ ...u, admin: isAdmin(u, s), owner: isOwner(u) })));
  });
  r.get('/users/:id/activity', only, (req, res) => {
    res.json(db.all('SELECT action, detail, ip, created_at FROM audit_logs WHERE actor_id = ? ORDER BY id DESC LIMIT 100', idOf(req.params.id)));
  });

  // Account creation. A temporary password is generated, shown once, and must be changed at first sign-in.
  r.post('/users', only, (req, res) => {
    const c = z.strictObject({ email: z.email().max(200), name: z.string().max(100).default(''), role: z.enum(['USER', 'ADMIN']).default('USER'), withPassword: z.boolean().default(true) }).parse(req.body);
    if (c.role === 'ADMIN' && !(req.isOwner && db.settings().allowDelegatedAdmin)) throw new HttpError(403, 'Delegated administrators are not enabled');
    const lower = c.email.toLowerCase(); // Google reports addresses in lower case
    if (lower === OWNER_EMAIL) throw new HttpError(409, 'That account already exists');
    const old = db.get('SELECT * FROM users WHERE email = ?', lower);
    if (old && old.status !== 'DELETED') throw new HttpError(409, 'That account already exists');
    const temp = c.withPassword ? password.temporary() : null;
    const values = [c.name, c.role, temp ? password.hash(temp) : null, temp ? 1 : 0];
    if (old) db.run("UPDATE users SET status = 'ACTIVE', google_sub = NULL, name = ?, role = ?, password_hash = ?, must_change_password = ?, failed_logins = 0, locked_until = 0 WHERE id = ?", ...values, old.id);
    else db.run("INSERT INTO users (name, role, password_hash, must_change_password, email, status) VALUES (?,?,?,?,?,'ACTIVE')", ...values, lower);
    db.audit(req.user.id, 'USER_CREATED', `${lower} ${c.role}`, req.ip);
    res.status(201).json({ ok: true, temporaryPassword: temp });
  });

  r.patch('/users/:id', only, (req, res) => {
    const c = z.strictObject({ name: z.string().max(100).optional(), role: z.enum(['USER', 'ADMIN']).optional() }).parse(req.body);
    const u = target(req);
    if (c.role !== undefined && c.role !== u.role) {
      if (!req.isOwner) throw new HttpError(403, 'Only the owner can change roles');
      if (c.role === 'ADMIN' && !db.settings().allowDelegatedAdmin) throw new HttpError(403, 'Delegated administrators are not enabled');
      db.run('UPDATE users SET role = ? WHERE id = ?', c.role, u.id);
      revoke(u.id);
      db.audit(req.user.id, 'ROLE_CHANGED', `${u.email} ${c.role}`, req.ip);
    }
    if (c.name !== undefined) db.run('UPDATE users SET name = ? WHERE id = ?', c.name, u.id);
    db.audit(req.user.id, 'USER_EDITED', u.email, req.ip);
    res.json({ ok: true });
  });

  r.patch('/users/:id/status', only, (req, res) => {
    const { status } = z.strictObject({ status: z.enum(['ACTIVE', 'SUSPENDED', 'REJECTED']) }).parse(req.body);
    const u = target(req);
    db.run('UPDATE users SET status = ?, failed_logins = 0, locked_until = 0 WHERE id = ?', status, u.id);
    if (status !== 'ACTIVE') revoke(u.id);
    db.notify(u.id, `Account ${status === 'ACTIVE' ? 'activated' : status.toLowerCase()}`);
    db.audit(req.user.id, `USER_${status}`, u.email, req.ip);
    res.json({ ok: true });
  });
  r.post('/users/:id/password', only, (req, res) => {
    const u = target(req);
    const temp = password.temporary();
    db.run('UPDATE users SET password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = 0 WHERE id = ?', password.hash(temp), u.id);
    revoke(u.id);
    db.audit(req.user.id, 'PASSWORD_RESET', u.email, req.ip);
    res.json({ temporaryPassword: temp });
  });
  r.delete('/users/:id/sessions', only, (req, res) => {
    const u = target(req);
    revoke(u.id);
    db.audit(req.user.id, 'SESSIONS_REVOKED', u.email, req.ip);
    res.json({ ok: true });
  });

  const running = "'PREPARING','BUILDING','SIGNING'";
  const removeFiles = (projectId) => {
    const f = db.get('SELECT stored_name FROM uploads WHERE project_id = ?', projectId);
    if (f) fs.rmSync(path.join(cfg.storage, 'uploads', f.stored_name), { force: true });
    const icon = db.get('SELECT icon_name FROM projects WHERE id = ?', projectId)?.icon_name;
    if (icon) fs.rmSync(path.join(cfg.storage, 'icons', icon), { force: true });
    for (const a of db.all('SELECT a.stored_name FROM apk_artifacts a JOIN builds b ON b.id = a.build_id WHERE b.project_id = ?', projectId)) {
      fs.rmSync(path.join(cfg.storage, 'apks', a.stored_name), { force: true });
    }
    db.run('DELETE FROM projects WHERE id = ?', projectId);
  };

  r.delete('/users/:id', only, (req, res) => {
    const u = target(req);
    if (db.get(`SELECT 1 AS ok FROM builds b JOIN projects p ON p.id = b.project_id WHERE p.owner_id = ? AND b.status IN (${running})`, u.id)) throw new HttpError(409, 'Wait for this user\'s running build to finish');
    for (const p of db.all('SELECT id FROM projects WHERE owner_id = ?', u.id)) removeFiles(p.id);
    revoke(u.id);
    db.run('DELETE FROM notifications WHERE user_id = ?', u.id);
    db.run("UPDATE users SET status = 'DELETED', role = 'USER', google_sub = NULL, password_hash = NULL WHERE id = ?", u.id); // row kept for audit history
    db.audit(req.user.id, 'USER_DELETED', u.email, req.ip);
    res.json({ ok: true });
  });

  const APPROVAL_SQL = `SELECT p.id, p.name, p.description, p.status, p.created_at, p.package_name, p.version_name, p.version_code, p.config, p.icon_name, p.owner_id,
    f.original_name AS file_name, f.size, f.sha256, f.project_type, f.detection, u.email AS owner
    FROM projects p JOIN uploads f ON f.project_id = p.id JOIN users u ON u.id = p.owner_id`;
  const approvalView = ({ config, detection, icon_name: icon, ...p }) => ({ ...p, app: JSON.parse(config), detection: JSON.parse(detection), has_icon: !!icon });
  r.get('/admin/approvals', only, (_req, res) => res.json(db.all(`${APPROVAL_SQL} WHERE p.status = 'PENDING_APPROVAL' ORDER BY p.id`).map(approvalView)));
  r.get('/admin/approvals/history', only, (_req, res) => {
    res.json(db.all(`SELECT a.decision, a.reason, a.sha256, a.created_at, p.id AS project_id, p.name AS project, o.email AS owner, u.email AS reviewer
      FROM approvals a JOIN projects p ON p.id = a.project_id JOIN users o ON o.id = p.owner_id JOIN users u ON u.id = a.admin_id ORDER BY a.id DESC LIMIT 300`));
  });

  const pending = (req) => {
    const p = db.get(`${APPROVAL_SQL} WHERE p.id = ?`, idOf(req.params.id));
    if (!p) throw new HttpError(404, 'Submission not found');
    if (p.status !== 'PENDING_APPROVAL') throw new HttpError(409, 'This submission was already decided');
    return p;
  };
  const decide = (req, p, decision, reason) => {
    db.run("UPDATE projects SET status = ?, reject_reason = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", decision, decision === 'REJECTED' ? reason : null, p.id);
    db.run('INSERT INTO approvals (project_id, admin_id, decision, reason, sha256, config_sha256) VALUES (?,?,?,?,?,?)', p.id, req.user.id, decision, reason, p.sha256, configSha(p));
    db.notify(p.owner_id, decision === 'APPROVED' ? `ZIP approved: ${p.file_name}` : `ZIP rejected: ${p.file_name}${reason ? ` (${reason})` : ''}`);
    db.audit(req.user.id, `ZIP_${decision}`, `project ${p.id} sha256 ${p.sha256}`, req.ip);
  };
  r.post('/admin/approvals/:id/approve', only, (req, res) => {
    const { note } = z.strictObject({ note: z.string().max(300).default('') }).parse(req.body || {});
    decide(req, pending(req), 'APPROVED', note || null);
    res.json({ ok: true });
  });
  r.post('/admin/approvals/:id/reject', only, (req, res) => {
    const p = pending(req);
    const { reason } = z.strictObject({ reason: z.string().trim().min(3).max(300) }).parse(req.body || {});
    decide(req, p, 'REJECTED', reason);
    res.json({ ok: true });
  });

  // Review: file listing, single text files, the icon and the original archive.
  const uploadOf = (req) => {
    const f = db.get('SELECT * FROM uploads WHERE project_id = ?', idOf(req.params.id));
    if (!f) throw new HttpError(404, 'Not found');
    return f;
  };
  r.get('/admin/projects/:id/files', only, (req, res) => {
    const f = uploadOf(req);
    res.json({ sha256: f.sha256, type: f.project_type, entries: JSON.parse(f.entries), detection: JSON.parse(f.detection) });
  });
  r.get('/admin/projects/:id/file', only, async (req, res) => {
    const f = uploadOf(req);
    const name = String(req.query.name || '');
    const text = (await zip.readText(path.join(cfg.storage, 'uploads', f.stored_name), (n) => n === name, {}, { perFile: 200 * 1024 })).get(name);
    if (text === undefined) throw new HttpError(404, 'File not found, or too large to preview');
    res.json({ name, text: text.includes('\0') ? '(binary file)' : text });
  });
  r.get('/admin/projects/:id/icon', only, (req, res) => {
    const icon = db.get('SELECT icon_name FROM projects WHERE id = ?', idOf(req.params.id))?.icon_name;
    if (!icon) throw new HttpError(404, 'Not found');
    res.type('image/png').sendFile(path.join(cfg.storage, 'icons', icon));
  });
  r.get('/admin/projects/:id/archive', only, (req, res, next) => {
    const f = uploadOf(req);
    db.audit(req.user.id, 'ARCHIVE_DOWNLOAD', `project ${f.project_id}`, req.ip);
    res.download(path.join(cfg.storage, 'uploads', f.stored_name), f.original_name, (e) => e && next(e));
  });
  r.delete('/admin/projects/:id', only, (req, res) => {
    const id = idOf(req.params.id);
    if (!db.get('SELECT 1 AS ok FROM projects WHERE id = ?', id)) throw new HttpError(404, 'Not found');
    if (db.get(`SELECT 1 AS ok FROM builds WHERE project_id = ? AND status IN (${running})`, id)) throw new HttpError(409, 'Wait for the running build to finish');
    removeFiles(id);
    db.audit(req.user.id, 'PROJECT_DELETED', `project ${id}`, req.ip);
    res.json({ ok: true });
  });

  const count = (sql) => db.get(sql).n;
  r.get('/admin/dashboard', only, (_req, res) => {
    const heartbeat = db.get("SELECT value FROM system_settings WHERE key = 'workerSeen'");
    res.json({
      users: count("SELECT COUNT(*) n FROM users WHERE status <> 'DELETED'"),
      pending: count("SELECT COUNT(*) n FROM projects WHERE status = 'PENDING_APPROVAL'"),
      approved: count("SELECT COUNT(*) n FROM projects WHERE status = 'APPROVED'"),
      rejected: count("SELECT COUNT(*) n FROM projects WHERE status = 'REJECTED'"),
      success: count("SELECT COUNT(*) n FROM builds WHERE status = 'COMPLETED'"),
      failed: count("SELECT COUNT(*) n FROM builds WHERE status = 'FAILED'"),
      queued: count("SELECT COUNT(*) n FROM builds WHERE status = 'QUEUED'"),
      active: count(`SELECT COUNT(*) n FROM builds WHERE status IN (${running})`),
      week: db.all("SELECT date(created_at) AS day, COUNT(*) AS n FROM builds WHERE created_at >= date('now','-6 days') GROUP BY day"),
      recent: db.all(`${views.BUILD_SQL} ORDER BY b.id DESC LIMIT 6`).map(views.build),
      workerOnline: !!heartbeat && Date.now() - Number(heartbeat.value) < 15000,
    });
  });
  r.get('/admin/logs', only, (_req, res) => {
    res.json(db.all('SELECT a.id, a.action, a.detail, a.ip, a.created_at, u.email AS actor FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 500'));
  });
  r.get('/admin/security', only, (_req, res) => {
    res.json({
      https: cfg.production,
      buildIsolation: cfg.buildIsolation,
      gradleNetwork: cfg.gradleNetwork,
      queue: cfg.redisUrl ? 'redis' : 'database',
      malwareScanner: !!cfg.clamscan,
      googleSignIn: !!cfg.googleClientId,
      delegatedAdmin: db.settings().allowDelegatedAdmin,
      activeSessions: db.get('SELECT COUNT(*) n FROM user_sessions WHERE expires_at > ?', Date.now()).n,
      failedLogins24h: count("SELECT COUNT(*) n FROM audit_logs WHERE action IN ('LOGIN_REJECTED','LOGIN_BLOCKED') AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')"),
      sessionMinutes: cfg.sessionTtlMs / 60000,
      idleMinutes: cfg.sessionIdleMs / 60000,
    });
  });
  r.get('/admin/settings', only, (_req, res) => res.json(db.settings()));
  r.patch('/admin/settings', guard.owner, (req, res) => {
    const changes = SETTINGS.parse(req.body);
    for (const [k, v] of Object.entries(changes)) {
      db.run('INSERT INTO system_settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, JSON.stringify(v));
    }
    db.audit(req.user.id, 'SETTINGS_CHANGED', JSON.stringify(changes), req.ip);
    res.json(db.settings());
  });

  return r;
};
module.exports.configSha = configSha;
