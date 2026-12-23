// Sancho Rossi — lecture EXIF minimale d'un JPEG : position GPS et date de prise de vue.
// Fonctions pures (tests/exif.test.js) : on leur donne le début du fichier.

/** @returns {{jpeg: boolean, exif: boolean, gps: {lat, lon, alt}|null, date: string|null}} */
export function readExif(buffer) {
  const v = new DataView(buffer);
  const out = { jpeg: v.byteLength > 3 && v.getUint16(0) === 0xffd8, exif: false, gps: null, date: null };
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
    const start = t.count > 4 ? u32(t.at) : t.at;
    let s = "";
    for (let i = 0; i < t.count; i++) {
      const c = v.getUint8(base + start + i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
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

/** Pourquoi la photo n'a pas de position, en clair. */
export function noGpsReason(info) {
  if (!info.jpeg) return "Ce format d'image ne porte pas de position lisible (capture d'écran, PNG, HEIC…).";
  if (!info.exif) return "Le fichier n'a plus aucune information de prise de vue : image retouchée ou reçue par messagerie.";
  return "L'appareil n'a pas enregistré la position, ou elle a été retirée au partage. Sur Android, choisir la photo depuis « Fichiers » plutôt que la galerie la conserve souvent.";
}
