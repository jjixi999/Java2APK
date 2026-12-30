'use strict';
const crypto = require('node:crypto');
const { OWNER_EMAIL } = require('../config');

const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const token = () => crypto.randomBytes(32).toString('base64url');
// Owner is decided by the e-mail constant. The ADMIN role counts only while the owner has delegation switched on.
const isOwner = (user) => user.email === OWNER_EMAIL;
const isAdmin = (user, settings) => isOwner(user) || (user.role === 'ADMIN' && user.status === 'ACTIVE' && !!settings?.allowDelegatedAdmin);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function sessions({ cfg, db }) {
  const name = cfg.production ? '__Host-j2a' : 'j2a';
  const cookie = { httpOnly: true, secure: cfg.production, sameSite: 'strict', path: '/' };
  return {
    name,
    cookie,
    create(req, res, userId) {
      this.destroy(req, res); // rotation: never reuse a pre-login identifier
      const raw = token();
      const now = Date.now();
      db.run('DELETE FROM user_sessions WHERE expires_at < ?', now);
      db.run('INSERT INTO user_sessions VALUES (?,?,?,?,?,?)', sha(raw), userId, token(), now, now, now + cfg.sessionTtlMs);
      res.cookie(name, raw, { ...cookie, maxAge: cfg.sessionTtlMs });
    },
    destroy(req, res) {
      const raw = parseCookies(req.headers.cookie)[name];
      if (raw) db.run('DELETE FROM user_sessions WHERE token_hash = ?', sha(raw));
      res.clearCookie(name, cookie);
    },
    load(req) {
      const raw = parseCookies(req.headers.cookie)[name];
      if (!raw) return null;
      const now = Date.now();
      const s = db.get('SELECT * FROM user_sessions WHERE token_hash = ?', sha(raw));
      if (!s || s.expires_at < now || now - s.seen_at > cfg.sessionIdleMs) {
        if (s) db.run('DELETE FROM user_sessions WHERE token_hash = ?', s.token_hash);
        return null;
      }
      db.run('UPDATE user_sessions SET seen_at = ? WHERE token_hash = ?', now, s.token_hash);
      const user = db.get('SELECT * FROM users WHERE id = ?', s.user_id);
      return user ? { user, csrf: s.csrf } : null;
    },
  };
}

// Authentication + CSRF. Account status is re-read from the database on every request.
function guards(sess, db) {
  const signedIn = (req, _res, next) => {
    const s = sess.load(req);
    if (!s) throw new HttpError(401, 'Sign in required');
    if (!['GET', 'HEAD'].includes(req.method)) {
      const sent = Buffer.from(String(req.headers['x-csrf-token'] || ''));
      const want = Buffer.from(s.csrf);
      if (sent.length !== want.length || !crypto.timingSafeEqual(sent, want)) throw new HttpError(403, 'Invalid CSRF token');
    }
    req.user = s.user;
    req.csrf = s.csrf;
    req.isOwner = isOwner(s.user);
    req.isAdmin = isAdmin(s.user, db.settings());
    next();
  };
  const usable = (req, _res, next) => {
    if (!req.isOwner && req.user.status !== 'ACTIVE') throw new HttpError(403, 'Your account is not active');
    if (req.user.must_change_password) throw new HttpError(403, 'Change your temporary password first');
    next();
  };
  const active = [signedIn, usable];
  const admin = [signedIn, usable, (req, _res, next) => {
    if (!req.isAdmin) throw new HttpError(403, 'Administrator access required');
    next();
  }];
  const owner = [signedIn, usable, (req, _res, next) => {
    if (!req.isOwner) throw new HttpError(403, 'Owner access required');
    next();
  }];
  return { signedIn, active, admin, owner };
}

module.exports = { sessions, guards, HttpError, isAdmin, isOwner, sha };
