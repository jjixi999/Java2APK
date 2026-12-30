'use strict';
// The database is the source of truth for jobs. Redis + BullMQ, when configured, only deliver build ids
// to workers; without REDIS_URL the workers poll the database.
const NAME = 'java2apk-builds';

function connection(url) {
  const u = new URL(url);
  return { host: u.hostname, port: Number(u.port || 6379), username: u.username || undefined, password: decodeURIComponent(u.password) || undefined,
    db: Number(u.pathname.slice(1) || 0), ...(u.protocol === 'rediss:' ? { tls: {} } : {}) };
}

function createQueue(cfg) {
  if (!cfg.redisUrl) return { add: async () => {}, close: async () => {} };
  const { Queue } = require('bullmq');
  const queue = new Queue(NAME, { connection: { ...connection(cfg.redisUrl), maxRetriesPerRequest: 1, enableOfflineQueue: false } });
  queue.on('error', (e) => console.error('Queue:', e.message));
  return {
    // A lost message is harmless: the worker's sweep re-adds anything still QUEUED.
    add: (buildId) => queue.add('build', { buildId }, { jobId: `build-${buildId}`, removeOnComplete: true, removeOnFail: true })
      .catch((e) => console.error('Queue unavailable:', e.message)),
    close: () => queue.close(),
  };
}

module.exports = { createQueue, connection, NAME };
