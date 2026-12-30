// Sancho Rossi — synchronisation entre appareils (S-V2-SYNC)
//
// Un dépôt GitHub PRIVÉ sert de coffre JSON, lu/écrit via l'API Contents avec un jeton à
// portée restreinte collé dans Réglages sur chaque appareil (jamais dans le code, jamais
// committé, jamais inclus dans la sauvegarde de « Mes données »).
//
// Structure du coffre :
//   itineraries/<id>.json  — un fichier par tracé de state.imported (id encodé en URI).
//   deleted.json           — { trails: { id: date } } : suppressions d'itinéraires.
//   marks.json / outings.json / places.json — { updatedAt, <tableau>, deleted: { id: date } }.
//   prefs.json             — { updatedAt, favorites, notes, contacts, meta, deleted }.
//   photos/ plans/ outings/ media.json — images et traces, un fichier chacune (syncfiles.js).
//
// Règles (fonctions pures dans syncmerge.js) : fusion élément par élément, une suppression
// n'est appliquée que si elle est EXPLICITE, un itinéraire modifié des deux côtés laisse
// une copie de conflit. Une lecture distante ratée ou illisible interdit d'écrire ce
// fichier : on ne remplace jamais ce qu'on n'a pas lu.
import { state } from "./state.js";
import { fetchRetry } from "./net.js";
import { idbGet, idbDelete, putMeta, saveTraces, mergeStore, storageDegraded } from "./storage.js";
import { loadFieldMarks } from "./fieldmarks.js";
import { loadFieldOutings } from "./outings.js";
import { loadSavedPlaces } from "./places.js";
import { toast } from "./toast.js";
import { canon, mergeDeleted, mergeRows, mergePrefs, prefsEntries, reconcileTrail, isDeleted } from "./syncmerge.js";
import { syncFiles, filesDone, renderFilesStatus } from "./syncfiles.js";

const API = "https://api.github.com";
const CFG_REPO = "sr-sync-repo";
const CFG_TOKEN = "sr-sync-token";
const LAST_SYNC_KEY = "sr-sync-last";
const TOMBSTONES_KEY = "sr-sync-tombstones";
const DELETED_KEY = "sr-sync-deleted";          // { marks: {id: date}, outings, places, media }
const PREFS_META_KEY = "sr-sync-prefs-meta";    // { meta: {clé: date}, deleted: {clé: date} }
const PREFS_PUSHED = "sr-sync-prefs-pushed";    // dernière synchro réussie des préférences
const PREFS_TOUCHED = "sr-sync-prefs-touched";
const TOUCHED = (kind) => `sr-sync-${kind}-touched`;

export class SyncAuthError extends Error {}

// ---------- Configuration ----------
export function getSyncConfig() {
  const repo = localStorage.getItem(CFG_REPO) || "";
  const token = localStorage.getItem(CFG_TOKEN) || "";
  return { repo, token, configured: !!(repo && token) };
}

function setSyncConfig(repo, token) {
  localStorage.setItem(CFG_REPO, repo);
  localStorage.setItem(CFG_TOKEN, token);
}

// ---------- Marqueurs « à synchroniser » (appelés par les sites de mutation) ----------
const readJsonKey = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
};
const writeJsonKey = (key, value) => localStorage.setItem(key, JSON.stringify(value));

function touch(kind) {
  localStorage.setItem(TOUCHED(kind), String(Date.now()));
  scheduleSync();
}
export const touchMarks = () => touch("marks");
export const touchOutings = () => touch("outings");
export const touchPlaces = () => touch("places");

// Suppression explicite d'un repère, d'une sortie, d'un lieu ou d'une image (« media »).
export function tombstone(kind, id) {
  const all = readJsonKey(DELETED_KEY, {});
  all[kind] = { ...all[kind], [id]: Date.now() };
  writeJsonKey(DELETED_KEY, all);
}
export const loadDeleted = (kind) => readJsonKey(DELETED_KEY, {})[kind] || {};
export function saveDeleted(kind, map) {
  writeJsonKey(DELETED_KEY, { ...readJsonKey(DELETED_KEY, {}), [kind]: map });
}

