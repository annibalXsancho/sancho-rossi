// Sancho Rossi — photos, plans et traces de l'appareil, vus comme des fichiers ordinaires : JPEG
// daté et situé (EXIF), GPX. Même chemin dans le coffre (syncfiles.js) et dans la sauvegarde
// (archive.js), cf. syncmerge.js :
//   photos/<id>.jpg                 photo placée sur la carte
//   plans/<itinéraire>/<id>.jpg     plan d'un itinéraire
//   outings/<sortie>/<id>.jpg       photo d'une sortie
//   outings/<sortie>/track.gpx      trace parcourue
import { state } from "./state.js";
import { idbGet, idbGetAllKeys, idbDelete, putMeta } from "./storage.js";
import { loadPoints, putPoints, countPoints, delPoints, photoKeys, getPhoto, putPhoto, delPhoto } from "./recstore.js";
import { readExif, withExif } from "./exif.js";
import { buildRecordedGPX, readRecordedGPX } from "./gpx.js";
import { segmentsOf } from "./rectrace.js";
import { fitSize } from "./sortie.js";
import { parsePath, photoPath, planPath, shotPath, trackPath } from "./syncmerge.js";

// Clés des images dans le magasin « meta » : { blob, thumb, date, lat, lon, alt } ou { …, name }.
export const PHOTO = "media:photo:";
export const PLAN = "media:plan:";
const THUMB_PX = 160;

const keyOf = (at) => (at.kind === "photo" ? PHOTO + at.id : `${PLAN}${at.trailId}:${at.id}`);

/** Chemin d'une image d'après sa clé. */
export function pathOf(key) {
  if (key.startsWith(PHOTO)) return photoPath(key.slice(PHOTO.length));
  const cut = key.lastIndexOf(":");
  return planPath(key.slice(PLAN.length, cut), key.slice(cut + 1));
}

// ---------- Réduction ----------
export async function shrink(bitmap, max) {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = fitSize(bitmap.width, bitmap.height, max).map((v) => Math.max(1, v));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; // un PNG transparent deviendrait noir en JPEG
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("conversion"))), "image/jpeg", 0.82));
}

/** Image réduite à `max` pixels, et sa vignette. */
export async function prepareImage(file, max) {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    return { blob: max ? await shrink(bitmap, max) : file, thumb: await shrink(bitmap, THUMB_PX) };
  } finally {
    bitmap.close();
  }
}

// ---------- Inventaire ----------
/** Map chemin → nombre de points (1 pour une image). `gone` : sorties supprimées, à nettoyer. */
export async function localFiles(gone = []) {
  const out = new Map();
  for (const key of await idbGetAllKeys("meta")) if (/^media:(photo|plan):/.test(key)) out.set(pathOf(key), 1);
  for (const [oid, id] of await photoKeys()) out.set(shotPath(oid, id), 1);
  for (const oid of new Set([...state.outings.map((o) => o.id), ...gone])) {
    const n = await countPoints(oid);
    if (n) out.set(trackPath(oid), n);
  }
  return out;
}

// ---------- Lecture, écriture, suppression ----------
/** { blob, n, name, date }, ou null si l'élément n'existe plus. */
export async function readFile(path) {
  const at = parsePath(path);
  if (at.kind === "track") {
    const points = await loadPoints(at.oid);
    const name = state.outings.find((o) => o.id === at.oid)?.plan?.name || "Sortie";
    return points.length ? { n: points.length, blob: new Blob([buildRecordedGPX(name, segmentsOf(points))], { type: "application/gpx+xml" }) } : null;
  }
  if (at.kind === "shot") {
    const p = await getPhoto(at.oid, at.id);
    return p ? { n: 1, blob: p.blob } : null;
  }
  const r = await idbGet("meta", keyOf(at));
  if (!r) return null;
  const info = at.kind === "photo" ? { date: r.date, gps: { lat: r.lat, lon: r.lon, alt: r.alt } } : { name: r.name };
  return { n: 1, name: r.name, date: r.date, blob: await withExif(r.blob, info) };
}

/** Range un fichier reçu. Rend son nombre de points (1 pour une image) ; lève s'il est illisible. */
export async function writeFile(path, file) {
  const at = parsePath(path);
  if (at.kind === "track") {
    const points = readRecordedGPX(await file.text()).map((p) => ({ ...p, oid: at.oid }));
    if (!points.length) throw new Error("trace vide ou illisible");
    await putPoints(points);
    return points.length;
  }
  const blob = new Blob([await file.arrayBuffer()], { type: "image/jpeg" });
  const { thumb } = await prepareImage(blob);
  if (at.kind === "shot") {
    await putPhoto({ oid: at.oid, id: at.id, ts: parseInt(at.id.split("-")[1], 36) || 0, blob });
    return 1;
  }
  const { gps, date, name } = readExif(await blob.slice(0, 128 * 1024).arrayBuffer());
  if (at.kind === "photo" && !gps) throw new Error("photo sans position");
  // Un plan est daté par son identifiant.
  await putMeta(keyOf(at), at.kind === "photo" ? { blob, thumb, date, ...gps }
    : { blob, thumb, name: name || "Plan", date: new Date(parseInt(at.id.slice(0, -4), 36) || 0).toISOString() });
  return 1;
}

export function removeFile(path) {
  const at = parsePath(path);
  if (at.kind === "track") return delPoints(at.oid);
  return at.kind === "shot" ? delPhoto(at.oid, at.id) : idbDelete("meta", keyOf(at));
}
