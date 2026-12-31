// Sancho Rossi — planificateur d'itinéraires (S-PLAN-A), remplace builder.js
//
// `waypoints` est la SOURCE DE VÉRITÉ UNIQUE : ajouter, déplacer, réordonner, supprimer,
// inverser sont le même geste — changer le tableau, puis `reroute()`. Le calcul (routing.js) se
// fait sur l'appareil, tronçon par tronçon, et garde ceux qui n'ont pas changé.
//
// Périmètre A : waypoints éditables, routage, métriques (dist / durée / D+ / D− /
// SAC), sauvegarde first-class. Le profil interactif (survol lié à la carte, zoom au
// glisser, coloration par revêtement) et annuler/refaire sont le périmètre B.
import { icon } from "./icons.js";
import { state, trackOf } from "./state.js";
import { map, addMarker, drawTrack, domMarker, makeIcon, fitBoundsL, boundsOfLngLat } from "./map.js";
import { toast } from "./toast.js";
import { renderAll, selectTrail, downloadGPX } from "./trails.js";
import { shareTrail } from "./share.js";
import { closeDetail } from "./detail.js";
import { switchTab } from "./ui.js";
import { saveTraces } from "./storage.js";
import { trailRoute, legsAlong, waysAlong, rateLegs, keptLegs, restoreLegs, seedLegs, preload } from "./routing.js";
import { elevationsAlong } from "./dem.js";
import { cumulative, matchTrack } from "./navgeo.js";
import { createGeoSuggest } from "./geosearch.js";
import { createProfile } from "./profile.js";
import { createRouteWeather } from "./hikeweather.js";
import { createRouteConditions } from "./conditions.js";
import { ANNOT_KINDS, annotKind, ANNOT_NEAR_M, trackLocator } from "./annotations.js";
import { openOverlay, closeOverlay } from "./overlay.js";
import { highest,
  computeGain, computeLoss, hikeHours, fmtDuration, sacRating, SAC_LABEL,
} from "./metrics.js";

const OFF_MIN_KM = 0.05; // en deçà, un bout hors sentier ne se signale pas
const RETRY_MS = 10000;  // réseau faible : le tracé en suspens se retente tout seul
const HISTORY_MAX = 60;

export const planner = {
  active: false,
  editId: null,    // id de l'itinéraire réédité (« Modifier le tracé ») — null = nouveau plan
  title: "",       // son nom
  waypoints: [],   // [{ id, lat, lon, name }] — ordre de passage, source de vérité
  routed: null,    // { track, eles, distance, ways, offKm, fallback? } — le dernier tracé complet
  routing: false,
  seq: 0,
  lines: null,     // [trait plein, pointillé] (map.js) : sur sentier, hors sentier ou en calcul
  saved: null,     // dernier itinéraire enregistré : sa difficulté peut arriver après coup
  markers: new Map(),
  controller: null,
  timer: null,
  suggest: null,
  profile: null,   // instance de profile.js (vignette du panneau)
  wx: null,        // bandeau météo à l'heure de passage (S-METEO)
  wxTimer: null,   // débounce : pas d'appel Open-Meteo à chaque retouche de tracé
  cursor: null,    // marqueur de position, piloté par le survol du profil
  history: [[]],   // instantanés de `waypoints` — l'état vide est le fond de pile
  hIndex: 0,
  // Repères personnels (S-PLAN-C). Hors historique : défaire un point de passage ne
  // doit pas emporter le point d'eau qu'on vient de noter — vies séparées.
  annots: [],      // [{ id, kind, lat, lon, note }]
  savedAnnots: "[]", // ceux de l'itinéraire ouvert : pour savoir s'ils ont changé
  annotMarkers: new Map(),
  annotating: false, // le prochain clic carte pose un repère, pas un waypoint
  aSeq: 0,
  locate: null,    // (lat, lon) → { km, offM, index } sur le tracé routé courant
};

const el = (id) => document.getElementById(id);

// A, B, C… puis 27, 28… (au-delà de Z, la lettre n'aide plus personne)
const letterOf = (i) => (i < 26 ? String.fromCharCode(65 + i) : String(i + 1));

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );

// ---------- Historique (annuler / refaire) ----------
// On mémorise la SUITE DE POINTS, pas le tracé routé : c'est l'entrée utilisateur, la
// seule chose que l'utilisateur a « faite » et veut défaire. Le tracé s'en redéduit par
// un reroute — annuler puis refaire relance donc BRouter, ce qui est correct (l'état
// est reconstruit, jamais rejoué depuis un cache potentiellement périmé).
const snapshot = () => planner.waypoints.map((w) => ({ ...w }));

// Appelée APRÈS chaque mutation initiée par l'utilisateur. Tronque la branche « refaire »
// (on repart d'un état intermédiaire → le futur qu'on avait n'existe plus).
function commit() {
  planner.history.length = planner.hIndex + 1;
  planner.history.push(snapshot());
  if (planner.history.length > HISTORY_MAX) planner.history.shift();
  planner.hIndex = planner.history.length - 1;
}

function restore(snap) {
  planner.waypoints = snap.map((w) => ({ ...w }));
  const maxSeq = planner.waypoints.reduce((m, w) => Math.max(m, +String(w.id).slice(1) || 0), 0);
  planner.seq = Math.max(planner.seq, maxSeq); // pas de collision d'id après un ajout post-annulation
  redraw();
  reroute();
}

function undo() {
  if (planner.hIndex === 0) return;
  restore(planner.history[--planner.hIndex]);
}

function redo() {
  if (planner.hIndex >= planner.history.length - 1) return;
  restore(planner.history[++planner.hIndex]);
}

// ---------- Repères personnels (S-PLAN-C) ----------
// Le clic carte est AMBIGU quand le planificateur est ouvert : point de passage ou
// repère ? Le mode « annoter » (bouton du panneau) lève l'ambiguïté — armé, le
// prochain clic pose un repère, puis le mode retombe : pas d'état modal qui colle.
export function plannerMapClick(latlng, name = null) {
  if (planner.annotating) { openAnnotCreate(latlng, name); return; }
  if (closeAnnotPopup()) return;
  plannerAddPoint(latlng, name);
}

// Clic sur le canevas (pas sur un marqueur) : le planificateur tranche seul entre insérer
// un point SUR le tracé (détour) et l'ajouter en bout de course. MapLibre fait remonter le
// clic de la carte ET des couches ensemble — plutôt que de compter sur l'ordre des
// écouteurs (fragile), on hit-teste ici la couche de tracé avec `e.point`.
export function plannerCanvasClick(e) {
  const latlng = e.lngLat;
  noteTap();
  if (planner.annotating) { openAnnotCreate(latlng); return; }
  if (closeAnnotPopup()) return;
  const layers = (planner.lines || []).flatMap((l) => l.hitLayers).filter((id) => map.getLayer(id));
  const onRoute = planner.waypoints.length > 1 && layers.length
    && map.queryRenderedFeatures(e.point, { layers }).length;
  (onRoute ? insertPointAt : plannerAddPoint)(latlng);
}

