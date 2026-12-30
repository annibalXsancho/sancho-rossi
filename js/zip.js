// Sancho Rossi — archive ZIP, écrite sans compression (les photos le sont déjà) et lue morceau
// par morceau : une grosse sauvegarde ne passe jamais entière en mémoire. Module pur.
const CRC = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});
export function crc32(bytes) {
  let c = ~0;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

// Champs successifs [taille en octets, valeur], petit boutien.
function fields(...list) {
  const v = new DataView(new ArrayBuffer(list.reduce((n, [size]) => n + size, 0)));
  let at = 0;
  for (const [size, value] of list) {
    if (size === 2) v.setUint16(at, value, true);
    else v.setUint32(at, value, true);
    at += size;
  }
  return new Uint8Array(v.buffer);
}

const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50;

/** `files` : suite (éventuellement asynchrone) de { name, blob, date }. */
export async function zip(files) {
  const parts = [], directory = [];
  let at = 0, count = 0;
  for await (const { name, blob, date = new Date() } of files) {
    const path = new TextEncoder().encode(name);
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    const day = (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    // Version 2.0, noms en UTF-8, sans compression.
    const common = fields([2, 20], [2, 0x800], [2, 0], [2, time], [2, day], [4, crc],
      [4, blob.size], [4, blob.size], [2, path.length], [2, 0]);
    parts.push(fields([4, LOCAL]), common, path, blob);
    directory.push(fields([4, CENTRAL], [2, 20]), common, fields([2, 0], [2, 0], [2, 0], [4, 0], [4, at]), path);
    at += 30 + path.length + blob.size;
    count++;
    if (at > 0xffffffff || count > 0xffff) throw new Error("sauvegarde trop volumineuse pour un seul fichier");
  }
  const size = directory.reduce((n, p) => n + p.length, 0);
  const end = fields([4, END], [2, 0], [2, 0], [2, count], [2, count], [4, size], [4, at], [2, 0]);
  return new Blob([...parts, ...directory, end], { type: "application/zip" });
}

/** Contenu d'une archive : [{ name, read() → Blob }]. Accepte aussi une archive recompressée. */
export async function unzip(blob) {
  const tail = new DataView(await blob.slice(Math.max(0, blob.size - 65557)).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== END) end--;
  if (end < 0) throw new Error("archive incomplète");
  const count = tail.getUint16(end + 10, true);
  const start = tail.getUint32(end + 16, true);
  const dir = new DataView(await blob.slice(start, start + tail.getUint32(end + 12, true)).arrayBuffer());
  const out = [];
  for (let i = 0, at = 0; i < count; i++) {
    if (dir.getUint32(at, true) !== CENTRAL) throw new Error("archive abîmée");
    const method = dir.getUint16(at + 10, true), size = dir.getUint32(at + 20, true);
    const length = dir.getUint16(at + 28, true), offset = dir.getUint32(at + 42, true);
    out.push({
      name: new TextDecoder().decode(new Uint8Array(dir.buffer, at + 46, length)),
      read: () => extract(blob, offset, size, method),
    });
    at += 46 + length + dir.getUint16(at + 30, true) + dir.getUint16(at + 32, true);
  }
  return out;
}

async function extract(blob, offset, size, method) {
  const head = new DataView(await blob.slice(offset, offset + 30).arrayBuffer());
  const start = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = blob.slice(start, start + size);
  if (method === 0) return new Blob([await data.arrayBuffer()]);
  if (method === 8) return new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
  throw new Error("compression inconnue");
}
