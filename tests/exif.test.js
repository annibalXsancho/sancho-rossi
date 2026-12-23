import { test, eq, ok, near } from "./harness.js";
import { readExif, noGpsReason } from "../js/exif.js";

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