// Double toucher : il zoome. Le point posé par ses appuis (un au doigt, deux à la souris) s'en
// va, et le repère qui vient de naître sous le doigt laisse passer le second appui.
let taps = [];
let tapTimer = 0;
const recentTaps = () => taps.filter((t) => Date.now() - t.at < 800);
function noteTap() {
  taps = [...recentTaps(), { at: Date.now(), before: planner.history[planner.hIndex] }];
  const { classList } = map.getContainer();
  classList.add("plan-tapping");
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => classList.remove("plan-tapping"), 350);
}
function onZoomTap({ originalEvent: ev }) {
  const n = ev?.type === "dblclick" ? 2 : ev?.type === "touchend" || ev?.touches?.length === 1 ? 1 : 0;
  const first = n && recentTaps().slice(-n)[0];
  const index = first ? planner.history.indexOf(first.before) : -1;
  taps = [];
  if (!planner.active || index < 0 || index >= planner.hIndex) return;
  planner.hIndex = index;
  planner.history.length = index + 1;
  restore(planner.history[index]);
}

// Bulle d'annotation courante (MapLibre n'a pas de map.closePopup global : on garde la main).
// Toucher la carte ou le retour la referme, sans rien poser ; vrai si elle était ouverte.
let annotPopup = null;
function closeAnnotPopup() {
  if (!annotPopup) return false;
  annotPopup.remove();
  annotPopup = null;
  closeOverlay("bulle");
  return true;
}

function openAnnotPopup({ lng, lat }, content, offset) {
  closeAnnotPopup();
  annotPopup = new maplibregl.Popup({ className: "annot-popup", offset, closeButton: false, closeOnClick: false })
    .setLngLat([lng, lat]).setDOMContent(content).addTo(map);
  openOverlay("bulle", closeAnnotPopup);
}

function setAnnotating(on) {
  planner.annotating = on;
  on ? openOverlay("pose", () => setAnnotating(false)) : closeOverlay("pose");
  document.body.classList.toggle("plan-annotating", on);
  el("plan-annot").classList.toggle("active", on);
  el("plan-annot-hint").classList.toggle("hidden", !on);
}

// Étape 1 — choisir le type : le clic sur une icône CRÉE le repère (un geste), la
// note se saisit dans la foulée via la bulle d'édition qui s'ouvre aussitôt.
function openAnnotCreate(latlng, presetNote = null) {
  setAnnotating(false);
  const div = document.createElement("div");
  div.className = "annot-pop";
  div.innerHTML =
    `<div class="eyebrow annot-pop-title">Nouveau repère</div>` +
    `<div class="annot-kinds">` +
    Object.entries(ANNOT_KINDS)
      .map(([k, d]) => `<button type="button" class="annot-kind" data-kind="${k}"><span>${icon(d.icon)}</span>${d.label}</button>`)
      .join("") +
    `</div>`;
  div.addEventListener("click", (e) => {
    const b = e.target.closest("[data-kind]");
    if (!b) return;
    closeAnnotPopup();
    addAnnot(latlng, b.dataset.kind, presetNote);
  });
  openAnnotPopup(latlng, div, 10);
}

function addAnnot(latlng, kind, note) {
  const a = { id: `a${++planner.aSeq}`, kind, lat: latlng.lat, lon: latlng.lng, note: note || "" };
  planner.annots.push(a);
  drawAnnots();
  renderAnnots();
  openAnnotEdit(a);
}

// Étape 2 / réouverture — bulle d'édition ancrée au marqueur : changer le type,
// écrire la note (enregistrée à la frappe : rien à valider), ou supprimer.
function openAnnotEdit(a) {
  const marker = planner.annotMarkers.get(a.id);
  if (!marker) return;
  const div = document.createElement("div");
  div.className = "annot-pop";
  div.innerHTML =
    `<div class="annot-kinds annot-kinds-row">` +
    Object.entries(ANNOT_KINDS)
      .map(([k, d]) => `<button type="button" class="annot-kind annot-kind-sm${k === a.kind ? " sel" : ""}" data-kind="${k}" title="${d.label}" aria-label="${d.label}">${icon(d.icon)}</button>`)
      .join("") +
    `</div>` +
    `<input class="annot-note" type="text" maxlength="120" placeholder="${annotKind(a.kind).label} — note…" value="${escapeHtml(a.note)}" />` +
    `<div class="annot-pop-foot">` +
    `<button type="button" class="btn-ghost btn-ghost-danger annot-del">Supprimer</button>` +
    `<button type="button" class="btn annot-ok">OK</button>` +
    `</div>`;
  const input = div.querySelector(".annot-note");
  input.addEventListener("input", () => { a.note = input.value.trim(); renderAnnots(); });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") closeAnnotPopup(); });
  div.addEventListener("click", (e) => {
    const kindBtn = e.target.closest("[data-kind]");
    if (kindBtn) {
      a.kind = kindBtn.dataset.kind;
      div.querySelectorAll("[data-kind]").forEach((b) => b.classList.toggle("sel", b.dataset.kind === a.kind));
      input.placeholder = `${annotKind(a.kind).label} — note…`;
      const ic = marker.getElement().querySelector(".plan-annot-i");
      if (ic) ic.innerHTML = icon(annotKind(a.kind).icon);
      renderAnnots();
      return;
    }
    if (e.target.closest(".annot-del")) { closeAnnotPopup(); removeAnnot(a.id); return; }
    if (e.target.closest(".annot-ok")) closeAnnotPopup();
  });
  openAnnotPopup(marker.getLngLat(), div, 16);
  setTimeout(() => input.focus(), 60);
}

function removeAnnot(id) {
  planner.annots = planner.annots.filter((x) => x.id !== id);
  drawAnnots();
  renderAnnots();
}

const annotIconEl = (a) =>
  makeIcon("plan-annot", `<span class="plan-annot-i">${icon(annotKind(a.kind).icon)}</span>`);

function drawAnnots() {
  planner.annotMarkers.forEach((m) => m.remove());
  planner.annotMarkers.clear();
  for (const a of planner.annots) {
    const m = domMarker(a.lat, a.lon, { element: annotIconEl(a), draggable: true }).addTo(map);
    // MapLibre émet encore un `click` sur l'élément après un glisser : le drapeau évite
    // qu'un déplacement rouvre la bulle d'édition à l'arrivée.
    let dragged = false;
    m.on("dragstart", () => { dragged = true; });
    m.on("dragend", () => {
      const ll = m.getLngLat();
      a.lat = ll.lat;
      a.lon = ll.lng;
      renderAnnots(); // le km le long du tracé a changé, la liste et le profil suivent
      setTimeout(() => { dragged = false; }, 0);
    });
    m.getElement().addEventListener("click", (e) => {
      e.stopPropagation();
      if (dragged) return;
      openAnnotEdit(a);
    });
    planner.annotMarkers.set(a.id, m);
  }
  applyHidden();
}

// Repères projetés sur le tracé courant : km + écart. Au-delà d'ANNOT_NEAR_M le
// repère reste listé mais « hors itinéraire » — sans km inventé ni marque de profil.
function locatedAnnots() {
  return planner.annots.map((a) => {
    const p = planner.locate?.(a.lat, a.lon) || null;
    return { a, km: p && p.offM <= ANNOT_NEAR_M ? p.km : null, index: p?.index ?? null };
  });
}

// Heures de marche jusqu'au repère (Naismith partiel) : c'est la question que pose
// un « objectif dodo » — à quelle heure de marche j'y suis, pas juste à quel km.
function hoursToKm(km, index) {
  const r = planner.routed;
  if (km == null || !r?.eles || index == null) return null;
  const eles = r.eles.slice(0, index + 1);
  return hikeHours(km, computeGain(eles), computeLoss(eles));
}

