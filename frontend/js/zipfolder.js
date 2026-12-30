// Packs a chosen folder into an uncompressed ZIP in the browser. The server checks it like any other upload.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const SKIP = /(^|\/)(\.git|\.gradle|\.idea|node_modules|build|__MACOSX|\.DS_Store)(\/|$)/;

// entries: [{ path, file }]
export async function zipFolder(entries, maxBytes) {
  const keep = entries.filter((e) => !SKIP.test(e.path));
  if (!keep.length) throw new Error('The folder has no files to upload');
  if (keep.length > 65000) throw new Error('The folder has too many files');
  if (keep.reduce((n, e) => n + e.file.size, 0) > maxBytes) throw new Error('The folder is larger than the upload limit');
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { path, file } of keep) {
    const data = new Uint8Array(await file.arrayBuffer());
    const name = enc.encode(path);
    const crc = crc32(data);
    const header = (size, fill) => { const b = new Uint8Array(size); fill(new DataView(b.buffer)); return b; };
    const common = (v, at) => { v.setUint16(at, 20, true); v.setUint16(at + 2, 0x800, true); v.setUint32(at + 6, 0x00210000, true); v.setUint32(at + 10, crc, true); v.setUint32(at + 14, data.length, true); v.setUint32(at + 18, data.length, true); v.setUint16(at + 22, name.length, true); };
    const local = header(30, (v) => { v.setUint32(0, 0x04034b50, true); common(v, 4); });
    const dir = header(46, (v) => { v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); common(v, 6); v.setUint32(42, offset, true); });
    parts.push(local, name, data);
    central.push(dir, name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = new Uint8Array(22);
  const v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true); v.setUint16(8, keep.length, true); v.setUint16(10, keep.length, true); v.setUint32(12, size, true); v.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

// Files from a drag and drop, including folders.
export async function fromDrop(items) {
  const out = [];
  const walk = async (entry, prefix) => {
    if (entry.isFile) out.push({ path: prefix + entry.name, file: await new Promise((ok, no) => entry.file(ok, no)) });
    else {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
        if (!batch.length) break;
        for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
      }
    }
  };
  const roots = [...items].map((i) => i.webkitGetAsEntry()).filter(Boolean);
  for (const r of roots) await walk(r, '');
  return { entries: out, folder: roots.length === 1 && roots[0].isDirectory ? roots[0].name : null };
}
