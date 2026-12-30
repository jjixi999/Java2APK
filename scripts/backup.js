'use strict';
// Consistent backup of the database and files:  npm run backup -- /path/to/backup-folder
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { load } = require('../backend/config');

const cfg = load();
const target = process.argv[2];
if (!target) { console.error('Usage: npm run backup -- <folder>'); process.exit(1); }
const out = path.resolve(target, `java2apk-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.mkdirSync(out, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(cfg.dbFile);
db.exec('PRAGMA busy_timeout=10000');
db.prepare('VACUUM INTO ?').run(path.join(out, 'java2apk.db'));
db.close();
for (const d of ['uploads', 'apks', 'keys', 'icons']) fs.cpSync(path.join(cfg.storage, d), path.join(out, d), { recursive: true });
console.log(`Backup written to ${out}\nIt holds signing keys: store it somewhere private, and keep KEYSTORE_PASSWORD separately.`);