function profileMarkers() {
  return locatedAnnots()
    .filter((x) => x.km != null)
    .map((x) => ({ km: x.km, icon: annotKind(x.a.kind).icon, label: x.a.note || annotKind(x.a.kind).label }));
}

function renderAnnots() {
  const box = el("plan-annots");
  const items = locatedAnnots()
    .sort((p, q) => (p.km ?? Infinity) - (q.km ?? Infinity));
  if (!items.length) {
    box.innerHTML = "";
  } else {
    box.innerHTML = items
      .map(({ a, km, index }) => {
        const d = annotKind(a.kind);
        const h = hoursToKm(km, index);
        const meta = [
          a.note ? d.label : null,
          km != null ? `km ${km.toFixed(1).replace(".", ",")}` : (planner.routed && !planner.routed.fallback ? "hors itinéraire" : null),
          h != null ? `≈ ${fmtDuration(h)} de marche` : null,
        ].filter(Boolean).join(" · ");
        return `<div class="annot-row" data-a="${a.id}">
          <span class="annot-ic">${icon(d.icon)}</span>
          <div class="annot-body">
            <span class="annot-name">${escapeHtml(a.note || d.label)}</span>
            ${meta ? `<span class="annot-meta">${escapeHtml(meta)}</span>` : ""}
          </div>
          <button class="annot-rm" data-arm="${a.id}" title="Supprimer ce repère" aria-label="Supprimer">✕</button>
        </div>`;
      })
      .join("");
  }
  planner.profile?.setMarkers(profileMarkers());
}

// ---------- Mutations (toutes passent par reroute) ----------
export function plannerAddPoint(latlng, name = null) {
  planner.waypoints.push({
    id: `w${++planner.seq}`,
    lat: latlng.lat,
    lon: latlng.lng,
    name,
  });
  commit();
  redraw();
  reroute();
  // Premier point posé = la carte devient l'outil de travail : la feuille se replie
  // d'elle-même (téléphone) pour libérer l'écran. Uniquement au PREMIER point — si on
  // l'a rouverte volontairement, les points suivants ne la referment pas dans le dos.
  if (planner.waypoints.length === 1) planner.sheetCollapse?.();
}

// Insertion d'un point SUR le tracé : on le glisse entre les deux points de passage dont le
// tronçon passe au plus près du doigt. Sans ça, ajouter un détour au milieu d'un long
// itinéraire obligeait à tout réordonner à la main.
function insertPointAt(latlng) {
  const wp = { id: `w${++planner.seq}`, lat: latlng.lat, lon: latlng.lng, name: null };
  const off = legsAlong(latLons()).map(({ track }) => matchTrack(track, cumulative(track), [wp.lat, wp.lon]).offM);
  planner.waypoints.splice(off.indexOf(Math.min(...off)) + 1, 0, wp);
  commit();
  redraw();
  reroute();
}

function removeWaypoint(id) {
  planner.waypoints = planner.waypoints.filter((w) => w.id !== id);
  commit();
  redraw();
  reroute();
}

function reverseRoute() {
  planner.waypoints.reverse();
  commit();
  redraw();
  reroute();
}

// ---------- Boucler l'itinéraire ----------
// Referme le parcours en revenant au point A par les sentiers : on AJOUTE une copie
// du premier waypoint en fin de liste et on recalcule.
const LOOP_EPS = 1e-4; // ~11 m : en deçà, départ et arrivée sont le même endroit

function isLooped() {
  const w = planner.waypoints;
  if (w.length < 3) return false;
  const a = w[0], z = w[w.length - 1];
  return Math.abs(a.lat - z.lat) < LOOP_EPS && Math.abs(a.lon - z.lon) < LOOP_EPS;
}

function closeLoop() {
  const first = planner.waypoints[0];
  if (!first || planner.waypoints.length < 2 || isLooped()) return;
  planner.waypoints.push({ id: `w${++planner.seq}`, lat: first.lat, lon: first.lon, name: first.name });
  commit();
  redraw();
  reroute();
}

// ---------- Calcul du tracé ----------
const latLons = () => planner.waypoints.map((w) => [w.lat, w.lon]);

// Un tour d'horloge suffit à réunir les changements faits d'un même geste.
function reroute() {
  clearTimeout(planner.timer);
  planner.timer = setTimeout(runRoute, 0);
}

// Le geste répond toujours : le tronçon nouveau est là tout de suite, en pointillé ; il se pose
// sur les sentiers dès qu'il est calculé ; les chiffres suivent, avec les altitudes.
async function runRoute() {
  planner.timer = null;
  planner.controller?.abort();
  const points = latLons();
  if (points.length < 2) {
    planner.routed = planner.locate = null;
    planner.routing = false;
    render();
    if (points.length) preload(points[0]);
    return;
  }
  const { signal } = planner.controller = new AbortController();
  planner.routing = true;
  renderList();
  renderState();
  try {
    const r = await trailRoute(points, { signal });
    if (signal.aborted) return; // une édition plus récente a pris la main
    redraw();
    r.eles = await elevationsAlong(r.track).catch(() => null);
    if (signal.aborted) return;
    planner.routed = r;
    planner.locate = trackLocator(r.track, r.distance);
  } catch (err) {
    if (signal.aborted) return;
    // Les tronçons manquants restent en pointillé et rien ne s'enregistre : un itinéraire faux
    // qui se croit vrai serait pire que pas d'itinéraire.
    planner.routed = { fallback: err.far ? "Trop loin : ajoutez un point entre les deux" : "Sans réseau : tracé non calculé" };
    planner.locate = null;
    if (!err.far) planner.timer = setTimeout(runRoute, RETRY_MS);
    redraw();
  }
  planner.routing = false;
  render();
  if (planner.frame) fitRoute();
  planner.frame = false;
  rateLegs(points, stillWanted, terrainArrived);
}

// Difficulté et revêtement arrivent du serveur, plus tard : sur le brouillon, ou sur
// l'itinéraire s'il est déjà enregistré.
const hasLeg = (points, a, b) => points.some((p, i) => i && `${points[i - 1]} ${p}` === `${a} ${b}`);
const stillWanted = (a, b) => hasLeg(latLons(), a, b) || hasLeg(planner.saved?.points || [], a, b);

function terrainArrived() {
  if (planner.active && planner.routed && !planner.routed.fallback && !planner.routing && !planner.timer) {
    planner.routed.ways = waysAlong(latLons());
    renderMetrics();
  }
  const { trail, points } = planner.saved || {};
  if (!trail || !state.imported.includes(trail)) return;
  trail.ways = waysAlong(points);
  trail.sac = rating({ ...trail, offKm: planner.saved.offKm });
  trail.updatedAt = Date.now();
  saveTraces(state.imported);
}

// Une pente douce ne dit rien d'un passage sans sentier : pas de cote inventée.
const rating = (r) => {
  const sac = sacRating(r);
  return sac.source === "pente" && r.offKm > OFF_MIN_KM ? { ...sac, level: null } : sac;
};

// ---------- Rendu carte ----------
let dropped = 0; // heure du dernier glisser : le navigateur peut encore envoyer un clic après

