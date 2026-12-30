// Sancho Rossi — photos, plans et traces dans le coffre, un fichier chacun (files.js).
//
// Tourne à part, après la synchro : un envoi lent ne retient pas le reste. Un fichier après
// l'autre, repris là où ça s'est arrêté ; rien pendant une navigation (batterie, réseau), rien
// vers un dépôt public (les photos portent leur position). Quoi échanger : planFiles
// (syncmerge.js). `media.json` = { deleted: { chemin: date } }, les images supprimées.
import { state } from "./state.js";
import { idbGet, idbDelete, putMeta, storageDegraded, reportWriteError } from "./storage.js";
import { gh, syncJson, isConflict, getSyncConfig, loadDeleted, saveDeleted, tombstone, scheduleSync, SyncAuthError } from "./sync.js";
import { planFiles, parsePath, mergeDeleted, canon } from "./syncmerge.js";
import { localFiles, readFile, writeFile, removeFile } from "./files.js";

const KNOWN = "sync:files";                      // le coffre à sa dernière lecture : [chemin, { sha, size }]
const markKey = (path) => `sync:mark:${path}`;   // dernier état commun d'une trace : { n, sha }
const PACE_MS = 800;                             // GitHub refuse plus de 80 écritures par minute
const RECEIVERS = 3;                             // réceptions simultanées

let running = null;
let again = false;
let complete = true;      // tout était échangé au dernier passage
let progress = null;      // { label, done, total }
let pausedUntil = 0;      // GitHub a demandé d'attendre
let refusals = 0;         // … combien de fois d'affilée
let vault = { repo: null, isPrivate: false };
let listing = null;       // { repo, etag, files } : une liste inchangée ne se retélécharge pas
const unreadable = new Set(); // empreintes : pas de nouvel essai avant le prochain lancement

// Réseau coupé ou attente demandée : inutile d'essayer le fichier suivant, ni avec un jeton refusé
// ou un téléphone plein. Un fichier abîmé, lui, n'empêche pas les autres.
class Halt extends Error {}
const isQuota = (err) => err?.name === "QuotaExceededError";
const stopsAll = (err) => err instanceof SyncAuthError || err instanceof Halt || isQuota(err);
const cut = (err) => { throw err instanceof SyncAuthError ? err : new Halt(err.message); };
const ask = (path, opts) => gh(path, opts).catch(cut);

const session = () => { try { return JSON.parse(localStorage.getItem("sr-nav") || "null"); } catch { return null; } };
const isTrack = (path) => path.endsWith(".gpx");
const urlOf = (path) => path.split("/").map(encodeURIComponent).join("/");
const timeFor = (bytes) => 20000 + bytes / 15; // jusqu'à 15 Ko/s : un réseau de vallée

// ---------- Coffre ----------
async function checkPrivate(repo) {
  if (vault.repo === repo) return vault.isPrivate;
  const res = await ask("", { retries: 0 });
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  vault = { repo, isPrivate: (await res.json()).private === true };
  return vault.isPrivate;
}

async function listVault(repo) {
  const known = listing?.repo === repo ? listing : null;
  const res = await ask("git/trees/HEAD?recursive=1", { retries: 0, headers: known ? { "If-None-Match": known.etag } : {} });
  if (known && res.status === 304) return new Map(known.files);
  listing = null;
  if (res.status === 404 || res.status === 409) return new Map(); // dépôt encore vide
  if (!res.ok) throw refused(res);
  const files = new Map((await res.json()).tree
    .filter((e) => e.type === "blob" && parsePath(e.path))
    .map((e) => [e.path, { sha: e.sha, size: e.size }]));
  const etag = res.headers.get("etag");
  if (etag) listing = { repo, etag, files: new Map(files) };
  return files;
}

