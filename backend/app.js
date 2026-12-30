'use strict';
const express = require('express');
const helmet = require('helmet');
const path = require('node:path');
const { rateLimit } = require('express-rate-limit');
const { ZodError } = require('zod');
const { OAuth2Client } = require('google-auth-library');
const { sessions, guards, HttpError, isAdmin } = require('./middleware/auth');
const { createQueue } = require('./services/queue');

function googleVerifier(clientId) {
  const client = new OAuth2Client(clientId);
  // Checks signature, issuer, audience and expiry against Google's public keys.
  return async (idToken) => {
    if (!clientId) throw new Error('GOOGLE_CLIENT_ID is not configured');
    return (await client.verifyIdToken({ idToken, audience: clientId })).getPayload();
  };
}

// verifyGoogleToken is injectable for tests only; server.js never passes it.
function createApp({ cfg, db, verifyGoogleToken = googleVerifier(cfg.googleClientId), queue = createQueue(cfg) }) {
  const app = express();
  app.set('trust proxy', cfg.trustProxy);
  app.disable('x-powered-by');
  const g = 'https://accounts.google.com/gsi/';
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'", `${g}client`], styleSrc: ["'self'", `${g}style`],
        frameSrc: [g], connectSrc: ["'self'", g], imgSrc: ["'self'", 'data:', 'blob:'], fontSrc: ["'self'"], objectSrc: ["'none'"],
        baseUri: ["'none'"], formAction: ["'self'"], frameAncestors: ["'none'"],
        ...(cfg.production ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }, // needed by the Google popup
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    strictTransportSecurity: cfg.production,
  }));
  if (cfg.production) {
    app.use((req, res, next) => (req.secure ? next() : res.status(400).json({ error: 'HTTPS required' })));
  }
  // Liveness for monitors and Compose. Says nothing about users or data.
  app.get('/healthz', (_req, res) => { db.get('SELECT 1 AS ok'); res.json({ ok: true }); });
  app.use('/api', rateLimit({ windowMs: 60000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests' } }));
  // No CORS headers are sent (same-origin only); also refuse cross-origin writes outright.
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    if (!['GET', 'HEAD'].includes(req.method) && origin && origin !== cfg.origin) throw new HttpError(403, 'Cross-origin request refused');
    next();
  });
  app.use('/api', express.json({ limit: '20kb' }));

  const sess = sessions({ cfg, db });
  const ctx = { cfg, db, sess, guard: guards(sess, db), verifyGoogleToken, queue };
  app.use('/api/auth', require('./routes/auth')(ctx));
  app.use('/api', require('./routes/projects')(ctx));
  app.use('/api', require('./routes/admin')(ctx));
  app.use('/api', () => { throw new HttpError(404, 'Not found'); });

  const front = path.join(__dirname, '../frontend');
  // The admin page holds no data, but is still only served to the admin.
  app.use((req, res, next) => {
    let p;
    try { p = decodeURIComponent(req.path).toLowerCase(); } catch { return res.sendStatus(400); }
    if (!p.replace(/\/+$/, '').endsWith('admin.html')) return next();
    const s = sess.load(req);
    if (!s) return res.redirect('/login.html');
    if (!isAdmin(s.user, db.settings())) return res.status(403).send('Administrator access required');
    res.sendFile(path.join(front, 'admin.html'));
  });
  // Self-hosted icons (Lucide, ISC) and font (Inter, OFL): no third-party requests.
  const modules = path.join(__dirname, '../node_modules');
  app.use('/vendor/icons', express.static(path.join(modules, 'lucide-static/icons'), { extensions: false, maxAge: '7d' }));
  app.use('/vendor/inter', express.static(path.join(modules, '@fontsource-variable/inter/files'), { maxAge: '30d' }));
  app.use(express.static(front, { dotfiles: 'deny', index: 'index.html' }));

  app.use((err, req, res, _next) => {
    if (err instanceof ZodError) return res.status(400).json({ error: 'Invalid request' });
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    if (res.headersSent) return res.destroy();
    if (!req.complete) res.set('Connection', 'close');
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err instanceof HttpError ? err.message : 'Invalid request' });
  });
  return app;
}

module.exports = { createApp };