function drawLines(legs) {
  if (!planner.lines) {
    planner.lines = [drawTrack([]), drawTrack([], { dashArray: "7 9" })];
    // Cliquer SUR le tracé insère un point de passage (détour) : c'est `plannerCanvasClick`.
    // Sens carte → profil : longer le tracé du doigt/curseur déplace le curseur du
    // profil. Complète le contrat « carte ↔ profil » (l'autre sens est showCursorOnMap).
    for (const line of planner.lines) {
      line.on("mousemove", (e) => {
        const km = planner.profile?.kmNear(e.lngLat.lat, e.lngLat.lng);
        if (km != null) planner.profile.setCursorKm(km);
      });
      line.on("mouseout", () => planner.profile?.setCursorKm(null));
    }
  }
  planner.lines.forEach((line, i) => line.setData(legs.filter((l) => l.straight === !!i).map((l) => l.track)));
}

function redraw() {
  const legs = legsAlong(latLons());
  drawLines(legs);
  planner.markers.forEach((m) => m.remove());
  planner.markers.clear();
  planner.waypoints.forEach((w, i) => {
    const element = makeIcon("plan-wp", `<span title="Point">${letterOf(i)}</span>`);
    // Le point se montre là où passe le tracé : accroché au sentier le plus proche du doigt.
    const [lat, lon] = legs[i]?.track[0] || legs[i - 1]?.track[legs[i - 1].track.length - 1] || [w.lat, w.lon];
    const marker = domMarker(lat, lon, { element, draggable: true }).addTo(map);
    // Déplacer un point = le geste le plus direct pour corriger un itinéraire.
    marker.on("dragend", () => {
      dropped = performance.now();
      const ll = marker.getLngLat();
      w.lat = ll.lat;
      w.lon = ll.lng;
      w.name = null; // le point n'est plus le lieu nommé qu'on avait choisi
      commit();
      drawLines(legsAlong(latLons()));
      reroute();
    });
    // Cliquer un point de passage le RETIRE (choix utilisateur : le geste le plus court
    // pour corriger un mauvais ping — « annuler » le ramène).
    // En mode annotation, le clic pose un repère à cet endroit à la place.
    element.addEventListener("click", (e) => {
      e.stopPropagation();
      if (performance.now() - dropped < 400) return;
      if (planner.annotating) { openAnnotCreate(marker.getLngLat()); return; }
      if (closeAnnotPopup()) return;
      removeWaypoint(w.id);
    });
    planner.markers.set(w.id, marker);
  });
  applyHidden();
}

// Pendant la navigation, rien du brouillon ne reste sur la carte (ses panneaux sont
// masqués par .nav-active en CSS). Il n'est pas effacé : il revient à la fin.
export function setPlannerHidden(on) {
  planner.hidden = on;
  applyHidden();
}

function applyHidden() {
  const display = planner.hidden ? "none" : "";
  [...planner.markers.values(), ...planner.annotMarkers.values(), planner.cursor]
    .forEach((m) => m && (m.getElement().style.display = display));
  planner.lines?.flatMap((l) => l.hitLayers).forEach((id) =>
    map.getLayer(id) && map.setLayoutProperty(id, "visibility", planner.hidden ? "none" : "visible"));
}

// Survol du profil → point sur la carte principale. Même contrat que la fiche.
function showCursorOnMap(p) {
  if (!p) { planner.cursor?.remove(); planner.cursor = null; return; }
  if (!planner.cursor) {
    planner.cursor = domMarker(p.lat, p.lon, { element: makeIcon("map-cursor") }).addTo(map);
  } else {
    planner.cursor.setLngLat([p.lon, p.lat]);
  }
}

function fitRoute() {
  const points = legsAlong(latLons()).flatMap((l) => l.track);
  if (!points.length) return;
  planner.sheetCollapse?.(); // téléphone : la carte devant, sinon il ne reste rien à cadrer
  fitBoundsL(boundsOfLngLat(points.map(([lat, lon]) => [lon, lat])), { padding: freePadding(), maxZoom: 15 });
}

// Marges de cadrage : la partie de la carte que le panneau laisse voir.
function freePadding() {
  const bar = el("plan-bar");
  const mobile = window.innerWidth < 700;
  // Vue plein écran : le panneau borde à gauche, le dock (profil + stats) recouvre le
  // bas — le cadrage doit éviter les deux, sinon départ ou arrivée finissent dessous.
  // Padding de Leaflet (paddingTopLeft/BottomRight) traduit en {top,left,bottom,right}.
  const dock = el("plan-result").getBoundingClientRect();
  const dockH = dock.left > bar.getBoundingClientRect().left + bar.offsetWidth ? dock.height : 0;
  // Mobile : ce qui masque la carte n'est pas la feuille entière mais sa portion NON
  // repliée. Réduite, elle ne mange que la poignée + le bandeau — réserver sa hauteur
  // totale tasserait le tracé dans le tiers haut de l'écran pour rien.
  const sheetY = mobile ? parseFloat(getComputedStyle(bar).getPropertyValue("--sheet-y")) || 0 : 0;
  const sheetH = Math.max(0, (bar?.offsetHeight || 0) - sheetY);
  return mobile
    ? { top: 90, left: 30, bottom: sheetH + 30, right: 72 } // à droite, la colonne de boutons
    : { top: 72, left: (bar?.offsetWidth || 380) + 40, bottom: dockH + 40, right: 84 };
}

// ---------- Rendu panneau ----------
function renderList() {
  const box = el("plan-steps");
  if (!planner.waypoints.length) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = planner.waypoints
    .map(
      (w, i) => `<div class="plan-row" data-wp="${w.id}">
        <button class="plan-grip" data-drag aria-label="Réordonner">⠿</button>
        <span class="plan-letter">${letterOf(i)}</span>
        <span class="plan-name">${escapeHtml(w.name || `${w.lat.toFixed(4)}, ${w.lon.toFixed(4)}`)}</span>
        <button class="plan-rm" data-rm="${w.id}" title="Retirer ce point" aria-label="Retirer">✕</button>
      </div>`
    )
    .join("");
}

// Les 4 chiffres, rendus une fois et posés à deux endroits : le dock bas (Mac) et le
// bandeau de la feuille (téléphone), qui est la seule partie visible quand elle est
// réduite. Même balisage des deux côtés — le CSS masque celui qui ne sert pas.
function metricsHtml(dist, hours, gain, loss) {
  const fr = (v) => v.toLocaleString("fr-FR");
  return (
    `<div class="dock-stat big"><span>${fr(dist)}<small> km</small></span><label>Distance</label></div>` +
    `<div class="dock-stat big"><span>${fmtDuration(hours)}</span><label>Durée est.</label></div>` +
    `<div class="dock-stat"><span>${gain != null ? fr(gain) : "—"}<small> m</small></span><label>Dénivelé +</label></div>` +
    `<div class="dock-stat"><span>${loss != null ? fr(loss) : "—"}<small> m</small></span><label>Dénivelé −</label></div>`
  );
}

