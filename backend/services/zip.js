'use strict';
// Defensive ZIP inspection and extraction, shared by the web server (inspect) and the builder (extract).
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const yauzl = require('yauzl');

class ZipError extends Error {}

const DEFAULT_LIMITS = { maxEntries: 5000, maxUncompressed: 500 * 1024 * 1024, maxRatio: 150 };

function checkName(name) {
  if (name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new ZipError('Archive contains an unsafe path');
  if (name.split('/').some((s) => s === '..' || s === '.')) throw new ZipError('Archive contains a path traversal entry');
  if (name.length > 400) throw new ZipError('Archive contains an over-long path');
}

function walk(file, limits, onEntry) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  return new Promise((resolve, reject) => {
    const head = Buffer.alloc(4);
    const fd = fs.openSync(file, 'r');
    fs.readSync(fd, head, 0, 4, 0);
    fs.closeSync(fd);
    if (head.readUInt32LE(0) !== 0x04034b50) return reject(new ZipError('File is not a ZIP archive'));
    yauzl.open(file, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (err, zip) => {
      if (err) return reject(new ZipError('ZIP archive is corrupt or unsupported'));
      let count = 0;
      let total = 0;
      const seen = new Set();
      const fail = (e) => { zip.close(); reject(e instanceof ZipError ? e : new ZipError('ZIP archive is corrupt or unsafe')); };
      zip.on('error', fail);
      zip.on('end', resolve);
      zip.on('entry', async (entry) => {
        try {
          const name = entry.fileName;
          checkName(name);
          if (++count > lim.maxEntries) throw new ZipError('Archive has too many entries');
          const type = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (type && type !== 0o100000 && type !== 0o040000) throw new ZipError('Archive contains a symbolic link or special file');
          if (entry.generalPurposeBitFlag & 1) throw new ZipError('Encrypted archives are not accepted');
          if (seen.has(name.toLowerCase())) throw new ZipError('Archive contains duplicate entries');
          seen.add(name.toLowerCase());
          total += entry.uncompressedSize;
          if (total > lim.maxUncompressed) throw new ZipError('Uncompressed size is too large');
          if (entry.uncompressedSize > 1024 * 1024 && entry.uncompressedSize / Math.max(entry.compressedSize, 1) > lim.maxRatio) {
            throw new ZipError('Suspicious compression ratio (possible ZIP bomb)');
          }
          await onEntry(zip, entry);
          zip.readEntry();
        } catch (e) { fail(e); }
      });
      zip.readEntry();
    });
  });
}

const openStream = (zip, entry) => new Promise((res, rej) => zip.openReadStream(entry, (e, s) => (e ? rej(e) : res(s))));

// Reads every byte, so lying headers are caught, but writes nothing.
async function inspect(file, limits) {
  const names = [];
  await walk(file, limits, async (zip, entry) => {
    if (entry.fileName.endsWith('/')) return;
    names.push(entry.fileName);
    const s = await openStream(zip, entry);
    for await (const chunk of s) void chunk;
  });
  if (!names.length) throw new ZipError('Archive is empty');
  return names;
}

async function extract(file, dest, limits) {
  const root = path.resolve(dest);
  await walk(file, limits, async (zip, entry) => {
    const target = path.resolve(root, entry.fileName);
    if (target !== root && !target.startsWith(root + path.sep)) throw new ZipError('Path traversal blocked');
    if (entry.fileName.endsWith('/')) { fs.mkdirSync(target, { recursive: true }); return; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const passthrough = new Transform({ transform(c, _e, cb) { cb(null, c); } });
    await pipeline(await openStream(zip, entry), passthrough, fs.createWriteStream(target, { flags: 'wx', mode: 0o600 }));
  });
}

// Text of selected small files, for project detection and review. Capped per file and in total.
async function readText(file, wanted, limits, { perFile = 256 * 1024, total = 6 * 1024 * 1024 } = {}) {
  const out = new Map();
  let used = 0;
  await walk(file, limits, async (zip, entry) => {
    const name = entry.fileName;
    if (name.endsWith('/') || !wanted(name) || entry.uncompressedSize > perFile || used + entry.uncompressedSize > total) return;
    const chunks = [];
    for await (const c of await openStream(zip, entry)) chunks.push(c);
    used += entry.uncompressedSize;
    out.set(name, Buffer.concat(chunks).toString('utf8'));
  });
  return out;
}

// If everything sits inside one top folder, treat that folder as the project root.
function commonRoot(names) {
  const first = names[0].split('/')[0] + '/';
  return names.every((n) => n.startsWith(first)) ? first : '';
}

function detectType(names) {
  const root = commonRoot(names);
  const rel = names.map((n) => n.slice(root.length)).filter((n) => !n.startsWith('__MACOSX/'));
  const has = (re) => rel.some((n) => re.test(n));
  if (has(/^(settings|build)\.gradle(\.kts)?$/)) return 'gradle';
  if (has(/^(www\/|assets\/www\/)?index\.html$/)) return 'hybrid';
  if (has(/\.java$/)) return 'java';
  throw new ZipError('No Gradle build file, index.html or .java sources were found at the project root');
}

module.exports = { inspect, extract, readText, detectType, commonRoot, ZipError };
