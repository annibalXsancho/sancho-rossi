// Sancho Rossi — planificateur d'itinéraires (S-PLAN-A), remplace builder.js
//
// Rupture de modèle avec l'ancien traceur : `waypoints` est la SOURCE DE VÉRITÉ
// UNIQUE et toute mutation (ajout, déplacement, réordonnancement, suppression,
// inversion) recalcule l'itinéraire ENTIER en un seul appel BRouter.
//
// builder.js routait par paires : chaque clic reliait le nouveau point au précédent
// et empilait une « étape », sans jamais recalculer. C'est ce qui rendait tout le
// reste impossible — supprimer un point du milieu retirait l'étape mais laissait les
// waypoints désynchronisés, et l'annulation devait deviner quoi dépiler. Ici,
// réordonner / déplacer / supprimer sont le même geste : muter le tableau, re-router.
//
// Périmètre A : waypoints éditables, routage, métriques (dist / durée / D+ / D− /
// SAC), sauvegarde first-class. Le profil interactif (survol lié à la carte, zoom au
// glisser, coloration par revêtement) et annuler/refaire sont le périmètre B.
import { icon } from "./icons.js";
import { state, trackOf } from "./state.js";
import { map, addMarker, drawTrack, domMarker, makeIcon, fitBoundsL, flyToL, revealL, revealBox } from "./map.js";
import { toast } from "./toast.js";
import { renderAll, selectTrail, downloadGPX } from "./trails.js";
import { shareTrail } from "./share.js";
import { closeDetail } from "./detail.js";
import { switchTab } from "./ui.js";
import { openPanel, closePanel } from "./panels.js";
import { openOverlay, closeOverlay } from "./overlay.js";
import { createSheet, isPhone } from "./sheet.js";
import { saveTraces } from "./storage.js";
import { brouterRoute } from "./brouter.js";
import { createGeoSuggest } from "./geosearch.js";
import { createProfile } from "./profile.js";
import { createRouteWeather } from "./hikeweather.js";
import { createRouteConditions } from "./conditions.js";
import { ANNOT_KINDS, annotKind, ANNOT_NEAR_M, trackLocator, legIndex } from "./annotations.js";
import {
  computeGain, computeLoss, hikeHours, fmtDuration, fmtKm, fmtM, figure, stat, sacRating, SAC_LABEL,
} from "./metrics.js";

const REROUTE_DEBOUNCE_MS = 250; // coalesce les éditions rapprochées (glisser, réordonner)
const HISTORY_MAX = 60;

export const planner = {
  active: false,
  editId: null,    // id de l'itinéraire réédité (« Modifier le tracé ») — null = nouveau plan
  waypoints: [],   // [{ id, lat, lon, name }] — ordre de passage, source de vérité
  routed: null,    // { track, eles, distance, ascend, ways, fallback? }
  routing: false,
  seq: 0,
  trackLine: null, // poignée du tracé routé (map.js) — sert au hit-test d'insertion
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
  savedAnnots: "[]", // tels qu'à l'ouverture : un repère ajouté ne se perd pas sans question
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
  if (closeBubble()) return;
  plannerAddPoint(latlng, name);
}

// Clic sur le canevas (pas sur un marqueur) : le planificateur tranche seul entre insérer
// un point SUR le tracé (détour) et l'ajouter en bout de course. MapLibre fait remonter le
// clic de la carte ET des couches ensemble — plutôt que de compter sur l'ordre des
// écouteurs (fragile), on hit-teste ici la couche de tracé avec `e.point`.
export function plannerCanvasClick(e) {
  const latlng = e.lngLat;
  if (planner.annotating) { openAnnotCreate(latlng); return; }
  if (closeBubble()) return;
  const line = planner.trackLine;
  if (line && planner.routed && !planner.routed.fallback) {
    const layers = line.hitLayers.filter((id) => map.getLayer(id));
    if (layers.length && map.queryRenderedFeatures(e.point, { layers }).length) {
      insertPointAt(latlng);
      return;
    }
  }
  plannerAddPoint(latlng);
}

// Bulle d'un repère : une seule à la fois, toujours au-dessus du point, entière à l'écran.
// Toucher la carte ou le retour la referme ; vrai si elle était ouverte.
let bubble = null;
function closeBubble() {
  if (!bubble) return false;
  bubble.remove();
  bubble = null;
  closeOverlay("bulle");
  return true;
}

