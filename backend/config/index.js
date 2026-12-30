'use strict';
const path = require('node:path');
const fs = require('node:fs');

// The one and only owner. Deliberately NOT configurable from the database,
// or the API: only whoever runs the server can set it.
// Set OWNER_EMAIL in .env to your own address. Production refuses to start without it.
const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'owner@example.com').trim().toLowerCase();

function load(overrides = {}) {
  const env = { ...process.env, ...overrides };
  const production = env.NODE_ENV === 'production';
  const storage = path.resolve(env.STORAGE_DIR || path.join(__dirname, '../../storage'));
  const cfg = {
    production,
    port: Number(env.PORT || 3000),
    origin: (env.APP_ORIGIN || 'http://localhost:3000').replace(/\/$/, ''),
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    storage,
    dbFile: env.DB_FILE || path.join(storage, 'java2apk.db'),
    sessionTtlMs: Number(env.SESSION_TTL_MINUTES || 480) * 60000,
    sessionIdleMs: Number(env.SESSION_IDLE_MINUTES || 60) * 60000,
    trustProxy: Number(env.TRUST_PROXY || 0),
    buildIsolation: env.BUILD_ISOLATION || 'docker',
    builderImage: env.BUILDER_IMAGE || 'java2apk-builder',
    keystorePassword: env.KEYSTORE_PASSWORD || '',
    clamscan: env.CLAMSCAN_PATH || '',
    redisUrl: env.REDIS_URL || '',
    // Docker network for Gradle builds only. 'none' means dependencies cannot be downloaded.
    gradleNetwork: env.GRADLE_NETWORK || 'none',
    gradleImage: env.GRADLE_BUILDER_IMAGE || 'java2apk-gradle-builder',
  };
  if (cfg.production && OWNER_EMAIL === 'owner@example.com') throw new Error('Set OWNER_EMAIL to your own address');
  if (cfg.gradleNetwork === 'host') throw new Error('GRADLE_NETWORK must not be host');
  if (production) {
    if (!cfg.origin.startsWith('https://')) throw new Error('APP_ORIGIN must be https:// in production');
    if (cfg.buildIsolation !== 'docker') throw new Error('BUILD_ISOLATION must be docker in production');
  }
  for (const d of ['uploads', 'apks', 'work', 'keys', 'icons']) {
    fs.mkdirSync(path.join(storage, d), { recursive: true, mode: 0o700 });
  }
  return cfg;
}

module.exports = { load, OWNER_EMAIL };
