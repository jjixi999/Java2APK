'use strict';
// Provision or reset the owner's password from the server's own console:  npm run owner-password
const readline = require('node:readline');
const { load, OWNER_EMAIL } = require('../backend/config');
const { open } = require('../backend/database/db');
const password = require('../backend/services/password');

const ask = (q) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
  process.stdout.write(q);
  if (process.stdin.isTTY) rl._writeToOutput = () => {}; // do not echo
  rl.question('', (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
});

(async () => {
  const pw = await ask(`New password for ${OWNER_EMAIL} (12+ characters): `);
  if (pw.length < 12 || pw.length > 128) throw new Error('Password must be 12 to 128 characters');
  const db = open(load().dbFile);
  if (!db.get('SELECT 1 AS ok FROM users WHERE email = ?', OWNER_EMAIL)) db.run("INSERT INTO users (email, status, role) VALUES (?,'ACTIVE','OWNER')", OWNER_EMAIL);
  db.run('UPDATE users SET password_hash = ?, must_change_password = 0, failed_logins = 0, locked_until = 0 WHERE email = ?', password.hash(pw), OWNER_EMAIL);
  db.run('DELETE FROM user_sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)', OWNER_EMAIL);
  db.audit(null, 'OWNER_PASSWORD_SET', 'server console');
  console.log('Owner password set.');
  db.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