function renderMetrics() {
  const box = el("plan-result");
  const r = planner.routed;
  if (!r || r.fallback) {
    box.classList.add("hidden");
    el("plan-sac").classList.add("hidden");
    el("plan-bar").classList.remove("has-route");
    planner.sheetRefit?.();
    planner.profile?.destroy();
    planner.profile = null;
    clearTimeout(planner.wxTimer);
    planner.wx?.destroy();
    planner.wx = null;
    planner.cond?.destroy();
    planner.cond = null;
    planner.cursor?.remove();
    planner.cursor = null;
    return;
  }
  const gain = r.eles ? computeGain(r.eles) : null;
  const loss = r.eles ? computeLoss(r.eles) : null;
  const dist = Math.round(r.distance * 10) / 10;
  const hours = hikeHours(dist, gain, r.eles ? computeLoss(r.eles) : null);
  const stats = metricsHtml(dist, hours, gain, loss);
  el("plan-metrics").innerHTML = stats;
  el("plan-peek").innerHTML = stats;
  el("plan-bar").classList.add("has-route");

  // Profil du dock bas : large, non compact — c'est la pièce maîtresse de la vue
  // plein écran (survol lié à la carte, glisser pour zoomer, bande de revêtement,
  // repères personnels). `track` et `eles` coïncident, l'axe kilométrique est exact.
  planner.profile?.destroy();
  planner.profile = null;
  const mobile = window.innerWidth <= 700 || window.innerHeight <= 500;
  if (r.eles) {
    planner.profile = createProfile(el("plan-profile"), {
      eles: r.eles, track: r.track, ways: r.ways, totalKm: r.distance,
      height: mobile ? 84 : 128, compact: mobile, onHover: showCursorOnMap,
      annotate: (km) => planner.wx?.annotate(km) || "",
      markers: profileMarkers(),
    });
  } else {
    el("plan-profile").innerHTML = "";
  }

  // Météo à l'heure de passage, débouncée : pendant l'édition (glisser d'un marqueur,
  // enchaînement de points) chaque route aboutie ne déclenche pas son appel météo —
  // seul l'itinéraire resté stable 800 ms est interrogé. hikeweather cache par
  // (points, horizon) : rouvrir le même tracé ne refait pas de réseau.
  //
  // Téléphone : PAS de météo ici. La feuille doit tenir sous le pouce et la fiche
  // complète porte déjà les mêmes bandeaux — les empiler ici allongeait le panneau
  // d'un écran entier pour une information qu'on relit de toute façon après
  // enregistrement (et coûtait un appel Open-Meteo à chaque retouche du tracé).
  clearTimeout(planner.wxTimer);
  planner.wx?.destroy();
  planner.wx = null;
  planner.cond?.destroy();
  planner.cond = null;
  if (r.eles && !mobile) {
    planner.wxTimer = setTimeout(() => {
      planner.wx = createRouteWeather(el("plan-wx"), { id: "plan-en-cours" }, {
        eles: r.eles, track: r.track, totalKm: r.distance, cells: 5,
      });
      planner.cond = createRouteConditions(el("plan-cond"), { id: "plan-en-cours" }, {
        eles: r.eles, track: r.track, totalKm: r.distance, cells: 5,
      });
    }, 800);
  } else {
    el("plan-wx").innerHTML = "";
    el("plan-cond").innerHTML = "";
  }

  const sac = rating(r);
  const pill = el("plan-sac");
  if (sac.level) {
    // La provenance est affichée avec la cote, jamais tue : `sac_scale` est très
    // inégal dans OSM et une cote estimée qui se présente comme sûre est un piège.
    pill.innerHTML =
      `<span class="plan-sac-level">${sac.level}</span>` +
      `<span class="plan-sac-src">${sac.estimated
        ? (sac.source === "pente" ? "estimé d'après la pente" : `estimé — ${Math.round(sac.coverage * 100)} % coté`)
        : `d'après OSM · ${Math.round(sac.coverage * 100)} %`}</span>`;
    pill.title = `${SAC_LABEL[sac.level]} — ${sac.source === "osm"
      ? `cotation OSM sur ${Math.round(sac.coverage * 100)} % du parcours`
      : "estimation d'après la pente, plafonnée à T4"}`;
    pill.classList.toggle("estimated", sac.estimated);
    pill.classList.remove("hidden");
  } else {
    pill.classList.add("hidden");
  }
  box.classList.remove("hidden");
  // Le bandeau vient d'apparaître (ou le profil de changer) : la feuille réduite s'est
  // agrandie sous le pli et son décalage est périmé — on la recale sur la nouvelle hauteur.
  planner.sheetRefit?.();
}

function render() {
  renderList();
  renderMetrics();
  renderAnnots(); // le tracé a pu changer : km / temps de marche des repères à jour
  renderState();
}

// Où en est le tracé, et ce qu'on peut faire. Au téléphone la ligne d'état tient la place des
// chiffres tant qu'il n'y en a pas : elle reste lisible feuille réduite.
function renderState() {
  const n = planner.waypoints.length, r = planner.routed, ready = !!r && !r.fallback;
  const msg = !n ? ""
    : planner.routing ? "Calcul du tracé…"
    : n < 2 ? "Placez le point suivant"
    : r?.fallback ? r.fallback
    : r?.offKm > OFF_MIN_KM ? `Hors sentier : ${r.offKm.toFixed(1).replace(".", ",")} km, en pointillé` : "";
  const status = el("plan-status");
  status.textContent = msg;
  status.classList.toggle("hidden", !msg);
  if (!ready) el("plan-peek").textContent = msg;
  el("plan-peek").classList.toggle("hidden", !n);
  el("plan-quick").classList.toggle("hidden", !n);
  el("plan-bar").classList.toggle("drafting", n > 0);
  el("plan-bar").classList.toggle("busy", planner.routing);
  el("plan-undo").disabled = !planner.hIndex;
  for (const id of ["plan-save", "plan-keep", "plan-gpx", "plan-share"]) el(id).disabled = !ready || planner.routing;
  el("plan-search").placeholder = n ? "Ajouter un point…" : "Touchez la carte ou cherchez…";
  el("plan-reverse").disabled = n < 2;
  // Rien à outiller tant qu'aucun point n'est posé : la rangée s'efface plutôt que de
  // présenter deux boutons morts.
  el("plan-tools").classList.toggle("hidden", !n);
  // « Boucler » n'a de sens qu'à partir du 2e point (avec un seul, il n'y a rien à
  // refermer) et disparaît dès que le parcours revient à son départ.
  el("plan-loop-fab").classList.toggle("hidden", n < 2 || isLooped());
  planner.sheetRefit?.();
}

// ---------- Réordonnancement par glisser ----------
// Pointer events et non HTML5 drag-and-drop : ce dernier est inutilisable au doigt,
// or la contrainte mobile ≤ 700 px vaut ici comme partout.
function initReorder() {
  const listEl = el("plan-steps");
  listEl.addEventListener("pointerdown", (e) => {
    const grip = e.target.closest("[data-drag]");
    if (!grip) return;
    e.preventDefault();
    const id = grip.closest("[data-wp]")?.dataset.wp;
    if (!id) return;
    document.body.classList.add("plan-dragging");

    const move = (ev) => {
      const rows = [...listEl.querySelectorAll("[data-wp]")];
      const over = rows.find((row) => {
        const b = row.getBoundingClientRect();
        return ev.clientY >= b.top && ev.clientY <= b.bottom;
      });
      if (!over || over.dataset.wp === id) return;
      const from = planner.waypoints.findIndex((w) => w.id === id);
      const to = planner.waypoints.findIndex((w) => w.id === over.dataset.wp);
      if (from < 0 || to < 0) return;
      planner.waypoints.splice(to, 0, planner.waypoints.splice(from, 1)[0]);
      renderList();
      redraw(); // les lettres des marqueurs suivent l'ordre en direct
    };
    const startOrder = planner.waypoints.map((w) => w.id).join();
    const up = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.body.classList.remove("plan-dragging");
      if (planner.waypoints.map((w) => w.id).join() !== startOrder) commit(); // seulement si l'ordre a bougé
      reroute();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  });

  listEl.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-rm]");
    if (rm) removeWaypoint(rm.dataset.rm);
  });
}

