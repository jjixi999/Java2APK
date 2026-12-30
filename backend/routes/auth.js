'use strict';
// Sign-in only. There is no registration: accounts are created by the owner or an admin.
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { z } = require('zod');
const crypto = require('node:crypto');
const password = require('../services/password');
const { HttpError, isAdmin, sha } = require('../middleware/auth');
const { OWNER_EMAIL } = require('../config');

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const NEW_PASSWORD = z.string().min(12, 'Use at least 12 characters').max(128);
const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60000;

module.exports = ({ cfg, db, sess, guard, verifyGoogleToken }) => {
  const r = express.Router();
  const limiter = rateLimit({ windowMs: 15 * 60000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many sign-in attempts. Try again later.' } });
  const nonceCookie = { httpOnly: true, secure: cfg.production, sameSite: 'strict', path: '/api/auth', maxAge: 10 * 60000 };

  const signIn = (req, res, user, how) => {
    db.run(`UPDATE users SET last_login_at = ${NOW}, failed_logins = 0, locked_until = 0 WHERE id = ?`, user.id);
    sess.create(req, res, user.id);
    db.audit(user.id, 'LOGIN', how, req.ip);
    res.json({ admin: isAdmin(user, db.settings()), status: user.status, mustChangePassword: !!user.must_change_password });
  };

  // A one-time nonce binds the Google ID token to this browser (anti-replay / login CSRF).
  r.get('/config', limiter, (_req, res) => {
    const nonce = crypto.randomBytes(24).toString('base64url');
    res.cookie('j2a_nonce', nonce, nonceCookie).json({ googleClientId: cfg.googleClientId, nonce });
  });

  r.post('/login', limiter, (req, res) => {
    const body = z.strictObject({ email: z.string().max(200), password: z.string().min(1).max(128) }).parse(req.body);
    const user = db.get('SELECT * FROM users WHERE email = ?', body.email.trim().toLowerCase());
    const locked = user && user.locked_until > Date.now();
    const ok = password.verify(body.password, user?.password_hash);
    if (!ok || locked || user.status !== 'ACTIVE') {
      if (user && !locked && !ok) {
        const fails = user.failed_logins + 1;
        db.run('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', fails % LOCK_AFTER, fails >= LOCK_AFTER ? Date.now() + LOCK_MS : 0, user.id);
      }
      db.audit(user?.id, 'LOGIN_REJECTED', locked ? 'account temporarily locked' : 'password sign-in', req.ip);
      // one message for every case, so accounts cannot be discovered
      throw new HttpError(401, 'Sign-in failed. Check your details, or wait 15 minutes after repeated attempts.');
    }
    signIn(req, res, user, 'password');
  });

  r.post('/google', limiter, async (req, res) => {
    const { credential } = z.strictObject({ credential: z.string().min(20).max(5000) }).parse(req.body);
    const nonce = /(?:^|;\s*)j2a_nonce=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    let p;
    try { p = await verifyGoogleToken(credential); } catch { p = null; }
    if (!p || !p.sub || !p.email || p.email_verified !== true || !nonce || p.nonce !== nonce) {
      db.audit(null, 'LOGIN_REJECTED', 'invalid Google token', req.ip);
      throw new HttpError(401, 'Google sign-in could not be verified');
    }
    res.clearCookie('j2a_nonce', nonceCookie);
    const email = p.email; // compared exactly, no normalisation
    const ownerLogin = email === OWNER_EMAIL;
    let user = db.get('SELECT * FROM users WHERE google_sub = ?', p.sub) || db.get('SELECT * FROM users WHERE email = ?', email);
    if (user && ((user.google_sub && user.google_sub !== p.sub) || user.email !== email)) {
      db.audit(user.id, 'LOGIN_REJECTED', 'Google identity mismatch', req.ip);
      throw new HttpError(403, 'This Google account does not match the registered account');
    }
    if (!user && ownerLogin) {
      const id = db.run("INSERT INTO users (email, google_sub, name, status, role) VALUES (?,?,?,'ACTIVE','OWNER')", email, p.sub, String(p.name || '').slice(0, 100)).lastInsertRowid;
      user = db.get('SELECT * FROM users WHERE id = ?', id);
      db.audit(user.id, 'OWNER_BOOTSTRAPPED', email, req.ip);
    }
    if (!user) {
      db.audit(null, 'LOGIN_REJECTED', `no account for ${email}`, req.ip);
      throw new HttpError(403, 'This is a private platform. Ask the owner to create an account for you.');
    }
    if (!ownerLogin && user.status !== 'ACTIVE') {
      db.audit(user.id, 'LOGIN_BLOCKED', user.status, req.ip);
      throw new HttpError(403, 'This account is not active. Contact the administrator.');
    }
    db.run("UPDATE users SET google_sub = ?, name = CASE WHEN name = '' THEN ? ELSE name END WHERE id = ?", p.sub, String(p.name || '').slice(0, 100), user.id);
    // Google already proved the identity. A temporary password nobody replaced is discarded, because the
    // person who created the account has seen it.
    db.run('UPDATE users SET password_hash = NULL, must_change_password = 0 WHERE id = ? AND must_change_password = 1', user.id);
    signIn(req, res, { ...user, must_change_password: 0 }, 'google');
  });

  r.get('/me', guard.signedIn, (req, res) => {
    const u = req.user;
    res.json({ id: u.id, email: u.email, name: u.name, status: u.status, notify: !!u.notify, admin: req.isAdmin, owner: req.isOwner,
      role: req.isOwner ? 'OWNER' : req.isAdmin ? 'ADMIN' : 'USER', hasPassword: !!u.password_hash,
      mustChangePassword: !!u.must_change_password, csrf: req.csrf, maxUploadMb: db.settings().maxUploadMb });
  });

  r.post('/logout', guard.signedIn, (req, res) => {
    db.audit(req.user.id, 'LOGOUT', '', req.ip);
    sess.destroy(req, res);
    res.json({ ok: true });
  });

  r.patch('/me', guard.signedIn, (req, res) => {
    const c = z.strictObject({ notify: z.boolean().optional(), name: z.string().max(100).optional() }).parse(req.body);
    if (c.notify !== undefined) db.run('UPDATE users SET notify = ? WHERE id = ?', c.notify ? 1 : 0, req.user.id);
    if (c.name !== undefined) db.run('UPDATE users SET name = ? WHERE id = ?', c.name, req.user.id);
    res.json({ ok: true });
  });

  r.post('/password', limiter, guard.signedIn, (req, res) => {
    const { current, next } = z.strictObject({ current: z.string().max(128).default(''), next: NEW_PASSWORD }).parse(req.body);
    const u = req.user;
    // A Google-only account may set its first password; otherwise the current one is required.
    if (u.password_hash && !password.verify(current, u.password_hash)) throw new HttpError(403, 'Current password is wrong');
    if (current === next) throw new HttpError(400, 'Choose a different password');
    db.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', password.hash(next), u.id);
    db.run('DELETE FROM user_sessions WHERE user_id = ?', u.id);
    sess.create(req, res, u.id); // fresh session; every other one is signed out
    db.audit(u.id, 'PASSWORD_CHANGED', '', req.ip);
    res.json({ ok: true });
  });

  const sessionId = (hash) => sha(hash).slice(0, 16); // an opaque handle, never the stored token hash
  r.get('/sessions', guard.signedIn, (req, res) => {
    const current = new RegExp(`(?:^|;\\s*)${sess.name}=([^;]+)`).exec(req.headers.cookie || '')?.[1];
    res.json(db.all('SELECT token_hash, created_at, seen_at FROM user_sessions WHERE user_id = ? AND expires_at > ? ORDER BY seen_at DESC', req.user.id, Date.now())
      .map((s) => ({ id: sessionId(s.token_hash), createdAt: s.created_at, seenAt: s.seen_at, current: s.token_hash === sha(current || '') })));
  });
  r.delete('/sessions/:id', guard.signedIn, (req, res) => {
    const found = db.all('SELECT token_hash FROM user_sessions WHERE user_id = ?', req.user.id).find((s) => sessionId(s.token_hash) === req.params.id);
    if (!found) throw new HttpError(404, 'Not found');
    db.run('DELETE FROM user_sessions WHERE token_hash = ?', found.token_hash);
    db.audit(req.user.id, 'SESSION_REVOKED', '', req.ip);
    res.json({ ok: true });
  });

  return r;
};
