// Sancho Rossi — règles de fusion de la synchronisation. Fonctions PURES (aucun DOM, aucun
// réseau, aucun stockage) pour être testées seules (tests/sync.test.js).
//
// Principe commun : on fusionne élément par élément, jamais fichier contre fichier. Un
// élément ne disparaît QUE s'il porte une suppression explicite (tombstone) au moins aussi
// récente que sa dernière modification — son absence d'un côté ne prouve rien.

export const stamp = (o) => o?.updatedAt || o?.ts || o?.createdAt || 0;

// Sérialisation insensible à l'ordre des clés d'objet.
export function canon(v) {
  return JSON.stringify(v, (_, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]]))
      : x
  );
}

// Union de deux tables { id: date de suppression } : la plus récente gagne.
export function mergeDeleted(a = {}, b = {}) {
  const out = { ...a };
  for (const [id, t] of Object.entries(b || {})) out[id] = Math.max(out[id] || 0, t);
  return out;
}

// Listes d'objets à `id` (repères, sorties, lieux). À date égale, `preferRemote` tranche.
export function mergeRows(local, remote, deleted = {}, preferRemote = false) {
  const byId = new Map(local.map((r) => [r.id, r]));
  for (const r of remote || []) {
    if (!r || r.id == null) continue;
    const l = byId.get(r.id);
    if (!l || stamp(r) > stamp(l) || (stamp(r) === stamp(l) && preferRemote)) byId.set(r.id, r);
  }
  const rows = [...byId.values()].filter((r) => !(r.id in deleted && deleted[r.id] >= stamp(r)));
  return { rows, deleted };
}

// ---------- Préférences (favoris, notes, contacts) ----------
// Forme : { favorites: [id], notes: {id: texte}, contacts: [{id,…}], meta: {clé: date},
// deleted: {clé: date} } où clé = "f:<id>", "n:<id>" ou "c:<id>".
export function prefsEntries(p) {
  const out = new Map();
  for (const id of p?.favorites || []) out.set(`f:${id}`, true);
  for (const [id, text] of Object.entries(p?.notes || {})) out.set(`n:${id}`, text);
  for (const c of p?.contacts || []) if (c?.id != null) out.set(`c:${c.id}`, c);
  return out;
}

// Deux versions d'une note qu'on ne sait pas départager : on garde les deux textes.
export function joinNotes(a, b) {
  if (a.includes(b)) return a;
  if (b.includes(a)) return b;
  return `${a}\n\n— Autre version (conflit) —\n${b}`;
}

// `base` : date de la dernière synchro réussie de cet appareil.
export function mergePrefs(local, remote, { base = 0, preferRemote = false, now = Date.now() } = {}) {
  const L = prefsEntries(local), R = prefsEntries(remote);
  const lm = local?.meta || {}, rm = remote?.meta || {};
  const deleted = mergeDeleted(local?.deleted, remote?.deleted);
  const out = { favorites: [], notes: {}, contacts: [], meta: {}, deleted };
  for (const key of new Set([...L.keys(), ...R.keys()])) {
    let v, t;
    const lt = lm[key] || 0, rt = rm[key] || 0;
    if (!R.has(key)) [v, t] = [L.get(key), lt];
    else if (!L.has(key)) [v, t] = [R.get(key), rt];
    else {
      const a = L.get(key), b = R.get(key);
      const useRemote = rt > lt || (rt === lt && preferRemote);
      [v, t] = useRemote ? [b, rt] : [a, lt];
      const both = (lt > base && rt > base) || (!lt && !rt);
      if (key[0] === "n" && a !== b && both) {
        v = joinNotes(v, useRemote ? a : b);
        if (v !== a && v !== b) t = now;
      }
    }
    if (key in deleted && deleted[key] >= t) continue;
    delete deleted[key];
    if (t) out.meta[key] = t;
    const id = key.slice(2);
    if (key[0] === "f") out.favorites.push(id);
    else if (key[0] === "n") out.notes[id] = v;
    else out.contacts.push(v);
  }
  return out;
}

// ---------- Itinéraires ----------
const content = (t) => canon([t.name, t.segments || t.track || null, t.pois || [], t.waypoints || []]);
export const sameTrail = (a, b) => content(a) === content(b);

// Rapproche la version locale et la version distante d'un même itinéraire. Renvoie la
// version à garder, la copie de conflit éventuelle, et `push` s'il faut renvoyer la locale.
export function reconcileTrail(local, remote, lastPushed = 0) {
  if (!local) return { keep: remote, copy: null, push: false };
  const lt = local.updatedAt || 0, rt = remote.updatedAt || 0;
  if (sameTrail(local, remote)) {
    return rt > lt ? { keep: remote, copy: null, push: false } : { keep: local, copy: null, push: lt > rt };
  }
  // Modifiée nulle part ici depuis son dernier envoi : la distante plus récente la remplace.
  if (lt && lt <= lastPushed && rt > lt) return { keep: remote, copy: null, push: false };
  const keep = rt > lt ? remote : local;
  const loser = keep === remote ? local : remote;
  return { keep, copy: conflictCopy(loser), push: keep === local };
}