// ---------- Sauvegarde ----------
// Nom par défaut tiré des extrémités quand elles viennent du géocodeur
// (« Chamonix → Montenvers » vaut mieux que « Itinéraire 6,5 km »).
function defaultName(dist) {
  const first = planner.waypoints[0]?.name;
  const last = planner.waypoints[planner.waypoints.length - 1]?.name;
  if (first && last && first !== last) return `${first} → ${last}`;
  if (first) return `${first} — boucle`;
  return `Itinéraire ${dist.toLocaleString("fr-FR")} km — ${new Date().toLocaleDateString("fr-FR")}`;
}

// Repères embarqués avec leur km figé (au moment de la sauvegarde, ou de l'export/
// partage d'un brouillon non enregistré) : la fiche n'a pas besoin de re-projeter.
// Partagé par `savePlan` et `plannerDraft` (S-V2-PARTAGE — GPX/lien depuis un
// brouillon en cours d'édition, avant tout « Enregistrer »).
function plannerPois() {
  return planner.annots.map((a) => {
    const p = planner.locate?.(a.lat, a.lon);
    return {
      kind: a.kind,
      note: a.note || "",
      lat: a.lat,
      lon: a.lon,
      km: p && p.offM <= ANNOT_NEAR_M ? Math.round(p.km * 10) / 10 : null,
    };
  });
}

// Objet léger, NON persisté, pour l'export GPX / le partage d'un itinéraire en cours
// d'édition (`#plan-gpx`/`#plan-share`) : mêmes champs que `savePlan` lit `trailToGPX`/
// `shareTrail` (name, waypoints, track, segments, pois) — rien n'est écrit en base tant
// que l'utilisateur n'a pas cliqué « Enregistrer ».
function plannerDraft() {
  const r = planner.routed;
  if (!r || r.fallback) return null;
  return {
    name: defaultName(Math.round(r.distance * 10) / 10),
    waypoints: planner.waypoints.map((w) => ({ lat: w.lat, lon: w.lon, name: w.name ?? null })),
    track: r.track,
    segments: [r.track],
    pois: plannerPois(),
  };
}

function savePlan() {
  const r = planner.routed;
  if (!r || r.fallback || planner.routing) return;
  // Réédition (« Modifier le tracé ») : on écrase l'itinéraire d'origine plutôt que d'en
  // créer un nouveau. On capture l'existant AVANT exitPlanner, qui remet editId à null.
  const existing = planner.editId ? state.imported.find((t) => t.id === planner.editId) : null;
  const gain = r.eles ? computeGain(r.eles) : null;
  const loss = r.eles ? computeLoss(r.eles) : null;
  const altMax = r.eles ? Math.round(highest(r.eles)) : null;
  const dist = Math.round(r.distance * 10) / 10;
  const hours = hikeHours(dist, gain, loss);
  const sac = rating(r);
  const track = r.track;
  const pois = plannerPois();
  const trail = {
    id: existing ? existing.id : `plan-${Date.now()}`,
    imported: true,
    custom: true,
    updatedAt: Date.now(), // S-V2-SYNC : réconciliation « dernier écrit gagne » par tracé
    // Invariant tenu dans toute l'app : eles.length === track.length, sinon absent.
    // Le respecter débloque gratuitement le profil de la fiche (ensureElevation
    // court-circuite), la 3D et le profil hors-ligne.
    eles: r.eles && r.eles.length === track.length ? r.eles.map((e) => Math.round(e)) : undefined,
    // Réédition : le nom (et le favori, porté par l'id) survivent à la modification —
    // « Modifier le tracé » change le parcours, pas l'identité. Un nouveau plan tire son
    // nom des extrémités.
    name: existing ? existing.name : defaultName(dist),
    // Points de passage conservés tels quels : c'est ce qui rend l'itinéraire réédition-fidèle
    // (« Modifier » le rouvrira exactement sur ces points, sans reconstruction).
    waypoints: planner.waypoints.map((w) => ({ lat: w.lat, lon: w.lon, name: w.name ?? null })),
    own: r.own,
    location: "Itinéraire planifié",
    region: "Mes itinéraires",
    difficulty: "personnalisé",
    type: "itinéraire",
    days: null,
    bivouac: false,
    distance: dist,
    elevationGain: gain,
    elevationLoss: loss,
    altMax,
    duration: fmtDuration(hours),
    // `sac` et `ways` sont des champs neufs : ils transitent en IndexedDB sans
    // changement de schéma (structured-clone) et évitent à S-PLAN-B de re-router un
    // tracé déjà enregistré pour colorer son revêtement.
    sac,
    ways: r.ways,
    // `pois` suit le même chemin que `sac`/`ways` : champ neuf, structured-clone,
    // aucune migration IndexedDB. La fiche le rejoue (carte, profil, liste).
    pois,
    center: track[Math.floor(track.length / 2)],
    gradient: "linear-gradient(135deg, #3a3a40, #6a6a72)",
    description:
      `Itinéraire planifié le ${new Date().toLocaleDateString("fr-FR")} par ` +
      `${planner.waypoints.length} points de passage, ${dist.toLocaleString("fr-FR")} km` +
      (gain != null ? ` · ${gain} m D+ · ${loss} m D−` : "") +
      (r.offKm < r.distance - OFF_MIN_KM ? `, suivant les sentiers` : "") +
      (r.offKm > OFF_MIN_KM ? ` · ${r.offKm.toFixed(1).replace(".", ",")} km hors sentier` : "") +
      (pois.length ? ` · ${pois.length} repère${pois.length > 1 ? "s" : ""} personnel${pois.length > 1 ? "s" : ""}` : "") +
      `.`,
    eau: "—",
    bivouacSpot: "—",
    periode: "—",
    track,
    segments: [track],
  };
  if (existing?.edited) {
    const { location, difficulty, description } = existing;
    Object.assign(trail, { location, difficulty, description, edited: true });
  }
  if (existing) {
    // Remplacement en place : garde la position de l'itinéraire dans « Mes itinéraires ».
    const idx = state.imported.findIndex((t) => t.id === existing.id);
    if (idx >= 0) state.imported[idx] = trail; else state.imported.unshift(trail);
  } else {
    state.imported.unshift(trail);
  }
  saveTraces(state.imported);
  addMarker(trail); // idempotent : remplace le marqueur de même id (cas réédition)
  planner.saved = { trail, points: latLons(), offKm: r.offKm };
  exitPlanner();
  renderAll();
  selectTrail(trail.id);
  toast(existing ? "Itinéraire modifié." : "Itinéraire enregistré.", { type: "success" });
}

// ---------- Réédition d'un itinéraire existant (« Modifier le tracé ») ----------
// Depuis « Mes itinéraires » : on réamorce le planificateur avec les points de passage de
// l'itinéraire, et l'enregistrement écrase l'itinéraire d'origine (même id → favori et
// pack hors-ligne conservés). Les circuits planifiés portent leurs waypoints exacts ;
// pour un GPX ou un ancien circuit sans waypoints, on reconstruit des ancres depuis le tracé.
function seedWaypoints(trail) {
  if (Array.isArray(trail.waypoints) && trail.waypoints.length >= 2) {
    return trail.waypoints.map((w, i) => ({
      id: `w${i + 1}`, lat: w.lat, lon: w.lon, name: w.name ?? null,
    }));
  }
  const track = trail.track || trackOf(trail) || [];
  if (track.length < 2) return [];
  const n = Math.min(8, track.length);           // ancres éditables, sans sur-contraindre
  const step = (track.length - 1) / (n - 1);
  const out = [];
  for (let i = 0; i < n; i++) {
    const [lat, lon] = track[Math.round(i * step)];
    out.push({ id: `w${i + 1}`, lat, lon, name: null });
  }
  return out;
}

