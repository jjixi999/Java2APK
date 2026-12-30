'use strict';
const { load } = require('./config');
const { open } = require('./database/db');
const { createApp } = require('./app');

const cfg = load();
const db = open(cfg.dbFile);
const server = createApp({ cfg, db }).listen(cfg.port, () => console.log(`Java2APK listening on ${cfg.origin} (port ${cfg.port})`));
server.requestTimeout = 15 * 60000;
if (!cfg.googleClientId) console.warn('GOOGLE_CLIENT_ID is not set: nobody can sign in until it is (see README).');