function openBubble({ lng, lat }, content, offset) {
  closeBubble();
  const pop = bubble = new maplibregl.Popup({
    className: "annot-popup", anchor: "bottom", offset, closeButton: false, closeOnClick: false, maxWidth: "none",
  }).setLngLat([lng, lat]).setDOMContent(content).addTo(map);
  openOverlay("bulle", closeBubble);
  const show = () => {
    if (bubble !== pop) return;
    const at = map.getContainer().getBoundingClientRect(), r = content.parentElement.getBoundingClientRect();
    revealBox({ left: r.left - at.left, right: r.right - at.left, top: r.top - at.top, bottom: r.bottom - at.top },
      isPhone() ? { left: 8, right: 64 } : {});
  };
  map.isMoving() ? map.once("moveend", show) : show();
}

function setAnnotating(on) {
  if (planner.annotating === on) return;
  planner.annotating = on;
  on ? openOverlay("pose", () => setAnnotating(false)) : closeOverlay("pose");
  document.body.classList.toggle("plan-annotating", on);
  el("plan-annot").classList.toggle("active", on);
  if (on && isPhone()) sheet.collapse(); // la carte devant : c'est elle qu'on touche
  paintTitle();
}

// Le titre reste visible feuille réduite : c'est là que se dit ce qui se passe.
function paintTitle() {
  el("plan-bar").querySelector(".plan-title").textContent =
    planner.annotating ? "Toucher la carte"
      : planner.routed?.fallback ? "Routage indisponible"
      : planner.title || "Nouvel itinéraire";
}