// Bascule le libellé du panneau/bouton entre « planifier » (nouveau) et « modifier »
// (réédition), pour que l'utilisateur sache qu'il écrase l'itinéraire d'origine.
function setEditingChrome(editing, name = "") {
  const bar = el("plan-bar");
  const title = bar.querySelector(".plan-title");
  const lead = bar.querySelector(".plan-lead");
  const save = el("plan-save");
  if (editing) {
    if (title) title.textContent = "Modifier l'itinéraire";
    if (lead) lead.textContent = name ? `« ${name} »` : "";
    if (save) save.textContent = "Enregistrer les modifications";
  } else {
    if (title) title.textContent = "Nouvel itinéraire";
    if (lead) lead.textContent = "";
    if (save) save.textContent = "Enregistrer";
  }
}

// Ouvre le panneau sur un brouillon : vide, un itinéraire à modifier, ou celui d'avant un
// rafraîchissement. `low` : au téléphone, feuille réduite, la carte devant.
function enterPlanner(draft, low) {
  closeDetail();
  Object.assign(planner, draft, { active: true });
  // Même leçon qu'en S-BOUCLES : on masque la liste de résultats et la barre de
  // recherche, sinon le panneau surgit par-dessus la carte (« la page saute »).
  document.body.classList.add("loops-active");
  el("plan-bar").classList.remove("hidden");
  openOverlay("plan", leavePlanner);
  planner.sheetReset?.(); // jamais en position réduite héritée
  el("sheet-planner").classList.add("active");
  setEditingChrome(!!planner.editId, planner.title);
  drawAnnots();
  redraw();
  render();
  if (low) planner.sheetCollapse?.();
  if (planner.waypoints.length) reroute();
}

// Rester où l'on était (session.js) : `null` si le panneau est fermé.
const DRAFT = ["editId", "title", "waypoints", "seq", "annots", "aSeq", "savedAnnots", "history", "hIndex"];
export const plannerState = () => planner.active ? {
  low: el("plan-bar").classList.contains("sheet-collapsed"),
  draft: Object.fromEntries(DRAFT.map((k) => [k, planner[k]])),
  legs: keptLegs(latLons()), // ce qui est déjà calculé revient sans réseau
} : null;

export function resumePlanner({ draft, legs, low }) {
  restoreLegs(draft.waypoints.map((w) => [w.lat, w.lon]), legs);
  enterPlanner(draft, low);
}

export function openPlannerForEdit(trail) {
  if (!trail) return;
  const wps = seedWaypoints(trail);
  if (wps.length < 2) { toast("Tracé non modifiable : trop peu de points.", { type: "error" }); return; }
  if (leavePlanner() === false) return; // un autre brouillon est gardé
  switchTab("carte");     // le planificateur vit dans l'onglet Carte
  // Son tracé reste tel quel : seuls les tronçons qu'on touche seront recalculés.
  const track = trail.track || trackOf(trail);
  if (track?.length > 1) seedLegs(wps.map((w) => [w.lat, w.lon]), track, trail.ways);
  // Repères personnels rejoués (ils survivent à l'édition, comme dans savePlan → pois).
  const annots = (trail.pois || []).map((p, i) => ({
    id: `a${i + 1}`, kind: p.kind, lat: p.lat, lon: p.lon, note: p.note || "",
  }));
  enterPlanner({
    editId: trail.id, title: trail.name, waypoints: wps, seq: wps.length,
    annots, aSeq: annots.length, savedAnnots: JSON.stringify(annots),
    history: [wps.map((w) => ({ ...w }))], // le fond de pile « annuler » est l'itinéraire chargé
  }, true);

  fitRoute();
}

// Croix, retour, autre itinéraire à modifier : un brouillon ne part jamais sans question.
function leavePlanner() {
  if (!planner.active) return true;
  const draft = (planner.editId ? planner.hIndex > 0 : planner.waypoints.length > 1)
    || JSON.stringify(planner.annots) !== planner.savedAnnots;
  if (draft && !confirm(planner.editId ? "Abandonner les modifications ?" : "Abandonner cet itinéraire ?")) return false;
  exitPlanner();
  return true;
}

function exitPlanner() {
  planner.active = false;
  planner.editId = null;
  planner.title = "";
  setEditingChrome(false);
  planner.waypoints = [];
  planner.routed = null;
  planner.locate = null;
  planner.routing = false;
  planner.controller?.abort();
  clearTimeout(planner.timer);
  planner.timer = null;
  closeAnnotPopup();
  planner.lines?.forEach((l) => l.remove());
  planner.lines = null;
  planner.markers.forEach((m) => m.remove());
  planner.markers.clear();
  setAnnotating(false);
  planner.annots = [];
  planner.savedAnnots = "[]";
  planner.annotMarkers.forEach((m) => m.remove());
  planner.annotMarkers.clear();
  el("plan-annots").innerHTML = "";
  planner.suggest?.clear();
  planner.profile?.destroy();
  planner.profile = null;
  clearTimeout(planner.wxTimer);
  planner.wx?.destroy();
  planner.wx = null;
  planner.cursor?.remove();
  planner.cursor = null;
  planner.history = [[]];
  planner.hIndex = 0;
  el("plan-loop-fab").classList.add("hidden");
  document.body.classList.remove("loops-active");
  planner.sheetReset?.();
  el("plan-bar").classList.remove("has-route", "drafting", "busy");
  el("plan-bar").classList.add("hidden");
  el("sheet-planner").classList.remove("active");
  closeOverlay("plan");
}

