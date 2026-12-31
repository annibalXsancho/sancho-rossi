// Sancho Rossi — état central et utilitaires de tracés
// Seul module autorisé en import top-level par les autres (ne dépend que de modules purs).
import { haversineKm, trackDistanceKm, chainedDistanceKm, orderSegments, sampleTrack } from "./geo.js";

import { hikeHours, computeLoss } from "./metrics.js";

export { haversineKm, trackDistanceKm, chainedDistanceKm, orderSegments, sampleTrack };

// Graine retirée en S-V2-EXPLORER-A : carte propre, tout via chargement à la demande
// (catalog.js) + « Mes randos ». BASE_TRAILS reste un tableau vide — les rares
// consommateurs historiques (photos, security) le parcourent sans cas particulier.
export const BASE_TRAILS = typeof TRAILS !== "undefined" ? TRAILS : [];

// Préférence lue au démarrage : une valeur abîmée rend la valeur par défaut, elle n'empêche
// jamais l'appli de s'ouvrir.
export function storedJSON(key, fallback = null) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    if (v == null || (fallback && Array.isArray(v) !== Array.isArray(fallback))) return fallback;
    return fallback && typeof v !== "object" ? fallback : v;
  } catch { return fallback; }
}

export const state = {
  view: "carte",
  search: "",
  dist: "",
  distMin: "",
  gain: "",
  gainMin: "",
  shape: "",
  sortBy: "proche",
  favoritesOnly: false,
  selectedId: null,
  favorites: new Set(storedJSON("sr-favorites", [])),
  notes: storedJSON("sr-notes", {}),
  // Objets volumineux : chargés depuis IndexedDB au boot (loadPersisted), voir storage.js
  imported: [],
  photos: {},
  elev: {},
  contacts: storedJSON("sr-contacts", []),
  lastPos: storedJSON("sr-lastpos"),
  // Catalogue OSM chargé à la demande selon la zone (S3), dédup par id de relation.
  catalog: new Map(),
  // Sorties prévues (S-V2-SORTIES) : chargées en bloc au boot par outings.js (même
  // patron que les repères de terrain, fieldmarks.js).
  outings: [],
};

// Sorties prévues pour un tracé donné, triées par date croissante.
export function outingsFor(trailId) {
  return state.outings.filter((o) => o.trailId === trailId && o.state !== "terminee").sort((a, b) => (a.date || "").localeCompare(b.date || ""));
}

// Les sorties terminées sont du passé : elles vivent dans « Mes randos » (bilan.js).
// Toutes les sorties prévues, triées par date croissante — lu par le bloc Explorer
// et, plus tard, par les alertes météo par sortie (S-V2-VIGIE-B, backlog).
export function upcomingOutings() {
  return state.outings.filter((o) => o.state !== "terminee").sort((a, b) => (a.date || "").localeCompare(b.date || ""));
}

// Tracés balisés actuellement chargés (Map id → trail).
export function catalogTrails() {
  return [...state.catalog.values()];
}

// Union dédupliquée par id, les tracés locaux (imported : GPX, circuits, copies
// enregistrées) l'emportant sur la graine puis le catalogue OSM chargé à la demande.
export function allTrails() {
  const seen = new Set();
  const out = [];
  for (const t of [...state.imported, ...BASE_TRAILS, ...catalogTrails()]) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

export function getTrail(id) {
  return allTrails().find((t) => t.id === id);
}

export function trackOf(t) {
  return t.track || t.segments.flat();
}

// Dénivelé positif connu d'un tracé (méta embarquée ou cache d'élévation), sinon null.
export function gainOf(t) {
  return t.elevationGain ?? state.elev[t.id]?.gain ?? null;
}

// Dénivelé négatif connu (méta, cache d'élévation, ou recalculé depuis son profil).
export function lossOf(t) {
  if (t.elevationLoss != null) return t.elevationLoss;
  const cached = state.elev[t.id];
  if (cached?.loss != null) return cached.loss;
  const eles = t.eles?.length > 1 ? t.eles : cached?.eles;
  return eles?.length > 1 ? computeLoss(eles) : null;
}

// Durée de marche estimée en heures (DIN 33466, cf. metrics.js) — filtre « durée max »,
// tri par durée et survol solaire.
export function estDurationH(t) {
  return hikeHours(t.distance || 0, gainOf(t), lossOf(t));
}

export function normalizeOsmTrail(t) {
  if (!t.segments) return t;
  const chains = orderSegments(t.segments);
  t.segments = chains;
  t.mainline = chains[0];
  t.track = chains.flat();
  return t;
}

// Un sentier dessiné du haut vers le bas dans OpenStreetMap se lit « 20 m de montée » : on le
// retourne pour partir du bas. Rien à faire sur une boucle, ni pour un écart négligeable.
const DOWNHILL_M = 50;
export const drawnDownhill = (gain, loss) => loss - gain > DOWNHILL_M;
export function reverseTrail(t) {
  t.segments = t.segments.map((s) => s.slice().reverse());
  t.mainline = t.segments[0];
  t.track = t.segments.flat();
  delete state.elev[t.id]; // l'ancien profil était dans l'autre sens
  return t;
}

// ---------- Notes personnelles ----------
export function saveNote(id, text) {
  if (text.trim()) state.notes[id] = text;
  else delete state.notes[id];
  localStorage.setItem("sr-notes", JSON.stringify(state.notes));
}
