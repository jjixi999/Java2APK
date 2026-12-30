'use strict';
// SQLite adapter (Node's built-in driver) with versioned migrations. All SQL is parameterized.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { OWNER_EMAIL } = require('../config');

const DEFAULT_SETTINGS = {
  maxUploadMb: 100,
  maxEntries: 5000,
  maxUncompressedMb: 500,
  allowGradle: false,
  allowJava: true,
  allowHybrid: true,
  buildTimeoutSec: 600,
  buildMemoryMb: 2048,
  buildCpus: 2,
  buildDiskMb: 2048,
  maxActiveBuildsPerUser: 3,
  allowDelegatedAdmin: false,
};

const DIR = path.join(__dirname, 'migrations');

function migrate(db, file) {
  const version = () => db.prepare('PRAGMA user_version').get().user_version;
  const todo = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => ({ n: Number(f.split('_')[0]), f })).filter((m) => m.n > version());
  if (!todo.length) return;
  // A database with data gets a full copy before any change to it.
  const hasData = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='users'").get();
  if (hasData && file !== ':memory:') {
    const backup = `${file}.backup-v${version()}-${Date.now()}`;
    db.prepare('VACUUM INTO ?').run(backup);
    fs.chmodSync(backup, 0o600);
    console.log(`Database backed up to ${backup}`);
  }
  db.exec('PRAGMA foreign_keys=OFF');
  try {
    for (const m of todo) {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (version() < m.n) { // another process may have migrated while we waited for the lock
          db.exec(fs.readFileSync(path.join(DIR, m.f), 'utf8'));
          if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error(`Migration ${m.f} left broken references`);
          db.exec(`PRAGMA user_version = ${m.n}`);
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
  } finally {
    db.exec('PRAGMA foreign_keys=ON');
  }
}

function open(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  migrate(db, file);
  // Exactly one owner, decided by server code.
  db.prepare("UPDATE users SET role = 'USER' WHERE role = 'OWNER' AND email <> ?").run(OWNER_EMAIL);
  db.prepare("UPDATE users SET role = 'OWNER', status = 'ACTIVE' WHERE email = ?").run(OWNER_EMAIL);
  const api = {
    get: (sql, ...p) => db.prepare(sql).get(...p),
    all: (sql, ...p) => db.prepare(sql).all(...p),
    run: (sql, ...p) => db.prepare(sql).run(...p),
    close: () => db.close(),
    settings() {
      const out = { ...DEFAULT_SETTINGS };
      for (const r of api.all('SELECT key, value FROM system_settings')) {
        if (r.key in out) out[r.key] = JSON.parse(r.value);
      }
      return out;
    },
    notify(userId, message) {
      api.run('INSERT INTO notifications (user_id, message) SELECT id, ? FROM users WHERE id = ? AND (notify = 1 OR ? LIKE \'Account%\')', message, userId, message);
    },
    audit(actorId, action, detail = '', ip = null) {
      api.run('INSERT INTO audit_logs (actor_id, action, detail, ip) VALUES (?,?,?,?)', actorId ?? null, action, String(detail).slice(0, 500), ip);
    },
  };
  return api;
}

module.exports = { open, DEFAULT_SETTINGS };