// Étape 1 — choisir le type : le clic sur une icône CRÉE le repère (un geste), la
// note se saisit dans la foulée via la bulle d'édition qui s'ouvre aussitôt.
function openAnnotCreate(latlng, presetNote = null) {
  setAnnotating(false);
  const div = document.createElement("div");
  div.className = "annot-pop";
  div.innerHTML =
        `<div class="annot-kinds">` +
    Object.entries(ANNOT_KINDS)
      .map(([k, d]) => `<button type="button" class="annot-kind" data-kind="${k}"><span>${icon(d.icon)}</span>${d.label}</button>`)
      .join("") +
    `</div>`;
  div.addEventListener("click", (e) => {
    const b = e.target.closest("[data-kind]");
    if (!b) return;
    closeBubble();
    addAnnot(latlng, b.dataset.kind, presetNote);
  });
  openBubble(latlng, div, 10);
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
    `<input class="annot-note" type="text" maxlength="120" placeholder="${annotKind(a.kind).label} : note" value="${escapeHtml(a.note)}" />` +
    `<div class="actions">` +
    `<button type="button" class="btn btn-sm annot-del">Supprimer</button>` +
    `<button type="button" class="btn btn-sm btn-primary annot-ok">OK</button>` +
    `</div>`;
  const input = div.querySelector(".annot-note");
  input.addEventListener("input", () => { a.note = input.value.trim(); renderAnnots(); });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") closeBubble(); });
  div.addEventListener("click", (e) => {
    const kindBtn = e.target.closest("[data-kind]");
    if (kindBtn) {
      a.kind = kindBtn.dataset.kind;
      div.querySelectorAll("[data-kind]").forEach((b) => b.classList.toggle("sel", b.dataset.kind === a.kind));
      input.placeholder = `${annotKind(a.kind).label} : note`;
      const ic = marker.getElement().querySelector(".plan-annot-i");
      if (ic) ic.innerHTML = icon(annotKind(a.kind).icon);
      renderAnnots();
      return;
    }
    if (e.target.closest(".annot-del")) { closeBubble(); removeAnnot(a.id); return; }
    if (e.target.closest(".annot-ok")) closeBubble();
  });
  openBubble(marker.getLngLat(), div, 16);
  if (!isPhone()) setTimeout(() => input.focus(), 60); // au téléphone, le clavier cacherait la bulle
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
          km != null ? `km ${fmtKm(km)}` : (planner.routed && !planner.routed.fallback ? "hors itinéraire" : null),
          h != null ? `≈ ${fmtDuration(h)} de marche` : null,
        ].filter(Boolean).join(" · ");
        return `<div class="row annot-row" data-a="${a.id}">
          <span class="row-ic">${icon(d.icon)}</span>
          <span class="row-main">${escapeHtml(a.note || d.label)}${meta ? `<span class="row-sub">${escapeHtml(meta)}</span>` : ""}</span>
          <button type="button" class="icon-btn" data-arm="${a.id}" title="Supprimer ce repère" aria-label="Supprimer">${icon("close")}</button>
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
  if (planner.waypoints.length === 1 && isPhone()) sheet.collapse();
}

// Insertion d'un point SUR le tracé : on le glisse entre les deux waypoints dont le
// segment routé passe au plus près du clic. Sans ça, ajouter un détour au milieu d'un
// long itinéraire obligeait à tout réordonner à la main.
function insertPointAt(latlng) {
  const wp = { id: `w${++planner.seq}`, lat: latlng.lat, lon: latlng.lng, name: null };
  planner.waypoints.splice(legIndex(planner.routed.track, planner.waypoints, wp.lat, wp.lon), 0, wp);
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
// du premier waypoint en fin de liste et on re-route — le retour emprunte donc son
// propre routage BRouter (souvent un autre chemin que l'aller), pas un simple trait.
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

// ---------- Routage ----------
// Un seul appel BRouter sur la liste entière, débouncé, l'appel en vol étant annulé :
// pendant un glisser de marqueur les mutations s'enchaînent, on ne veut ni saturer le
// serveur partagé ni laisser une réponse périmée écraser la dernière.
function reroute() {
  clearTimeout(planner.timer);
  planner.timer = setTimeout(runRoute, REROUTE_DEBOUNCE_MS);
}

async function runRoute() {
  planner.timer = null;
  planner.controller?.abort();
  if (planner.waypoints.length < 2) {
    planner.routed = null;
    planner.locate = null;
    planner.routing = false;
    redraw();
    render();
    return;
  }
  const controller = new AbortController();
  planner.controller = controller;
  planner.routing = true;
  render();
  const pts = planner.waypoints.map((w) => [w.lat, w.lon]);
  try {
    const r = await brouterRoute(pts, { signal: controller.signal });
    if (controller.signal.aborted) return; // une édition plus récente a pris la main
    planner.routed = r;
    planner.locate = trackLocator(r.track, r.distance);
    planner.routing = false;
    redraw();
    render();
  } catch (err) {
    if (controller.signal.aborted || err.name === "AbortError" || err.name === "TimeoutError") return;
    // Routage indisponible : on montre quand même la ligne droite, explicitement
    // signalée — un itinéraire faux qui se croit vrai serait pire que pas d'itinéraire.
    planner.routed = { track: pts, eles: null, distance: null, ascend: null, ways: [], fallback: true };
    planner.locate = null; // des km mesurés sur une ligne droite seraient des mensonges
    planner.routing = false;
    redraw();
    render(err.message);
  }
}

// ---------- Rendu carte ----------
function redraw() {
  planner.trackLine?.remove();
  planner.trackLine = null;
  planner.markers.forEach((m) => m.remove());
  planner.markers.clear();
  const r = planner.routed;
  if (r?.track?.length > 1) {
    const line = drawTrack(r.track, { dashArray: r.fallback ? "7 9" : null });
    planner.trackLine = line;
    // Cliquer SUR le tracé insère un point de passage (détour) : le hit-test se fait dans
    // le clic canevas de map.js (plannerCanvasClick), qui lit `planner.trackLine.hitLayers`.
    if (!r.fallback) {
      // Sens carte → profil : longer le tracé du doigt/curseur déplace le curseur du
      // profil. Complète le contrat « carte ↔ profil » (l'autre sens est showCursorOnMap).
      line.on("mousemove", (e) => {
        const km = planner.profile?.kmNear(e.lngLat.lat, e.lngLat.lng);
        if (km != null) planner.profile.setCursorKm(km);
      });
      line.on("mouseout", () => planner.profile?.setCursorKm(null));
    }
  }
  planner.waypoints.forEach((w, i) => {
    const element = makeIcon("plan-wp", `<span title="Point">${letterOf(i)}</span>`);
    const marker = domMarker(w.lat, w.lon, { element, draggable: true }).addTo(map);
    // Déplacer un point = le geste le plus direct pour corriger un itinéraire.
    let dragged = false;
    marker.on("dragstart", () => { dragged = true; });
    marker.on("dragend", () => {
      const ll = marker.getLngLat();
      w.lat = ll.lat;
      w.lon = ll.lng;
      w.name = null; // le point n'est plus le lieu nommé qu'on avait choisi
      commit();
      renderList();
      reroute();
      setTimeout(() => { dragged = false; }, 0);
    });
    // Cliquer un point de passage le RETIRE (choix utilisateur : le geste le plus court
    // pour corriger un mauvais ping — annuler ⌘Z le ramène). Le drapeau `dragged` évite
    // qu'un glisser se termine par un clic (MapLibre, contrairement à Leaflet, en émet un).
    // En mode annotation, le clic pose un repère à cet endroit à la place.
    element.addEventListener("click", (e) => {
      e.stopPropagation();
      if (dragged) return;
      if (planner.annotating) { openAnnotCreate(marker.getLngLat()); return; }
      if (closeBubble()) return;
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
  planner.trackLine?.hitLayers.forEach((id) =>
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
  const r = planner.routed;
  if (!r?.track?.length || !planner.trackLine) return;
  if (isPhone()) sheet.collapse(); // l'itinéraire se regarde sur la carte
  fitBoundsL(planner.trackLine.getBounds(), { maxZoom: 15 });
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
      (w, i) => `<div class="row plan-row" data-wp="${w.id}">
        <span class="plan-letter">${letterOf(i)}</span>
        <span class="row-main">${escapeHtml(w.name || `${w.lat.toFixed(4)}, ${w.lon.toFixed(4)}`)}</span>
        <button type="button" class="icon-btn" data-rm="${w.id}" title="Retirer ce point" aria-label="Retirer">${icon("close")}</button>
        <button type="button" class="icon-btn plan-grip" data-drag title="Réordonner" aria-label="Réordonner">${icon("handle")}</button>
      </div>`
    )
    .join("");
}

// Les 4 chiffres, rendus une fois et posés à deux endroits : le dock bas (Mac) et le
// bandeau de la feuille (téléphone), qui est la seule partie visible quand elle est
// réduite. Même balisage des deux côtés — le CSS masque celui qui ne sert pas.
function metricsHtml(dist, hours, gain, loss) {
  return stat(figure(dist, "km"), "Distance") + stat(fmtDuration(hours), "Durée") +
    stat(figure(gain, "m"), "Montée") + stat(figure(loss, "m"), "Descente");
}

function renderMetrics() {
  const box = el("plan-result");
  const r = planner.routed;
  if (!r || r.fallback || r.distance == null) {
    box.classList.add("hidden");
    el("plan-sac").classList.add("hidden");
    el("plan-peek").innerHTML = "";
    el("plan-peek").classList.add("hidden");
    sheet.measure();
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
  el("plan-peek").classList.remove("hidden");

  // Profil du dock bas : large, non compact — c'est la pièce maîtresse de la vue
  // plein écran (survol lié à la carte, glisser pour zoomer, bande de revêtement,
  // repères personnels). Les points BRouter étant déjà à la géométrie réelle,
  // `track`/`eles` coïncident et l'axe kilométrique est exact.
  planner.profile?.destroy();
  planner.profile = null;
  const mobile = isPhone();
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

  const sac = sacRating({ ways: r.ways, eles: r.eles, track: r.track });
  const pill = el("plan-sac");
  if (sac.level) {
    // La provenance est affichée avec la cote, jamais tue : `sac_scale` est très
    // inégal dans OSM et une cote estimée qui se présente comme sûre est un piège.
    const pct = Math.round(sac.coverage * 100);
    pill.textContent = `Difficulté ${sac.level} · ${!sac.estimated ? `OSM, ${pct} % du parcours`
      : sac.source === "pente" ? "estimée d'après la pente" : `estimée, ${pct} % coté`}`;
    pill.title = `${SAC_LABEL[sac.level]} — ${sac.source === "osm"
      ? `cotation OSM sur ${Math.round(sac.coverage * 100)} % du parcours`
      : "aucun tronçon coté ici : estimation d'après la pente, plafonnée à T4"}`;
    pill.classList.remove("hidden");
  } else {
    pill.classList.add("hidden");
  }
  const opening = box.classList.contains("hidden");
  box.classList.remove("hidden");
  sheet.measure(); // le bandeau vient d'apparaître : le cran réduit descend jusqu'à lui
  if (opening && !map.isMoving()) revealL(planner.waypoints.map((w) => [w.lat, w.lon]));
}

function render(errMsg) {
  renderList();
  renderMetrics();
  renderAnnots(); // le tracé a pu changer : km / temps de marche des repères à jour
  const status = el("plan-status");
  let msg = "";
  if (planner.routing) msg = "Calcul de l'itinéraire…";
  else if (planner.routed?.fallback) msg = `Tracé en ligne droite. ${errMsg || ""}`.trim();
  paintTitle();
  status.textContent = msg;
  status.classList.toggle("hidden", !msg);
  el("plan-save").disabled = !planner.routed || planner.routed.fallback || planner.routing;
  el("plan-gpx").disabled = !planner.routed || planner.routed.fallback || planner.routing;
  el("plan-share").disabled = !planner.routed || planner.routed.fallback || planner.routing;
  el("plan-reverse").disabled = planner.waypoints.length < 2;
  // Rien à outiller tant qu'aucun point n'est posé : la rangée s'efface plutôt que de
  // présenter deux boutons morts.
  el("plan-tools").classList.toggle("hidden", !planner.waypoints.length);
  el("plan-annot-head").classList.toggle("hidden", !planner.waypoints.length && !planner.annots.length);
  // « Boucler » n'a de sens qu'à partir du 2e point (avec un seul, il n'y a rien à
  // refermer) et disparaît dès que le parcours revient à son départ.
  el("plan-loop").classList.toggle("hidden", planner.waypoints.length < 2 || isLooped());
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
  if (!r || r.fallback || r.distance == null) return null;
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
  if (!r || r.fallback || r.distance == null) return;
  // Réédition (« Modifier le tracé ») : on écrase l'itinéraire d'origine plutôt que d'en
  // créer un nouveau. On capture l'existant AVANT exitPlanner, qui remet editId à null.
  const existing = planner.editId ? state.imported.find((t) => t.id === planner.editId) : null;
  const gain = r.eles ? computeGain(r.eles) : null;
  const loss = r.eles ? computeLoss(r.eles) : null;
  const altMax = r.eles ? Math.round(Math.max(...r.eles)) : null;
  const dist = Math.round(r.distance * 10) / 10;
  const hours = hikeHours(dist, gain, loss);
  const sac = sacRating({ ways: r.ways, eles: r.eles, track: r.track });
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
      `${planner.waypoints.length} points de passage, ${dist} km` +
      (gain != null ? ` · ${fmtM(gain)} D+ · ${fmtM(loss)} D−` : "") +
      (sac.level ? ` · cotation ${sac.level}${sac.estimated ? " (estimée)" : ""}` : "") +
      `, suivant les sentiers (BRouter, profil rando-montagne)` +
      (pois.length ? ` · ${pois.length} repère${pois.length > 1 ? "s" : ""} personnel${pois.length > 1 ? "s" : ""}` : "") +
      `.`,
    eau: "—",
    bivouacSpot: "—",
    periode: "—",
    track,
    segments: [track],
  };
  if (existing) {
    // Remplacement en place : garde la position de l'itinéraire dans « Mes itinéraires ».
    const idx = state.imported.findIndex((t) => t.id === existing.id);
    if (idx >= 0) state.imported[idx] = trail; else state.imported.unshift(trail);
  } else {
    state.imported.unshift(trail);
  }
  saveTraces(state.imported);
  addMarker(trail); // idempotent : remplace le marqueur de même id (cas réédition)
  exitPlanner();
  renderAll();
  selectTrail(trail.id);
  toast(existing ? "Itinéraire modifié." : "Itinéraire enregistré.", { type: "success" });
}

// ---------- Réédition d'un itinéraire existant (« Modifier le tracé ») ----------
// Depuis « Mes itinéraires » : on réamorce le planificateur avec les points de passage de
// l'itinéraire, et l'enregistrement écrase l'itinéraire d'origine (même id → favori et
// pack hors-ligne conservés). Les circuits planifiés portent leurs waypoints exacts ;
// pour un GPX ou un ancien circuit sans waypoints, on reconstruit des ancres depuis le
// tracé — BRouter recalcule alors la géométrie entre elles.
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

// Ouvre le volet sur un brouillon : vide, un itinéraire à modifier, ou celui d'avant un
// rafraîchissement. Faux si un autre brouillon est gardé.
function enterPlanner(draft, low) {
  if (planner.active || !openPanel("plan", leavePlanner, keepDraft)) return false;
  closeDetail();
  Object.assign(planner, draft, { active: true });
  el("plan-bar").classList.remove("hidden");
  low ? sheet.collapse() : sheet.expand();
  drawAnnots();
  redraw();
  render();
  if (!planner.routed) reroute();
  return true;
}

const DRAFT = ["editId", "title", "waypoints", "seq", "annots", "aSeq", "savedAnnots", "history", "hIndex"];
const keepDraft = () => ({
  low: el("plan-bar").classList.contains("sheet-collapsed"),
  draft: Object.fromEntries(DRAFT.map((k) => [k, planner[k]])),
  // Tracé déjà calculé : il revient sans réseau. En cours de calcul, il se refait.
  routed: planner.timer || planner.routing || planner.routed?.fallback ? null : planner.routed,
});

export function resumeDraft({ draft, routed, low }) {
  enterPlanner({ ...draft, routed, locate: routed && trackLocator(routed.track, routed.distance) }, low && isPhone());
}

export function openPlannerForEdit(trail) {
  if (!trail) return;
  const wps = seedWaypoints(trail);
  if (wps.length < 2) { toast("Tracé non modifiable : trop peu de points.", { type: "error" }); return; }
  const derived = !(Array.isArray(trail.waypoints) && trail.waypoints.length >= 2);

  switchTab("carte");     // le planificateur vit dans l'onglet Carte
  if (planner.active) leavePlanner();
  // Repères personnels rejoués (ils survivent à l'édition, comme dans savePlan → pois).
  const annots = (trail.pois || []).map((p, i) => ({
    id: `a${i + 1}`, kind: p.kind, lat: p.lat, lon: p.lon, note: p.note || "",
  }));
  if (!enterPlanner({
    editId: trail.id, title: trail.name, waypoints: wps, seq: wps.length,
    annots, aSeq: annots.length, savedAnnots: JSON.stringify(annots),
    history: [wps.map((w) => ({ ...w }))], // le fond de pile « annuler » est l'itinéraire chargé
  }, isPhone())) return;

  // Cadrer sur les points de passage tout de suite (le tracé routé arrive après le reroute).
  const lats = wps.map((w) => w.lat), lons = wps.map((w) => w.lon);
  fitBoundsL(
    [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]],
    { maxZoom: 14 }
  );

  if (derived) toast("Tracé recalculé depuis ses points clés.");
}

// Croix, retour, ouverture d'un autre volet : un brouillon ne part jamais sans question.
function leavePlanner() {
  const draft = (planner.editId ? planner.hIndex > 0 : planner.waypoints.length > 1)
    || JSON.stringify(planner.annots) !== planner.savedAnnots;
  if (draft && !confirm(planner.editId ? "Abandonner les modifications ?" : "Abandonner cet itinéraire ?")) return;
  exitPlanner();
}

function exitPlanner() {
  planner.active = false;
  planner.editId = null;
  planner.title = "";
  planner.waypoints = [];
  planner.routed = null;
  planner.locate = null;
  planner.routing = false;
  planner.controller?.abort();
  clearTimeout(planner.timer);
  planner.timer = null;
  closeBubble();
  planner.trackLine?.remove();
  planner.trackLine = null;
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
  el("plan-peek").innerHTML = "";
  el("plan-peek").classList.add("hidden");
  el("plan-loop").classList.add("hidden");
  el("plan-bar").classList.add("hidden");
  closePanel("plan");
}

// Réduite, la feuille laisse voir le titre, et les chiffres dès qu'un itinéraire existe.
let sheet = null;

export function initPlanner() {
  initReorder();
  const bar = el("plan-bar");
  const head = bar.querySelector(".panel-head");
  sheet = createSheet({
    panel: bar, grip: el("plan-sheet-grip"), handle: head,
    peek: () => (el("plan-peek").classList.contains("hidden") ? head : el("plan-peek")),
  });

  // Deuxième instance du géocodeur Nominatim (la première sert la recherche carte).
  // Les deux ne sont jamais actives ensemble : la recherche de la carte s'efface quand le
  // planificateur est ouvert → la politique ≤ 1 req/s reste tenue.
  planner.suggest = createGeoSuggest({
    input: el("plan-search"),
    box: el("plan-suggest"),
    container: el("plan-search-wrap"),
    onPick(r) {
      planner.suggest.clear();
      if (isPhone()) el("plan-search").blur(); // le clavier rend la carte
      plannerAddPoint({ lat: r.lat, lng: r.lon }, r.name);
      flyToL(r.lat, r.lon, null, { duration: 500 });
    },
  });

  el("sheet-planner").addEventListener("click", () => enterPlanner({}, false));

  el("plan-annot").addEventListener("click", () => setAnnotating(!planner.annotating));

  el("plan-reverse").addEventListener("click", reverseRoute);
  el("plan-loop").addEventListener("click", closeLoop);
  el("plan-cancel").addEventListener("click", leavePlanner);
  el("plan-save").addEventListener("click", savePlan);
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
    if (isPhone()) sheet.collapse();
    flyToL(a.lat, a.lon, null, { duration: 500 });
    openAnnotEdit(a);
  });
}
