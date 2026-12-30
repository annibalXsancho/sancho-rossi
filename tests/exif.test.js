import { test, eq, ok, near } from "./harness.js";
import { readExif, noGpsReason, writeExif, withExif } from "../js/exif.js";

// JPEG minimal avec un bloc EXIF : IFD0 → pointeur GPS → latitude et longitude.
function jpeg({ le = true, latRef = "N", lonRef = "E", lat = [45, 55, 2532], lon = [6, 52, 990], gps = true } = {}) {
  const tiff = new DataView(new ArrayBuffer(160));
  const u16 = (o, v) => tiff.setUint16(o, v, le);
  const u32 = (o, v) => tiff.setUint32(o, v, le);
  const entry = (o, tag, type, count, value) => { u16(o, tag); u16(o + 2, type); u32(o + 4, count); if (typeof value === "string") tiff.setUint8(o + 8, value.charCodeAt(0)); else u32(o + 8, value); };
  tiff.setUint16(0, le ? 0x4949 : 0x4d4d); u16(2, 42); u32(4, 8);
  u16(8, 1); entry(10, gps ? 0x8825 : 0x010f, 4, 1, 26);
  u16(26, 4);
  entry(28, 1, 2, 2, latRef); entry(40, 2, 5, 3, 80); entry(52, 3, 2, 2, lonRef); entry(64, 4, 5, 3, 104);
  [lat, lon].forEach((dms, k) => dms.forEach((v, i) => { u32(80 + k * 24 + i * 8, v); u32(84 + k * 24 + i * 8, i === 2 ? 100 : 1); }));
  const head = [0xff, 0xd8, 0xff, 0xe1, 0, 168, 0x45, 0x78, 0x69, 0x66, 0, 0];
  return new Uint8Array([...head, ...new Uint8Array(tiff.buffer), 0xff, 0xd9]).buffer;
}

test("EXIF : position lue en petit et grand boutien", () => {
  for (const le of [true, false]) {
    const { gps } = readExif(jpeg({ le }));
    near(gps.lat, 45.9237, 1e-4);
    near(gps.lon, 6.8694, 1e-4);
  }
});

test("EXIF : hémisphères sud et ouest négatifs", () => {
  const { gps } = readExif(jpeg({ latRef: "S", lonRef: "W" }));
  ok(gps.lat < 0 && gps.lon < 0);
});

test("EXIF : pas de position, et pourquoi", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0]).buffer;
  ok(noGpsReason(readExif(png)).includes("Format"));
  ok(noGpsReason(readExif(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer)).includes("prise de vue"));
  const noGps = readExif(jpeg({ gps: false }));
  eq([noGps.exif, noGps.gps], [true, null]);
  eq(readExif(jpeg({ lat: [0, 0, 0], lon: [0, 0, 0] })).gps, null);
  eq(readExif(jpeg().slice(0, 40)).gps, null); // tronqué : aucune erreur levée
  eq(readExif(new ArrayBuffer(0)).jpeg, false);
});

const pixels = [0xff, 0xda, ...Array(30).fill(7), 0xff, 0xd9];
const jfif = [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 72, 0, 72, 0, 0];
const file = (...parts) => new Blob([Uint8Array.from([0xff, 0xd8, ...parts.flat()])]);
const read = async (blob) => readExif(await blob.arrayBuffer());

test("EXIF : une image sauvegardée garde position, altitude, date et nom", async () => {
  for (const gps of [{ lat: 46.0072113, lon: 8.3326498, alt: 1312 }, { lat: -0.0000004, lon: -179.9999999, alt: -12 }, { lat: 45, lon: 6, alt: null }]) {
    const out = await read(await withExif(file(jfif, pixels), { gps, date: "2026-08-12T14:05", name: "Refuge de l’Étendard" }));
    near(out.gps.lat, gps.lat, 1e-9);
    near(out.gps.lon, gps.lon, 1e-9);
    eq([out.gps.alt, out.date, out.name], [gps.alt, "2026-08-12T14:05", "Refuge de l’Étendard"]);
  }
  const plan = await read(await withExif(file(jfif, pixels), { name: "A" }));
  eq([plan.gps, plan.date, plan.name], [null, null, "A"]);
});

test("EXIF : les pixels ne bougent pas, un ancien bloc est remplacé", async () => {
  const info = { gps: { lat: 46, lon: 8, alt: null }, date: null };
  const safari = [...writeExif({ name: "bloc du navigateur" })];
  for (const blob of [file(pixels), file(jfif, pixels), file(jfif, safari, pixels)]) {
    const once = await withExif(blob, info), twice = await withExif(once, info);
    eq((await read(once)).name, null);
    eq(once.size, twice.size);
    const bytes = [...new Uint8Array(await once.arrayBuffer())];
    eq(bytes.slice(-pixels.length), pixels);
    eq(bytes.length, 2 + (blob.size > pixels.length + 2 ? jfif.length : 0) + writeExif(info).length + pixels.length);
  }
  eq((await withExif(new Blob(["png"]), info)).size, 3); // pas un JPEG : inchangé
});