export function conflictCopy(t) {
  return {
    ...t,
    id: `${t.id}~conflit-${t.updatedAt || 0}`,
    name: `${t.name || "Itinéraire"} (copie en conflit)`,
    updatedAt: (t.updatedAt || 0) + 1,
  };
}

// Vrai si la suppression `deleted[id]` l'emporte sur la dernière modification du tracé.
export const isDeleted = (t, deleted) => t.id in deleted && deleted[t.id] >= (t.updatedAt || 0);

// ---------- Photos, plans et traces : un fichier chacun (files.js) ----------
const enc = encodeURIComponent;
export const photoPath = (id) => `photos/${id}.jpg`;
export const planPath = (trailId, id) => `plans/${enc(trailId)}/${id}.jpg`;
export const shotPath = (oid, id) => `outings/${enc(oid)}/${id}.jpg`;
export const trackPath = (oid) => `outings/${enc(oid)}/track.gpx`;

// Ce que désigne un chemin, ou null : le coffre peut contenir autre chose.
export function parsePath(path) {
  const [, id] = path.match(/^photos\/([a-z0-9]+)\.jpg$/) || [];
  if (id) return { kind: "photo", id };
  const [, dir, owner, name, ext] = path.match(/^(plans|outings)\/([^/]+)\/([a-z0-9-]+)\.(jpg|gpx)$/) || [];
  if (!dir) return null;
  try {
    const of = decodeURIComponent(owner);
    if (dir === "plans") return ext === "jpg" ? { kind: "plan", trailId: of, id: name } : null;
    if (ext === "jpg") return { kind: "shot", oid: of, id: name };
    return name === "track" ? { kind: "track", oid: of } : null;
  } catch {
    return null;
  }
}

// Une trace ne fait que s'allonger. `n` : points ici ; `mark` : { n, sha } au dernier échange.
// « Recevoir » fusionne point par point ; ce qu'on a en plus repart à l'échange suivant.
export function trackMove(n, sha, mark) {
  if (!sha) return n ? "send" : null;
  if (!mark || mark.sha !== sha || n < mark.n) return "receive";
  return n > mark.n ? "send" : null;
}

// Ce qu'il faut échanger. `here` : Map chemin → nombre de points (1 pour une image) ; `there` :
// Map chemin → { sha }. Une image ne change jamais : absente d'un côté, elle y est copiée.
// Rien ne disparaît sans suppression explicite, de l'élément (`deleted`) ou de sa sortie
// (`gone`, si elle n'est plus dans `outings`). `skip` : sortie en cours d'enregistrement.
export function planFiles(here, there, { marks = new Map(), deleted = {}, outings = new Set(), gone = {}, skip = null } = {}) {
  const out = { send: [], receive: [], dropHere: [], dropThere: [] };
  for (const path of new Set([...here.keys(), ...there.keys()])) {
    const at = parsePath(path);
    if (!at) continue;
    const n = here.get(path) || 0, sha = there.get(path)?.sha;
    const orphan = !!at.oid && !outings.has(at.oid);
    if (path in deleted || (orphan && at.oid in gone)) {
      if (n) out.dropHere.push(path);
      if (sha) out.dropThere.push(path);
      continue;
    }
    if (orphan || (at.oid && at.oid === skip)) continue; // sortie inconnue : ni perdue, ni montrée
    const move = at.kind === "track" ? trackMove(n, sha, marks.get(path)) : !sha ? "send" : n ? null : "receive";
    // Les traces d'abord : légères, et nulle part ailleurs.
    if (move) out[move][at.kind === "track" ? "unshift" : "push"](path);
  }
  return out;
}

// Nom d'une image restaurée. Supprimée auparavant, elle en change : la suppression vaut pour
// l'ancien. Le même à chaque restauration, pour ne pas la dédoubler.
export function restoredPath(path, deleted) {
  const { kind, id, trailId, oid } = parsePath(path);
  if (kind === "track") return path;
  // `i` : deux suppressions successives ne peuvent pas ramener au même nom.
  for (let i = 0; path in deleted; i++) {
    const mark = Math.round(deleted[path] + i).toString(36).slice(-4);
    if (kind === "photo") path = photoPath(id.slice(0, -4) + mark);
    else if (kind === "plan") path = planPath(trailId, id.slice(0, -4) + mark);
    else path = shotPath(oid, `${id.split("-").slice(0, 2).join("-")}-${mark}`);
  }
  return path;
}