// ---------- Bottom-sheet glissable (mobile) ----------
// Sur téléphone le panneau occupe l'écran : on doit pouvoir le tirer vers le bas pour
// dégager la carte en grand, puis le remonter. Deux crans (ouvert / réduit), le doigt
// colle au panneau pendant le geste, snap au relâchement selon la position et l'élan.
// Desktop (panneau latéral, carte déjà visible à côté) : le geste ne s'arme jamais.
function initSheet() {
  const panel = el("plan-bar");
  const grip = el("plan-sheet-grip");
  const head = panel.querySelector(".plan-panel-head");
  const isMobile = () => window.matchMedia("(max-width: 700px)").matches;

  let dragging = false, moved = false, startY = 0, baseY = 0, curY = 0, maxY = 0;
  let lastY = 0, lastT = 0, vel = 0;

  // Portion laissée visible en position réduite : l'en-tête tant qu'aucun point n'est posé, puis
  // les chiffres (ou l'état du calcul) et les gestes de base — fermer, annuler, enregistrer.
  const peek = () => {
    const last = planner.waypoints.length ? el("plan-quick") : head;
    return last.offsetTop + last.offsetHeight + 12;
  };
  const setY = (y) => { curY = y; panel.style.setProperty("--sheet-y", `${y}px`); };
  const collapse = () => { panel.classList.add("sheet-collapsed"); setY(maxY); };
  const expand = () => { panel.classList.remove("sheet-collapsed"); setY(0); };

  // Réarme à « ouvert » à chaque ouverture du planificateur (et purge l'inline style
  // hérité si on repasse desktop).
  planner.sheetReset = () => { panel.classList.remove("sheet-collapsed", "sheet-dragging"); panel.style.removeProperty("--sheet-y"); curY = 0; };

  // Repli programmé (premier point posé) : mêmes crans que le geste, pas d'état à part.
  planner.sheetCollapse = () => {
    if (!isMobile() || dragging || panel.classList.contains("sheet-collapsed")) return;
    maxY = Math.max(0, panel.offsetHeight - peek());
    collapse();
  };

  // La feuille repliée est calée sur sa hauteur d'alors ; le routage qui arrive ensuite
  // fait pousser le bandeau, le profil et le dock. Sans recalage, le bandeau se
  // retrouverait à moitié sous le pli — ou flottant au-dessus du bas de l'écran.
  // Sans animation : le contenu pousse vers le bas, ce qu'on voit ne doit pas bouger.
  planner.sheetRefit = () => {
    if (!isMobile() || dragging || !panel.classList.contains("sheet-collapsed")) return;
    maxY = Math.max(0, panel.offsetHeight - peek());
    if (maxY === curY) return;
    panel.classList.add("sheet-dragging");
    setY(maxY);
    panel.getBoundingClientRect(); // pris en compte avant de rétablir l'animation
    panel.classList.remove("sheet-dragging");
  };

  // Le contenu ne grandit pas d'un coup : le profil se dessine, la ligne d'état apparaît,
  // les repères s'ajoutent — chacun après le rendu qui l'a déclenché. Recaler une seule
  // fois depuis renderMetrics laissait donc filer tout ce qui poussait ensuite ; on suit
  // la hauteur réelle. (Poser --sheet-y ne change que le transform : pas de boucle.)
  new ResizeObserver(() => planner.sheetRefit()).observe(panel);

  const onDown = (e) => {
    if (!isMobile() || dragging) return;
    // Un appui sur ✕ (ou tout autre bouton de l'en-tête) ne doit pas armer le glissement.
    if (e.target.closest("button") && !e.target.closest("#plan-sheet-grip")) return;
    dragging = true; moved = false;
    startY = lastY = e.clientY; lastT = performance.now();
    baseY = curY;
    maxY = Math.max(0, panel.offsetHeight - peek());
    panel.classList.add("sheet-dragging");
    grip.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e) => {
    if (!dragging) return;
    const dy = e.clientY - startY;
    if (Math.abs(dy) > 4) moved = true;
    setY(Math.min(maxY, Math.max(0, baseY + dy)));
    const now = performance.now();
    if (now > lastT) { vel = (e.clientY - lastY) / (now - lastT); lastY = e.clientY; lastT = now; }
    if (moved) e.preventDefault(); // pas de scroll de page pendant qu'on tire la feuille
  };
  const onUp = (e) => {
    if (!dragging) return;
    dragging = false;
    panel.classList.remove("sheet-dragging");
    if (!moved) { // simple tap sur la poignée ou les chiffres = bascule ouvert/réduit
      if (e.target.closest("#plan-sheet-grip, #plan-peek")) panel.classList.contains("sheet-collapsed") ? expand() : collapse();
      return;
    }
    // L'élan tranche ; sinon la moitié parcourue décide.
    (vel > 0.35 || (vel >= -0.35 && curY > maxY * 0.4)) ? collapse() : expand();
  };

  for (const zone of [grip, head, el("plan-peek")]) zone.addEventListener("pointerdown", onDown);
  document.addEventListener("pointermove", onMove, { passive: false });
  document.addEventListener("pointerup", onUp);
  document.addEventListener("pointercancel", () => { if (dragging) { dragging = false; panel.classList.remove("sheet-dragging"); } });
  // Clavier : la poignée est un contrôle, Entrée/Espace la basculent.
  grip.addEventListener("keydown", (e) => {
    if (!isMobile() || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    maxY = Math.max(0, panel.offsetHeight - peek());
    panel.classList.contains("sheet-collapsed") ? expand() : collapse();
  });
  window.addEventListener("resize", () => { if (!isMobile()) planner.sheetReset(); });
}

export function initPlanner() {
  initReorder();
  initSheet();

  // Deuxième instance du géocodeur Nominatim (la première sert la recherche carte).
  // Les deux ne sont jamais actives ensemble : le planificateur masque la barre de
  // recherche via `loops-active` → la politique ≤ 1 req/s reste tenue.
  planner.suggest = createGeoSuggest({
    input: el("plan-search"),
    box: el("plan-suggest"),
    container: el("plan-search-wrap"),
    onPick(r) {
      planner.suggest.clear();
      plannerAddPoint({ lat: r.lat, lng: r.lon }, r.name);
      // Au téléphone, clavier et feuille se rangent : le lieu choisi se voit sur la carte.
      const touch = window.matchMedia("(pointer: coarse)").matches;
      if (touch) { el("plan-search").blur(); planner.sheetCollapse?.(); }
      setTimeout(() => {
        if (!planner.active) return;
        if (planner.waypoints.length > 1) fitRoute();
        else map.easeTo({ center: [r.lon, r.lat], zoom: Math.max(map.getZoom(), 13) });
      }, 350); // le temps que le clavier rende la place
      planner.frame = planner.waypoints.length > 1; // recadré une fois le tracé calculé
    },
  });

  el("sheet-planner").addEventListener("click", () => (planner.active ? leavePlanner() : enterPlanner({}, false)));

  el("plan-annot").addEventListener("click", () => setAnnotating(!planner.annotating));

  el("plan-reverse").addEventListener("click", reverseRoute);
  el("plan-loop-fab").addEventListener("click", closeLoop);
  for (const id of ["plan-cancel", "plan-quit"]) el(id).addEventListener("click", leavePlanner);
  for (const id of ["plan-save", "plan-keep"]) el(id).addEventListener("click", savePlan);
  el("plan-undo").addEventListener("click", undo);
  map.on("zoomstart", onZoomTap);
  // Le réseau revient : le tracé resté en suspens se calcule.
  window.addEventListener("online", () => { if (planner.active && planner.routed?.fallback) reroute(); });
  el("plan-gpx").addEventListener("click", () => { const d = plannerDraft(); if (d) downloadGPX(d); });
  el("plan-share").addEventListener("click", () => { const d = plannerDraft(); if (d) shareTrail(d); });
  el("plan-fit").addEventListener("click", fitRoute);

  // Raccourcis clavier (usage Mac depuis le bureau) — inactifs dès qu'on saisit du
  // texte, pour ne pas voler ⌘Z à la zone de recherche ou aux notes.
  document.addEventListener("keydown", (e) => {
    if (!planner.active) return;
    const tag = e.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || e.target.isContentEditable) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    }
  });

  // Liste des repères : la ligne recentre la carte et rouvre la bulle, ✕ supprime.
  el("plan-annots").addEventListener("click", (e) => {
    const rm = e.target.closest("[data-arm]");
    if (rm) { removeAnnot(rm.dataset.arm); return; }
    const row = e.target.closest("[data-a]");
    if (!row) return;
    const a = planner.annots.find((x) => x.id === row.dataset.a);
    if (!a) return;
    planner.sheetCollapse?.(); // au téléphone, la bulle serait sous la feuille
    map.panTo([a.lon, a.lat]);
    openAnnotEdit(a);
  });
}