// Préférences : les sites de mutation (dont security.js) ne disent pas QUOI a changé. On
// compare donc à l'état connu : ce qui apparaît/change est daté, ce qui disparaît pendant
// la session est une suppression.
const currentPrefs = () => ({ favorites: [...state.favorites], notes: state.notes, contacts: state.contacts });
const snapshot = () => new Map([...prefsEntries(currentPrefs())].map(([k, v]) => [k, canon(v)]));
let baseline = snapshot();

export function touchPrefs() {
  const now = Date.now();
  const cur = snapshot();
  const { meta = {}, deleted = {} } = readJsonKey(PREFS_META_KEY, {});
  for (const [k, v] of cur) {
    if (baseline.get(k) === v) continue;
    meta[k] = now;
    delete deleted[k];
  }
  for (const k of baseline.keys()) {
    if (cur.has(k)) continue;
    deleted[k] = now;
    delete meta[k];
  }
  baseline = cur;
  writeJsonKey(PREFS_META_KEY, { meta, deleted });
  localStorage.setItem(PREFS_TOUCHED, String(now));
}

// Suppressions d'itinéraires (liste héritée [{ id, deletedAt }]).
const loadTrailDeleted = () =>
  Object.fromEntries(readJsonKey(TOMBSTONES_KEY, []).map((t) => [t.id, t.deletedAt]));
function saveTrailDeleted(map) {
  const list = Object.entries(map).map(([id, deletedAt]) => ({ id, deletedAt }));
  writeJsonKey(TOMBSTONES_KEY, list.sort((a, b) => a.deletedAt - b.deletedAt).slice(-500));
}
export function tombstoneTrace(id) {
  saveTrailDeleted({ ...loadTrailDeleted(), [id]: Date.now() });
}

// ---------- Base64 UTF-8 (l'API Contents attend du base64 standard) ----------
function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\n/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

// ---------- Bas niveau : API Contents GitHub ----------
let authFailed = false;
function onAuthError() {
  renderSyncStatus();
  if (authFailed) return; // un seul toast, pas un flot à chaque appel en échec
  authFailed = true;
  toast("Jeton GitHub invalide ou expiré.", {
    type: "error",
    duration: 0,
    action: { label: "Réglages", onClick: () => document.querySelector("[data-open-settings]")?.click() },
  });
}

// Deux écritures à la fois se gênent (chacune déplace la branche) : chacune son tour.
let writing = Promise.resolve();
function inTurn(write) {
  const mine = writing.then(write);
  writing = mine.catch(() => {});
  return mine;
}

export async function gh(path, opts = {}) {
  const { repo, token } = getSyncConfig();
  const url = path ? `${API}/repos/${repo}/${path}` : `${API}/repos/${repo}`;
  const ask = () => fetchRetry(url, {
    cache: "no-store", // un sha servi par le cache HTTP ferait travailler sur une version périmée
    retries: 2,
    timeout: 15000,
    ...opts,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      ...(opts.headers || {}),
    },
  });
  const res = await (opts.method ? inTurn(ask) : ask());
  // 403 veut aussi dire « trop de requêtes » : ne pas accuser le jeton.
  const rateLimited = res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0"
    || res.headers.has("retry-after") || /rate limit/i.test(await res.clone().text()));
  if ((res.status === 401 || res.status === 403) && !rateLimited) {
    onAuthError();
    throw new SyncAuthError(`GitHub ${res.status}`);
  }
  return res;
}

async function ghGetFile(path) {
  const res = await gh(`contents/${path}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub ${res.status} (${path})`);
  let data = await res.json();
  // Au-delà de 1 Mo l'API Contents renvoie un contenu vide : on passe par le blob.
  if (data.encoding !== "base64" || (!data.content && data.size)) {
    const blob = await gh(`git/blobs/${data.sha}`);
    if (!blob.ok) throw new Error(`GitHub ${blob.status} (${path})`);
    data = { sha: data.sha, content: (await blob.json()).content };
  }
  return { sha: data.sha, content: b64decode(data.content) };
}

