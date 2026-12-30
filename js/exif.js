// Sancho Rossi — EXIF minimal d'un JPEG : position GPS, date de prise de vue, nom.
// Lecture : photo importée, ou image rendue par le coffre. Écriture : images sauvegardées, qui
// restent ainsi datées et situées dans n'importe quel logiciel. Tests : tests/exif.test.js.

/** @returns {{jpeg: boolean, exif: boolean, gps: {lat, lon, alt}|null, date: string|null, name: string|null}} */
export function readExif(buffer) {
  const v = new DataView(buffer);
  const out = { jpeg: v.byteLength > 3 && v.getUint16(0) === 0xffd8, exif: false, gps: null, date: null, name: null };
  if (!out.jpeg) return out;
  try {
    let at = 2;
    while (at + 4 <= v.byteLength) {
      const marker = v.getUint16(at);
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break; // début des pixels
      const size = v.getUint16(at + 2);
      // APP1 « Exif\0\0 » (un autre APP1 porte le XMP).
      if (marker === 0xffe1 && v.getUint32(at + 4) === 0x45786966 && v.getUint16(at + 8) === 0) {
        out.exif = true;
        readTiff(v, at + 10, out);
        break;
      }
      at += 2 + size;
    }
  } catch { /* fichier tronqué ou abîmé : on garde ce qui a été lu */ }
  return out;
}

function readTiff(v, base, out) {
  const le = v.getUint16(base) === 0x4949;
  const u16 = (o) => v.getUint16(base + o, le);
  const u32 = (o) => v.getUint32(base + o, le);
  const ifd = (offset) => {
    const tags = new Map();
    const n = u16(offset);
    for (let i = 0; i < n; i++) {
      const e = offset + 2 + i * 12;
      tags.set(u16(e), { type: u16(e + 2), count: u32(e + 4), at: e + 8 });
    }
    return tags;
  };
  const ascii = (t) => {
    if (!t) return "";
    const start = base + (t.count > 4 ? u32(t.at) : t.at);
    let end = start;
    while (end < start + t.count && v.getUint8(end)) end++;
    return new TextDecoder().decode(new Uint8Array(v.buffer, v.byteOffset + start, end - start));
  };
  const rationals = (t) => Array.from({ length: t.count }, (_, i) => {
    const o = u32(t.at) + i * 8;
    return u32(o) / u32(o + 4);
  });

  const main = ifd(u32(4));
  const sub = main.has(0x8769) ? ifd(u32(main.get(0x8769).at)) : new Map();
  const date = ascii(sub.get(0x9003)) || ascii(main.get(0x0132));
  const m = date.match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)/);
  if (m && m[1] !== "0000") out.date = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
  out.name = ascii(main.get(0x010e)) || null;

  if (!main.has(0x8825)) return;
  const g = ifd(u32(main.get(0x8825).at));
  if (!g.has(2) || !g.has(4)) return;
  const degrees = (t) => { const [d, min = 0, s = 0] = rationals(t); return d + min / 60 + s / 3600; };
  const lat = degrees(g.get(2)) * (ascii(g.get(1)) === "S" ? -1 : 1);
  const lon = degrees(g.get(4)) * (ascii(g.get(3)) === "W" ? -1 : 1);
  // 0,0 : valeur laissée par les outils qui « effacent » la position.
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (!lat && !lon)) return;
  let alt = null;
  if (g.has(6)) {
    const a = rationals(g.get(6))[0];
    if (Number.isFinite(a)) alt = Math.round(g.has(5) && v.getUint8(base + g.get(5).at) === 1 ? -a : a);
  }
  out.gps = { lat, lon, alt };
}

// ---------- Écriture ----------
const u16 = (n) => [(n >> 8) & 255, n & 255];
const u32 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const text = (s) => [2, [...new TextEncoder().encode(s), 0]];
const ratios = (...pairs) => [5, pairs.flatMap(([a, b]) => [...u32(a), ...u32(b)])];
const UNIT = { 1: 1, 2: 1, 5: 8 }; // octets par valeur : octet, texte, fraction

// Répertoire TIFF commençant à l'octet `at`. Entrée : [étiquette, type, octets], ou
// [étiquette, "ifd", entrées] pour un sous-répertoire. Au-delà de 4 octets, la valeur suit.
function directory(entries, at) {
  const head = u16(entries.length), data = [];
  const free = at + 2 + entries.length * 12 + 4;
  for (const [tag, type, value] of entries) {
    const sub = type === "ifd";
    head.push(...u16(tag), ...u16(sub ? 4 : type), ...u32(sub ? 1 : value.length / UNIT[type]));
    if (!sub && value.length <= 4) {
      head.push(...value, ...Array(4 - value.length).fill(0));
      continue;
    }
    head.push(...u32(free + data.length));
    data.push(...(sub ? directory(value, free + data.length) : value));
    if (data.length % 2) data.push(0);
  }
  return [...head, ...u32(0), ...data];
}

const dms = (v) => {
  const a = Math.abs(v), d = Math.floor(a), m = Math.floor((a - d) * 60);
  return ratios([d, 1], [m, 1], [Math.round(((a - d) * 60 - m) * 60e6), 1e6]);
};

/** Segment EXIF : `date` AAAA-MM-JJTHH:MM, `gps` { lat, lon, alt }, `name`. */
export function writeExif({ date, gps, name }) {
  const main = [];
  if (name) main.push([0x010e, ...text(name.slice(0, 200))]);
  if (date) main.push([0x8769, "ifd", [[0x9003, ...text(`${date.slice(0, 10).replaceAll("-", ":")} ${date.slice(11, 16)}:00`)]]]);
  if (gps) {
    const g = [[0, 1, [2, 3, 0, 0]],
      [1, ...text(gps.lat < 0 ? "S" : "N")], [2, ...dms(gps.lat)],
      [3, ...text(gps.lon < 0 ? "W" : "E")], [4, ...dms(gps.lon)]];
    if (gps.alt != null) g.push([5, 1, [gps.alt < 0 ? 1 : 0]], [6, ...ratios([Math.round(Math.abs(gps.alt)), 1])]);
    main.push([0x8825, "ifd", g]);
  }
  const tiff = [0x4d, 0x4d, 0, 42, ...u32(8), ...directory(main, 8)];
  return new Uint8Array([0xff, 0xe1, ...u16(tiff.length + 8), 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]);
}

/** Copie d'un JPEG portant ces informations, à la place de son éventuel bloc EXIF (Safari en met un). */
export async function withExif(blob, info) {
  const v = new DataView(await blob.slice(0, 128 * 1024).arrayBuffer());
  if (v.byteLength < 12 || v.getUint16(0) !== 0xffd8) return blob;
  const next = (at) => at + 2 + v.getUint16(at + 2);
  const start = v.getUint16(2) === 0xffe0 ? next(2) : 2; // l'en-tête JFIF reste devant
  const old = v.getUint16(start) === 0xffe1 && v.getUint32(start + 4) === 0x45786966;
  return new Blob([blob.slice(0, start), writeExif(info), blob.slice(old ? next(start) : start)], { type: "image/jpeg" });
}

/** Pourquoi la photo n'a pas de position, en clair. */
export function noGpsReason(info) {
  if (!info.jpeg) return "Format sans position lisible (PNG, HEIC…).";
  if (!info.exif) return "Aucune donnée de prise de vue dans le fichier.";
  return "Position absente du fichier.";
}
