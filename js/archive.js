// Sancho Rossi — « Mes données » : tout l'appareil dans un seul fichier, et retour. Archive ZIP :
//   donnees.json              itinéraires, sorties, repères, lieux, notes, favoris, contacts
//   photos/ plans/ sorties/   images JPEG et traces GPX, lisibles sans l'appli
// `donnees.json` porte la table { nom dans l'archive : chemin } (files.js). Restaurer complète
// l'appareil sans rien écraser. Les anciennes sauvegardes, un simple JSON, restent acceptées.
import { state, getTrail } from "./state.js";
import { saveTraces, storageDegraded, reportWriteError, loadMarks, putMark, loadOutings, putOuting, loadPlaces, putPlace } from "./storage.js";
import { loadFieldMarks } from "./fieldmarks.js";
import { loadFieldOutings } from "./outings.js";
import { loadSavedPlaces } from "./places.js";
import { saveContacts } from "./security.js";
import { touchMarks, touchOutings, touchPlaces, loadDeleted } from "./sync.js";
import { parsePath, restoredPath, joinNotes } from "./syncmerge.js";
import { localFiles, readFile, writeFile } from "./files.js";
import { zip, unzip } from "./zip.js";

const DATA = "donnees.json";

// Nom de fichier sans accent ni signe spécial : le même sur tous les ordinateurs.
const clean = (s, fallback) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^\w .,'()-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).replace(/[. ]+$/, "") || fallback;

// ---------- Sauvegarder ----------
/** Rend { blob, failed } : l'archive, et combien de fichiers étaient illisibles.
 *  `onStep(fait, total)` : avancement, fichier par fichier. */
export async function backup(onStep = () => {}) {
  // Une sauvegarde à trous passerait pour complète.
  if (storageDegraded()) throw new Error("données de l'appareil illisibles");
  let failed = 0;
  const used = new Set();
  const unique = (name, ext = "") => {
    for (let i = 1; ; i++) {
      const full = `${name}${i > 1 ? ` (${i})` : ""}${ext}`;
      if (!used.has(full.toLowerCase())) { used.add(full.toLowerCase()); return full; }
    }
  };
  const folders = new Map(); // un dossier par sortie, par itinéraire
  const folder = (key, name) => {
    if (!folders.has(key)) folders.set(key, unique(name));
    return folders.get(key);
  };
  const nameOf = (path, file) => {
    const at = parsePath(path);
    if (at.kind === "photo") return unique(`photos/${file.date ? file.date.replace("T", " ").replace(":", "h") : "sans date"}`, ".jpg");
    if (at.kind === "plan") {
      const dir = folder(`p:${at.trailId}`, `plans/${clean(getTrail(at.trailId)?.name, clean(at.trailId, "itineraire"))}`);
      return unique(`${dir}/${clean(file.name?.replace(/\.\w+$/, ""), "plan")}`, ".jpg");
    }
    const o = state.outings.find((x) => x.id === at.oid);
    const dir = folder(`s:${at.oid}`, `sorties/${clean(`${o?.date || ""} ${o?.plan?.name || getTrail(o?.trailId)?.name || "sortie"}`, "sortie")}`);
    return at.kind === "track" ? unique(`${dir}/trace`, ".gpx") : unique(`${dir}/photo`, ".jpg");
  };

  async function* contents() {
    const paths = [...(await localFiles()).keys()].sort();
    const files = {};
    for (const [i, path] of paths.entries()) {
      onStep(i + 1, paths.length);
      let file;
      try {
        file = await readFile(path);
        await file?.blob.slice(0, 1).arrayBuffer(); // image perdue par le téléphone
      } catch (err) {
        console.warn("Fichier non sauvegardé :", path, err);
        failed++;
        continue;
      }
      if (!file) continue; // supprimé entre-temps
      const name = nameOf(path, file);
      files[name] = path;
      yield { name, blob: file.blob };
    }
    yield { name: DATA, blob: new Blob([JSON.stringify({
      version: 2,
      exportedAt: new Date().toISOString(),
      favorites: [...state.favorites],
      notes: state.notes,
      gpx: state.imported,
      contacts: state.contacts,
      marks: await loadMarks(),
      outings: await loadOutings(),
      places: await loadPlaces(),
      files,
    })]) };
  }
  return { blob: await zip(contents()), failed };
}

// ---------- Restaurer ----------
/** Rend { failed, paths, trails } : fichiers illisibles, images et traces ajoutées, itinéraires ajoutés. */
export async function restore(file, onStep = () => {}) {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const entries = head[0] === 0x50 && head[1] === 0x4b ? await unzip(file) : []; // « PK »
  const main = entries.find((e) => !e.name.startsWith("__MACOSX/") && (e.name === DATA || e.name.endsWith(`/${DATA}`)));
  const text = entries.length && !main ? "" : await (main ? await main.read() : file).text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* pas du JSON */ }
  if (!Array.isArray(data?.gpx)) throw new Error("ce n'est pas une sauvegarde de l'appli");

  // Horodaté à la restauration : prime sur une suppression antérieure déjà synchronisée.
  const updatedAt = Date.now();
  const missing = (rows, here) => {
    const known = new Set(here.map((r) => r.id));
    return (Array.isArray(rows) ? rows : []).filter((r) => r?.id != null && !known.has(r.id)).map((r) => ({ ...r, updatedAt }));
  };

  const trails = missing(data.gpx, state.imported);
  state.imported.push(...trails);
  if (trails.length) await saveTraces(state.imported);
  (data.favorites || []).forEach((id) => state.favorites.add(id));
  for (const [id, text] of Object.entries(data.notes || {})) state.notes[id] = state.notes[id] ? joinNotes(state.notes[id], text) : text;
  const contacts = new Set(state.contacts.map((c) => c.id));
  state.contacts.push(...(data.contacts || []).filter((c) => !contacts.has(c.id)));
  localStorage.setItem("sr-favorites", JSON.stringify([...state.favorites]));
  localStorage.setItem("sr-notes", JSON.stringify(state.notes));
  saveContacts();

  for (const [rows, load, put, reload, touch] of [
    [data.marks, loadMarks, putMark, loadFieldMarks, touchMarks],
    [data.outings, loadOutings, putOuting, loadFieldOutings, touchOutings],
    [data.places, loadPlaces, putPlace, loadSavedPlaces, touchPlaces],
  ]) {
    const added = missing(rows, await load());
    for (const r of added) await put(r);
    if (added.length) { await reload(); touch(); }
  }

  // Images et traces. Une trace déjà là est complétée ; une image supprimée revient sous un
  // autre nom, sa suppression valant pour l'ancien.
  const here = await localFiles();
  const deleted = loadDeleted("media");
  const byName = new Map(entries.map((e) => [e.name, e]));
  const root = main ? main.name.slice(0, -DATA.length) : "";
  const files = Object.entries(data.files || {});
  const paths = [];
  let failed = 0;
  for (const [i, [name, wanted]] of files.entries()) {
    onStep(i + 1, files.length);
    const at = parsePath(String(wanted));
    if (!at) continue;
    const path = restoredPath(wanted, deleted);
    if (here.has(path) && at.kind !== "track") continue;
    try {
      await writeFile(path, await byName.get(root + name).read());
      paths.push(path);
    } catch (err) {
      console.warn("Fichier non restauré :", name, err);
      failed++;
      if (err?.name === "QuotaExceededError") { // plus de place : le reste ne passera pas non plus
        reportWriteError(err);
        failed = files.length - paths.length;
        break;
      }
    }
  }
  return { failed, paths, trails };
}