async function ghListDir(path) {
  const res = await gh(`contents/${path}`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GitHub ${res.status} (${path})`);
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

async function ghPutFile(path, content, sha, message) {
  const body = { message, content: b64encode(content) };
  if (sha) body.sha = sha;
  const res = await gh(`contents/${path}`, { method: "PUT", body: JSON.stringify(body) });
  if (!res.ok) {
    const err = new Error(`GitHub PUT ${res.status} (${path})`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  return data.content.sha;
}

async function ghDeleteFile(path, sha, message) {
  const res = await gh(`contents/${path}`, { method: "DELETE", body: JSON.stringify({ message, sha }) });
  if (!res.ok && res.status !== 404) throw new Error(`GitHub DELETE ${res.status} (${path})`);
}

async function testConnection() {
  const { repo } = getSyncConfig();
  if (!repo.includes("/")) throw new Error("format attendu : compte/dépôt");
  const res = await gh("");
  if (res.status === 404) throw new Error("dépôt introuvable, ou jeton sans accès à ce dépôt");
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  if (!(await res.json()).private) throw new Error("dépôt public, il en faut un privé");
}

// ---------- Lecture → fusion → écriture d'un fichier JSON du coffre ----------
export const isConflict = (err) => err.status === 409 || err.status === 422;

// `merge(distant | null)` applique la fusion en local et renvoie ce qu'il faut écrire, ou
// null si le distant est à jour. Toute erreur de lecture (ou JSON illisible) remonte AVANT.
export async function syncJson(path, message, merge) {
  for (let attempt = 0; ; attempt++) {
    const remote = await ghGetFile(path);
    const out = await merge(remote ? JSON.parse(remote.content) : null);
    if (!out) return;
    try {
      await ghPutFile(path, JSON.stringify(out), remote?.sha, message);
      return;
    } catch (err) {
      if (!isConflict(err) || attempt >= 2) throw err; // un autre appareil a écrit : on relit
    }
  }
}

// ---------- Repères / sorties / lieux ----------
// kind = nom du fichier, du store IndexedDB et du tableau JSON.
function syncStore(kind, reload, message, ctx) {
  return syncJson(`${kind}.json`, message, async (remote) => {
    const theirs = remote?.[kind] || [];
    const preferRemote = (remote?.updatedAt || 0) > Number(localStorage.getItem(TOUCHED(kind)) || 0);
    let merged;
    const changed = await mergeStore(kind, (rows) => {
      merged = mergeRows(rows, theirs, mergeDeleted(loadDeleted(kind), remote?.deleted), preferRemote);
      return merged.rows;
    });
    saveDeleted(kind, merged.deleted);
    if (changed) { await reload(); ctx.changed = true; }
    const sorted = (rows) => [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const same = canon([sorted(merged.rows), merged.deleted]) === canon([sorted(theirs), remote?.deleted || {}]);
    const nothing = !remote && !merged.rows.length && !Object.keys(merged.deleted).length;
    if (same || nothing) return null;
    return { updatedAt: Date.now(), [kind]: merged.rows, deleted: merged.deleted };
  });
}

// ---------- Préférences ----------
async function syncPrefs(ctx) {
  const startedAt = Date.now();
  await syncJson("prefs.json", "sync : préférences", async (remote) => {
    const touched = Number(localStorage.getItem(PREFS_TOUCHED) || 0);
    const base = Number(localStorage.getItem(PREFS_PUSHED) || 0);
    const { meta = {}, deleted = {} } = readJsonKey(PREFS_META_KEY, {});
    const local = { ...currentPrefs(), meta: { ...meta }, deleted };
    // Valeurs antérieures à l'horodatage par élément mais pas encore envoyées.
    if (touched > base) for (const k of prefsEntries(local).keys()) local.meta[k] ||= touched;
    const merged = mergePrefs(local, remote, { base, preferRemote: (remote?.updatedAt || 0) > touched });

    const before = canon([...snapshot()].sort());
    state.favorites = new Set(merged.favorites);
    state.notes = merged.notes;
    state.contacts = merged.contacts;
    baseline = snapshot();
    writeJsonKey("sr-favorites", merged.favorites);
    writeJsonKey("sr-notes", merged.notes);
    writeJsonKey("sr-contacts", merged.contacts);
    writeJsonKey(PREFS_META_KEY, { meta: merged.meta, deleted: merged.deleted });
    if (canon([...baseline].sort()) !== before) ctx.changed = true;

    const shape = (p) => canon([[...prefsEntries(p)].sort(([a], [b]) => a.localeCompare(b)), p?.meta || {}, p?.deleted || {}]);
    const nothing = !remote && !prefsEntries(merged).size && !Object.keys(merged.deleted).length;
    if (nothing || (remote && shape(merged) === shape(remote))) return null;
    return { updatedAt: Date.now(), ...merged };
  });
  localStorage.setItem(PREFS_PUSHED, String(startedAt));
}

// ---------- Itinéraires ----------
const trailFile = (id) => `itineraries/${encodeURIComponent(id)}.json`;
const shaKey = (path) => `sync:sha:${path}`;
const pushedKey = (path) => `sync:pushedAt:${path}`;

async function syncItineraries(ctx, attempt = 0) {
  if (storageDegraded()) throw new Error("tracés locaux illisibles");
  const list = (await ghListDir("itineraries")).filter((e) => e.name?.endsWith(".json"));

  await syncJson("deleted.json", "sync : suppressions", async (remote) => {
    const merged = mergeDeleted(loadTrailDeleted(), remote?.trails);
    saveTrailDeleted(merged);
    if (canon(merged) === canon(remote?.trails || {})) return null;
    return { trails: merged };
  });

  // 1. Lecture de ce qui a changé (ou manque ici) — rien n'est encore modifié.
  const incoming = [];
  for (const entry of list) {
    const path = `itineraries/${entry.name}`;
    const id = decodeURIComponent(entry.name.slice(0, -5));
    const known = await idbGet("meta", shaKey(path));
    const pushedAt = Number((await idbGet("meta", pushedKey(path))) || 0);
    const here = state.imported.some((t) => t.id === id);
    const item = { entry, path, id, pushedAt, remote: null };
    if (entry.sha !== known || (!here && !isDeleted({ id, updatedAt: pushedAt }, loadTrailDeleted()))) {
      try {
        const file = await ghGetFile(path);
        if (!file) continue;
        item.sha = file.sha;
        item.remote = JSON.parse(file.content);
      } catch (err) {
        if (err instanceof SyncAuthError) throw err;
        console.warn("Itinéraire distant illisible :", path, err);
        ctx.failures++;
        continue;
      }
    }
    incoming.push(item);
  }

  // 2. Fusion, d'un bloc (aucune attente) sur la liste telle qu'elle est maintenant.
  const deleted = loadTrailDeleted();
  const before = state.imported;
  // Créés avant la synchro, donc sans date : la plus ancienne, toute autre version l'emporte.
  for (const t of before) t.updatedAt ||= 1;
  let next = [...before];
  const metas = [];
  const removeRemote = [];
  for (const { entry, path, id, pushedAt, remote, sha } of incoming) {
    if (!remote) {
      if (isDeleted({ id, updatedAt: pushedAt }, deleted)) removeRemote.push({ path, sha: entry.sha, id });
      continue;
    }
    if (isDeleted({ ...remote, id }, deleted)) {
      removeRemote.push({ path, sha, id });
      continue;
    }
    const i = next.findIndex((t) => t.id === id);
    const local = i >= 0 && !isDeleted(next[i], deleted) ? next[i] : null;
    const { keep, copy, push } = reconcileTrail(local, remote, pushedAt);
    if (i < 0) next.unshift(keep);
    else next[i] = keep;
    if (copy && !next.some((t) => t.id === copy.id) && !isDeleted(copy, deleted)) {
      next.unshift(copy);
      toast(`Modifié sur deux appareils : « ${keep.name || id} » est conservé avec une copie.`, { duration: 0 });
    }
    metas.push([shaKey(path), sha]);
    metas.push([pushedKey(path), push ? 0 : keep.updatedAt || 0]);
  }
  const removed = next.filter((t) => isDeleted(t, deleted)).map((t) => t.id);
  next = next.filter((t) => !isDeleted(t, deleted));

  if (next.length !== before.length || next.some((t, i) => t !== before[i])) {
    state.imported = next;
    try {
      await saveTraces(next);
    } catch (err) {
      if (state.imported === next) state.imported = before;
      throw err;
    }
    ctx.changed = true;
    ctx.removed.push(...removed);
  }
  // 3. Les empreintes ne sont mémorisées qu'APRÈS l'écriture locale.
  for (const [key, value] of metas) await putMeta(key, value);

  for (const { path, sha, id } of removeRemote) {
    if (state.imported.some((t) => t.id === id)) continue;
    await ghDeleteFile(path, sha, `sync : suppression ${id}`);
    await idbDelete("meta", shaKey(path));
    await idbDelete("meta", pushedKey(path));
  }

  // 4. Envoi des modifications locales.
  let raced = false;
  const listed = new Set(list.map((e) => `itineraries/${e.name}`));
  for (const t of state.imported) {
    const path = trailFile(t.id);
    // Le nom listé par GitHub est la référence ; un fichier absent (disparu, ou coffre changé)
    // se recrée sans sha, même si l'itinéraire n'a pas bougé depuis son dernier envoi.
    const inList = listed.has(path);
    if (inList && t.updatedAt <= Number((await idbGet("meta", pushedKey(path))) || 0)) continue;
    const sha = inList ? await idbGet("meta", shaKey(path)) : undefined;
    try {
      const newSha = await ghPutFile(path, JSON.stringify(t), sha, `sync : ${t.name || t.id}`);
      await putMeta(shaKey(path), newSha);
      await putMeta(pushedKey(path), t.updatedAt);
    } catch (err) {
      if (err instanceof SyncAuthError) throw err;
      if (isConflict(err)) raced = true;
      else { console.warn("Envoi itinéraire échoué :", t.id, err); ctx.failures++; }
    }
  }
  if (raced) {
    if (attempt < 1) await syncItineraries(ctx, attempt + 1);
    else ctx.failures++;
  }
}

// ---------- Orchestration ----------
let ready = false;    // vrai une fois les données locales chargées (main.js)
let running = null;
let again = false;
let lastFailed = false;

export function setSyncReady() { ready = true; }

async function syncOnce() {
  const ctx = { changed: false, failures: 0, removed: [] };
  const parts = [
    () => syncItineraries(ctx),
    () => syncStore("marks", loadFieldMarks, "sync : repères de terrain", ctx),
    () => syncStore("outings", loadFieldOutings, "sync : sorties prévues", ctx),
    () => syncStore("places", loadSavedPlaces, "sync : lieux épinglés", ctx),
    () => syncPrefs(ctx),
  ];
  for (const part of parts) {
    try {
      await part();
    } catch (err) {
      if (err instanceof SyncAuthError) return false;
      console.warn("Synchronisation partielle :", err);
      ctx.failures++;
    }
  }
  if (ctx.changed) window.dispatchEvent(new CustomEvent("sr-sync-changed", { detail: { removed: ctx.removed } }));
  authFailed = false;
  if (!ctx.failures) localStorage.setItem(LAST_SYNC_KEY, String(Date.now()));
  else if (!lastFailed) {
    toast("Synchronisation incomplète : données gardées sur cet appareil.", { type: "error" });
  }
  lastFailed = ctx.failures > 0;
  return !ctx.failures;
}

// Renvoie vrai seulement si tout a été synchronisé.
export function runSync() {
  if (!ready || !getSyncConfig().configured || !navigator.onLine) return Promise.resolve(false);
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      let ok;
      do { again = false; ok = await syncOnce(); } while (again && ok);
      if (!authFailed) syncFiles(); // à part : un envoi de photos ne retient pas la synchro
      return ok;
    } finally {
      running = null;
      renderSyncStatus();
    }
  })();
  return running;
}

let debounceTimer = null;
export function scheduleSync() {
  if (!getSyncConfig().configured) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(runSync, 2500);
}

// ---------- Réglages : statut + câblage du formulaire ----------
function relTime(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return "à l'instant";
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `il y a ${h} h`;
  return `il y a ${Math.round(h / 24)} j`;
}

export function renderSyncStatus() {
  renderFilesStatus();
  const { repo, configured } = getSyncConfig();
  const repoEl = document.getElementById("sync-repo");
  if (repoEl && document.activeElement !== repoEl) repoEl.value = repo;

  const statusEl = document.getElementById("sync-status");
  if (statusEl) {
    if (!configured) {
      statusEl.textContent = "Non configuré.";
      statusEl.classList.remove("danger-text");
    } else if (authFailed) {
      statusEl.textContent = "Jeton invalide ou expiré.";
      statusEl.classList.add("danger-text");
    } else {
      statusEl.textContent = lastFailed
        ? `Connecté à ${repo}. Dernier essai incomplet.`
        : `Connecté à ${repo}.`;
      statusEl.classList.remove("danger-text");
    }
  }

  const lastEl = document.getElementById("sync-last");
  if (lastEl) {
    const last = Number(localStorage.getItem(LAST_SYNC_KEY) || 0);
    lastEl.textContent = last ? `Dernière synchro : ${relTime(last)}` : "Jamais synchronisé.";
  }
}

export function initSync() {
  window.addEventListener("online", () => runSync());
  // Échange coupé quand l'appli est passée en arrière-plan : il reprend au retour.
  document.addEventListener("visibilitychange", async () => {
    if (!document.hidden && !(await filesDone())) scheduleSync();
  });

  const repoEl = document.getElementById("sync-repo");
  const tokenEl = document.getElementById("sync-token");
  const connectBtn = document.getElementById("sync-connect");
  const nowBtn = document.getElementById("sync-now");

  connectBtn?.addEventListener("click", async () => {
    const repo = repoEl.value.trim();
    const token = tokenEl.value.trim();
    if (!repo || !token) { toast("Dépôt et jeton requis.", { type: "error" }); return; }
    connectBtn.disabled = true;
    const prevRepo = getSyncConfig().repo;
    const prevToken = getSyncConfig().token;
    setSyncConfig(repo, token);
    try {
      await testConnection();
      tokenEl.value = "";
      authFailed = false;
      toast("Coffre connecté.", { type: "success" });
      await runSync();
    } catch (err) {
      setSyncConfig(prevRepo, prevToken); // pas de config à moitié cassée en cas d'échec
      toast(`Connexion impossible : ${err.message || err}.`, { type: "error" });
    } finally {
      connectBtn.disabled = false;
      renderSyncStatus();
    }
  });

  nowBtn?.addEventListener("click", async () => {
    if (!getSyncConfig().configured) { toast("Synchronisation non configurée.", { type: "error" }); return; }
    nowBtn.disabled = true;
    const ok = (await runSync()) && (await filesDone());
    if (ok) toast("Synchronisation terminée.", { type: "success" });
    else if (!navigator.onLine) toast("Hors ligne : synchronisation reportée.");
    else if (!authFailed) toast("Synchronisation incomplète.", { type: "error" });
    nowBtn.disabled = false;
  });

  renderSyncStatus();
}