// Refus de GitHub. « Trop de requêtes » : on reprend de soi-même après l'attente demandée, sinon
// une minute, doublée à chaque nouveau refus.
function refused(res) {
  if (res.status === 403 || res.status === 429) {
    const h = res.headers;
    const reset = h.get("x-ratelimit-remaining") === "0" ? Number(h.get("x-ratelimit-reset")) * 1000 - Date.now() : 0;
    const wait = Math.max(60000 * 2 ** Math.min(refusals++, 6), Number(h.get("retry-after")) * 1000 || 0, reset || 0);
    pausedUntil = Date.now() + wait;
    setTimeout(scheduleSync, wait);
    return new Halt(`GitHub ${res.status}`);
  }
  const err = new Error(`GitHub ${res.status}`);
  err.status = res.status;
  return err;
}

const base64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result.slice(r.result.indexOf(",") + 1));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

let lastWrite = 0;
async function pace() {
  const wait = lastWrite + PACE_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastWrite = Date.now();
}

async function upload(path, blob, sha) {
  const body = JSON.stringify({ message: `sync : ${path}`, content: await base64(blob), sha });
  await pace();
  const res = await ask(`contents/${urlOf(path)}`, { method: "PUT", body, retries: 0, timeout: timeFor(blob.size) });
  if (!res.ok) throw refused(res);
  refusals = 0;
  return (await res.json()).content.sha;
}

async function erase(path, sha) {
  await pace();
  const body = JSON.stringify({ message: `sync : suppression ${path}`, sha });
  const res = await ask(`contents/${urlOf(path)}`, { method: "DELETE", body });
  if (!res.ok && res.status !== 404) throw refused(res);
}

async function download({ sha, size }) {
  const res = await ask(`git/blobs/${sha}`, { headers: { Accept: "application/vnd.github.raw+json" }, retries: 1, timeout: timeFor(size) });
  if (!res.ok) throw refused(res);
  const file = await res.blob().catch(cut);
  if (file.size !== size) throw new Halt("réception coupée");
  return file;
}

// ---------- Échange ----------
// Ce qui reste à échanger, d'après `there`, le contenu du coffre.
async function survey(there) {
  const gone = loadDeleted("outings");
  const here = await localFiles(Object.keys(gone));
  const marks = new Map();
  for (const path of new Set([...here.keys(), ...there.keys()])) {
    if (isTrack(path)) marks.set(path, await idbGet("meta", markKey(path)));
  }
  const plan = planFiles(here, there, {
    marks, gone,
    deleted: loadDeleted("media"),
    outings: new Set(state.outings.map((o) => o.id)),
    skip: session()?.outingId,
  });
  return { here, plan };
}

