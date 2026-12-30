'use strict';
const crypto = require('node:crypto');

const N = 32768; const r = 8; const p = 1;
const derive = (pw, salt, n) => crypto.scryptSync(pw.normalize('NFKC'), salt, 64, { N: n, r, p, maxmem: 128 * n * r * 2 });

function hash(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${N}$${salt.toString('base64')}$${derive(pw, salt, N).toString('base64')}`;
}

const DUMMY = hash(crypto.randomBytes(16).toString('hex'));

// Always does the work, so a missing account takes as long as a wrong password.
function verify(pw, stored) {
  const [, n, salt, key] = (stored || DUMMY).split('$');
  const got = derive(pw, Buffer.from(salt, 'base64'), Number(n));
  return crypto.timingSafeEqual(got, Buffer.from(key, 'base64')) && !!stored;
}

const temporary = () => crypto.randomBytes(12).toString('base64url');

module.exports = { hash, verify, temporary };