async function pass() {
  const { repo, configured } = getSyncConfig();
  let stop = false, failures = 0;
  const halted = () => stop || !navigator.onLine || !!session() || Date.now() < pausedUntil || getSyncConfig().repo !== repo;
  if (configured && session()) return true; // la fin de la navigation relance une synchro
  if (!configured || storageDegraded() || halted() || !(await checkPrivate(repo))) return false;

  // La liste d'abord, les suppressions ensuite : elles sont ainsi au moins aussi récentes, et
  // empêchent de renvoyer une image qu'un autre appareil vient de supprimer.
  const there = await listVault(repo);
  await syncJson("media.json", "sync : images supprimées", (remote) => {
    const merged = mergeDeleted(loadDeleted("media"), remote?.deleted);
    saveDeleted("media", merged);
    return canon(merged) === canon(remote?.deleted || {}) ? null : { deleted: merged };
  });
  const { plan } = await survey(there);

  // Les écrans concernés se redessinent au fil de l'eau, sans le faire à chaque image.
  const changed = new Set();
  let told = Date.now();
  const tell = (now) => {
    if (!changed.size || (!now && Date.now() - told < 3000)) return;
    window.dispatchEvent(new CustomEvent("sr-files-changed", { detail: [...changed] }));
    changed.clear();
    told = Date.now();
  };

  const each = (label, list, job, workers = 1) => {
    let next = 0, done = 0;
    const work = async () => {
      while (next < list.length && !halted()) {
        const path = list[next++];
        progress = { label, done, total: list.length };
        renderFilesStatus();
        try {
          await job(path);
        } catch (err) {
          console.warn(`${label} : ${path}`, err);
          failures++;
          if (isConflict(err)) again = true; // écrit entre-temps par un autre appareil : on relit
          if (isQuota(err)) reportWriteError(err);
          if (stopsAll(err)) stop = true;
        }
        done++;
      }
    };
    return Promise.all(Array.from({ length: workers }, work));
  };

  try {
    for (const path of plan.dropHere) { await removeFile(path); changed.add(path); }
    tell(true);
    await each("suppression", plan.dropThere, async (path) => {
      await erase(path, there.get(path).sha);
      there.delete(path);
      if (isTrack(path)) await idbDelete("meta", markKey(path));
    });
    await each("envoi", plan.send, async (path) => {
      const file = await readFile(path);
      if (!file) return; // supprimé entre-temps
      const sha = await upload(path, file.blob, there.get(path)?.sha);
      there.set(path, { sha, size: file.blob.size });
      if (isTrack(path)) await putMeta(markKey(path), { n: file.n, sha });
    });
    await each("réception", plan.receive.filter((path) => !unreadable.has(there.get(path).sha)), async (path) => {
      const entry = there.get(path), { oid } = parsePath(path);
      const file = await download(entry);
      // Supprimé pendant la réception.
      if (path in loadDeleted("media") || (oid && !state.outings.some((o) => o.id === oid))) return;
      let n;
      try {
        n = await writeFile(path, file);
      } catch (err) {
        if (!isQuota(err)) unreadable.add(entry.sha);
        throw err;
      }
      if (isTrack(path)) await putMeta(markKey(path), { n, sha: entry.sha });
      changed.add(path);
      tell();
    }, RECEIVERS);
  } finally {
    tell(true);
    await putMeta(KNOWN, [...there]).catch(() => {});
  }
  return !failures && !halted();
}

/** Un passage complet. Vrai si tout est échangé. */
export function syncFiles() {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      let left = 3;
      do { again = false; complete = await pass(); } while (again && --left);
    } catch (err) {
      complete = false;
      if (!(err instanceof SyncAuthError)) console.warn("Photos, plans et traces :", err);
    } finally {
      running = progress = null;
      renderFilesStatus();
    }
    return complete;
  })();
  return running;
}

/** Fin de l'échange en cours, ou résultat du dernier. */
export const filesDone = () => running || Promise.resolve(complete);

/** Suppression voulue d'une image : ici tout de suite, dans le coffre et ailleurs à la synchro. */
export async function dropFile(path) {
  tombstone("media", path);
  await removeFile(path);
  scheduleSync();
}

// ---------- Réglages ----------
let turn = 0;
export async function renderFilesStatus() {
  const el = document.getElementById("sync-files");
  if (!el || state.view !== "reglages") return;
  const mine = ++turn;
  const { repo, configured } = getSyncConfig();
  const isPublic = configured && vault.repo === repo && !vault.isPrivate;
  let text = "";
  if (isPublic) text = "non envoyés, dépôt public";
  else if (configured && progress) text = `${progress.label} ${progress.done + 1} sur ${progress.total}`;
  else if (configured) {
    const there = new Map(await idbGet("meta", KNOWN).catch(() => null) || []);
    const { here, plan: { send, receive } } = await survey(there);
    const waiting = new Set(send);
    const saved = [...here.keys()].filter((path) => there.has(path) && !waiting.has(path)).length;
    const bad = receive.filter((path) => unreadable.has(there.get(path).sha)).length;
    const coming = receive.length - bad;
    text = [
      send.length && `${send.length} à envoyer${session() ? " après la navigation" : ""}`,
      coming && `${coming} à recevoir`,
      !send.length && !coming && saved && `${saved} sauvegardé${saved > 1 ? "s" : ""}`,
      bad && `${bad} illisible${bad > 1 ? "s" : ""} dans le coffre`,
    ].filter(Boolean).join(", ");
  }
  if (mine !== turn) return; // un état plus récent est déjà affiché
  el.textContent = text ? `Photos, plans et traces : ${text}.` : "";
  el.classList.toggle("danger-text", isPublic);
}
