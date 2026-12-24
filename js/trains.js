// Sancho Rossi — panneau « Trains » (S-V3-TRAIN-A) : chercher une gare, lire ses
// prochains départs, partout en Europe et sans compte.
//
// Le module vit SUR la carte, comme le planificateur : panneau latéral sur Mac,
// bottom-sheet glissable sur téléphone (mêmes crans, même mécanique de geste). La rando
// reste le cœur — le transport la sert : on cherche une gare parce qu'on veut rejoindre un
// départ de sentier. D'où les arrêts de la ZONE AFFICHÉE proposés d'emblée : quand on
// regarde un massif, la question est « qu'est-ce qui dessert ce coin ? » plus souvent que
// « quels sont les départs de Zurich HB ».
//
// Honnêteté sur la donnée (exigence du sprint) : la couverture temps réel est très inégale
// en Europe (Allemagne et Suisse bien servies, France plus fermée). Chaque départ dit donc
// ce qu'il est — « temps réel » ou « horaire théorique » — plutôt que d'afficher un
// horaire prévisionnel comme s'il était observé.
import {
  searchStops, stopsInBounds, departures, hhmm, inMinutes,
  modeLabel, isRailStop, MODE_FILTERS, ATTRIBUTION, ATTRIBUTION_URL,
} from "./transit.js";
import { map, domMarker, makeIcon, flyToL, markerGroup } from "./map.js";
import { switchTab } from "./ui.js";
import { openPanel, closePanel } from "./panels.js";
import { openOverlay, closeOverlay } from "./overlay.js";
import { createSheet } from "./sheet.js";
import { icon as pic, emptyState } from "./icons.js";

const el = (id) => document.getElementById(id);
const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const RECENT_KEY = "sr-train-recent";   // 5 derniers arrêts consultés (petite préférence)
const FILTER_KEY = "sr-train-filter";
const RECENT_MAX = 5;
const DEBOUNCE_MS = 350;
const MIN_CHARS = 2;

// Icônes par famille de mode — traits simples, cohérents avec la chrome de carte.
const ICONS = {
  rail: '<path d="M7 4h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M5 9h14"/><path d="m8 19-1.5 2M16 19l1.5 2"/><circle cx="8.6" cy="12.3" r="1" fill="currentColor" stroke="none"/><circle cx="15.4" cy="12.3" r="1" fill="currentColor" stroke="none"/>',
  bus: '<path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z"/><path d="M4 10h16"/><path d="m7 16v2M17 16v2"/><circle cx="7.5" cy="13.2" r="1" fill="currentColor" stroke="none"/><circle cx="16.5" cy="13.2" r="1" fill="currentColor" stroke="none"/>',
  urban: '<path d="M8 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M6 9h12"/><path d="m9 16-2 5M15 16l2 5"/>',
  lift: '<path d="M3 6 21 4"/><path d="M12 5v3"/><path d="M8 8h8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/>',
  boat: '<path d="M4 17h16l-2 4H6l-2-4Z"/><path d="M6 17V9l6-4 6 4v8"/>',
  other: '<circle cx="12" cy="12" r="7"/>',
};
const icon = (family, cls = "") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICONS[family] || ICONS.other}</svg>`;

const state = {
  open: false,
  stop: null,          // arrêt sélectionné
  filter: localStorage.getItem(FILTER_KEY) || "tout",
  rows: [],
  cursor: null,
  loading: false,
  controller: null,
  timer: null,
  suggestions: [],
  nearby: [],
  zone: null,          // emprise de la carte quand cette liste a été chargée
  nearbyMsg: "",       // pourquoi la liste de zone est vide (trop large / hors couverture)
  stopMarkers: markerGroup(),
  pinMarker: null,
  refresher: null,
};

// ---------- Arrêts récents ----------
const readRecent = () => {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); } catch { return []; }
};
function pushRecent(stop) {
  const list = readRecent().filter((s) => s.id !== stop.id);
  list.unshift({ id: stop.id, name: stop.name, area: stop.area, lat: stop.lat, lon: stop.lon, modes: stop.modes });
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)));
}

// ---------- Marqueurs d'arrêts sur la carte ----------
function showStopMarkers(stops) {
  state.stopMarkers.clear();
  stops.forEach((s) => {
    const node = makeIcon("stop-marker", icon(isRailStop(s) ? "rail" : "bus"), 26);
    node.title = s.name;
    node.addEventListener("click", (e) => { e.stopPropagation(); selectStop(s); });
    state.stopMarkers.add(domMarker(s.lat, s.lon, { element: node }));
  });
  state.stopMarkers.addTo();
}

function pinStop(stop) {
  state.pinMarker?.remove();
  state.pinMarker = domMarker(stop.lat, stop.lon, {
    element: makeIcon("stop-marker stop-marker-active", icon(isRailStop(stop) ? "rail" : "bus"), 34),
  }).addTo(map);
}

// ---------- Rendus ----------
const stopRow = (s, extra = "") => `
  <button type="button" class="row stop-row" data-stop="${escapeHtml(s.id)}">
    <span class="row-ic">${icon(isRailStop(s) ? "rail" : "bus")}</span>
    <span class="row-main">${escapeHtml(s.name)}${s.area || extra
      ? `<span class="row-sub">${escapeHtml([extra, s.area].filter(Boolean).join(" · "))}</span>` : ""}</span>
  </button>`;

const skeleton = '<div class="sk train-sk"></div>'.repeat(3);

function renderSuggest() {
  const box = el("train-suggest");
  if (!state.suggestions.length) { box.classList.add("hidden"); box.innerHTML = ""; return; }
  box.innerHTML = state.suggestions.map((s) => stopRow(s)).join("");
  box.classList.remove("hidden");
}

// Écran d'accueil du panneau : ce qu'on a consulté récemment, puis ce qui dessert la zone
// regardée. Aucun état vide muet — s'il n'y a rien, on le dit et on propose d'élargir.
function renderHome() {
  const host = el("train-scroll");
  const recent = readRecent();
  const near = state.nearby;
  host.innerHTML = `
    ${recent.length ? `<h3 class="section-title">Récents</h3>${recent.map((s) => stopRow(s)).join("")}` : ""}
    <div class="section-head">
      <h3 class="section-title">Dans la zone</h3>
      <button type="button" class="icon-btn" id="train-rescan" title="Rechercher dans la zone affichée" aria-label="Rechercher dans la zone affichée">${pic("refresh")}</button>
    </div>
    ${state.loading ? skeleton
      : near.length ? near.map((s) => stopRow(s, modeLabel(s.modes[0]))).join("")
      : emptyState("train", escapeHtml(state.nearbyMsg))}
    ${attributionHTML()}`;
  el("train-rescan")?.addEventListener("click", () => loadNearby(true));
}

const attributionHTML = () =>
  `<p class="train-attrib muted">Horaires <a href="${ATTRIBUTION_URL}" target="_blank" rel="noopener">${escapeHtml(ATTRIBUTION)}</a></p>`;

function departureRow(d) {
  const late = d.delay > 0;
  const early = d.delay < 0;
  const meta = [
    modeLabel(d.mode),
    // « R 2411 » le dit déjà dans l'étiquette de ligne
    d.number && !d.line?.includes(d.number) ? `n° ${d.number}` : "",
    d.track ? `voie ${d.track}` : "",
    d.cancelled ? "" : d.realTime ? "temps réel" : "théorique",
  ].filter(Boolean).join(" · ");
  return `
    <div class="row dep-row${d.cancelled ? " dep-cancelled" : ""}">
      <div class="dep-time">
        <span class="dep-hh">${hhmm(d.cancelled ? d.scheduled : d.time, d.tz)}</span>
        <span class="row-sub">${d.cancelled ? "supprimé" : escapeHtml(inMinutes(d.time))}</span>
      </div>
      <div class="row-main">
        <div class="dep-to">${d.line ? `<span class="dep-line">${escapeHtml(d.line)}</span>` : ""}${escapeHtml(d.to || "Destination inconnue")}</div>
        <span class="row-sub">${escapeHtml(meta)}</span>
        ${late || early ? `<span class="row-sub dep-delay">${late ? "+" : ""}${d.delay} min · prévu ${hhmm(d.scheduled, d.tz)}</span>` : ""}
      </div>
    </div>`;
}

function renderStop() {
  const host = el("train-scroll");
  const s = state.stop;
  const chips = Object.entries(MODE_FILTERS)
    .map(([k, f]) => `<button type="button" class="chip${state.filter === k ? " active" : ""}" data-filter="${k}">${f.label}</button>`)
    .join("");
  host.innerHTML = `
    <div class="filter-group">${chips}</div>
    <div class="dep-list" id="train-deps">
      ${state.loading ? skeleton
        : state.rows.length ? state.rows.map(departureRow).join("")
        : emptyState("train", "Aucun départ dans les prochaines heures.")}
    </div>
    ${!state.loading && state.cursor ? `<button type="button" class="btn btn-block" id="train-more">Départs suivants</button>` : ""}
    ${attributionHTML()}`;

  el("train-more")?.addEventListener("click", loadMore);
  host.querySelectorAll("[data-filter]").forEach((b) =>
    b.addEventListener("click", () => setFilter(b.dataset.filter)));
}

// Sur un arrêt, l'en-tête porte son nom et une flèche de retour ; la recherche s'efface.
function render() {
  const s = state.stop;
  el("train-title").textContent = s ? s.name : "Trains";
  el("train-back").classList.toggle("hidden", !s);
  el("train-search-wrap").classList.toggle("hidden", !!s);
  s ? renderStop() : renderHome();
}

// ---------- Données ----------
function findStop(id) {
  return state.suggestions.find((s) => s.id === id)
    || state.nearby.find((s) => s.id === id)
    || readRecent().find((s) => s.id === id);
}

async function loadNearby(force = false) {
  if (state.stop) return;
  // La liste reste bonne tant qu'on regarde la même zone.
  if (!force && state.nearby.length && state.zone?.contains(map.getCenter())) { showStopMarkers(state.nearby); return; }
  const zone = state.zone = map.getBounds();
  state.nearby = [];
  state.loading = true;
  renderHome();
  let nearby = [], msg = "";
  try {
    nearby = await stopsInBounds([[zone.getSouth(), zone.getWest()], [zone.getNorth(), zone.getEast()]]);
    if (!nearby.length) msg = "Aucun arrêt desservi dans cette zone.";
  } catch (err) {
    // 422 « too many stops » : la fenêtre est trop large pour être énumérée. On le dit
    // pour ce qu'il est — une invitation à zoomer, pas une panne.
    msg = err.status === 422 ? "Zone trop large : zoomer." : "Arrêts de la zone indisponibles.";
  }
  if (zone !== state.zone) return; // une zone plus récente a été demandée
  Object.assign(state, { nearby, nearbyMsg: msg });
  if (state.stop || !state.open) return; // gare choisie ou volet fermé entre-temps
  state.loading = false;
  showStopMarkers(nearby);
  renderHome();
}

async function loadDepartures({ append = false } = {}) {
  const stop = state.stop;
  if (!stop) return;
  state.controller?.abort();
  state.controller = new AbortController();
  const ctrl = state.controller;
  state.loading = !append;
  if (!append) { state.rows = []; state.cursor = null; }
  render();
  try {
    const res = await departures(stop.id, {
      filter: state.filter,
      cursor: append ? state.cursor : null,
      signal: ctrl.signal,
    });
    if (ctrl.signal.aborted) return;
    state.rows = append ? [...state.rows, ...res.rows] : res.rows;
    state.cursor = res.cursor;
    // Le fuseau de l'arrêt n'est connu qu'ici pour les arrêts venus d'une recherche.
    if (res.stop?.tz) state.stop.tz = res.stop.tz;
    state.loading = false;
    render();
  } catch (err) {
    if (ctrl.signal.aborted) return;
    state.loading = false;
    render();
    el("train-deps")?.insertAdjacentHTML(
      "beforeend",
      `<p class="muted train-empty">Horaires indisponibles (${escapeHtml(err.message)}).</p>`
    );
  }
}

function loadMore() {
  if (!state.cursor) return;
  const btn = el("train-more");
  if (btn) { btn.disabled = true; btn.textContent = "Chargement…"; }
  loadDepartures({ append: true });
}

function setFilter(key) {
  if (state.filter === key) return;
  state.filter = key;
  localStorage.setItem(FILTER_KEY, key);
  loadDepartures();
}

function selectStop(stop, { fly = true } = {}) {
  state.stop = { ...stop };
  openOverlay("gare", backToHome); // le retour revient à la liste
  state.suggestions = [];
  renderSuggest();
  const input = el("train-search");
  if (input) { input.value = ""; input.blur(); }
  pushRecent(stop);
  state.stopMarkers.clear();
  pinStop(stop);
  // On s'approche sans écraser le cadrage : la gare doit entrer dans le champ, pas
  // remplacer la vue du massif qu'on était en train de regarder.
  if (fly) flyToL(stop.lat, stop.lon, Math.max(map.getZoom(), 12), { duration: 800 });
  loadDepartures();
  // Un tableau des départs vieillit vite : on le rafraîchit tant que le panneau est ouvert
  // sur un arrêt (et jamais en tâche de fond une fois refermé).
  clearInterval(state.refresher);
  state.refresher = setInterval(() => { if (state.open && state.stop && !state.loading) loadDepartures(); }, 60000);
}

function backToHome() {
  if (!state.stop) return;
  state.stop = null;
  state.loading = false;
  closeOverlay("gare");
  state.rows = [];
  state.cursor = null;
  state.controller?.abort();
  clearInterval(state.refresher);
  state.pinMarker?.remove();
  state.pinMarker = null;
  render();
  loadNearby();
}

// ---------- Recherche ----------
function initSearch() {
  const input = el("train-search");
  const box = el("train-suggest");
  if (!input || !box) return;

  input.addEventListener("input", () => {
    const q = input.value.trim();
    clearTimeout(state.timer);
    if (q.length < MIN_CHARS) {
      state.suggestions = [];
      renderSuggest();
      return;
    }
    state.timer = setTimeout(async () => {
      const c = new AbortController();
      state.searchCtrl?.abort();
      state.searchCtrl = c;
      box.innerHTML = `<div class="geo-empty geo-loading">Recherche…</div>`;
      box.classList.remove("hidden");
      try {
        const center = map.getCenter();
        state.suggestions = await searchStops(q, { signal: c.signal, near: [center.lat, center.lng] });
        renderSuggest();
        if (!state.suggestions.length) {
          box.innerHTML = `<div class="geo-empty">Aucun arrêt « ${escapeHtml(q)} ».</div>`;
          box.classList.remove("hidden");
        }
      } catch {
        if (c.signal.aborted) return;
        box.innerHTML = `<div class="geo-empty">Recherche indisponible.</div>`;
        box.classList.remove("hidden");
      }
    }, DEBOUNCE_MS);
  });

  // Entrée : si la liste est déjà là, on prend le premier ; sinon on attend la recherche
  // en cours plutôt que de ne rien faire (frappe rapide puis Entrée = cas courant).
  input.addEventListener("keydown", async (e) => {
    if (e.key === "Escape") { state.suggestions = []; renderSuggest(); return; }
    if (e.key !== "Enter") return;
    e.preventDefault();
    const q = input.value.trim();
    if (state.suggestions[0]) { selectStop(state.suggestions[0]); return; }
    if (q.length < MIN_CHARS) return;
    try {
      const center = map.getCenter();
      state.suggestions = await searchStops(q, { near: [center.lat, center.lng] });
      renderSuggest();
      if (state.suggestions[0]) selectStop(state.suggestions[0]);
    } catch { /* la liste affiche déjà l'échec */ }
  });

  // `mousedown` avant le blur, comme geosearch.js : le champ garde le focus.
  box.addEventListener("mousedown", (e) => {
    const row = e.target.closest("[data-stop]");
    if (!row) return;
    e.preventDefault();
    const s = state.suggestions.find((x) => x.id === row.dataset.stop);
    if (s) selectStop(s);
  });

  // Listes du corps du panneau (récents, zone) : simple clic.
  el("train-scroll").addEventListener("click", (e) => {
    const row = e.target.closest("[data-stop]");
    if (!row) return;
    const s = findStop(row.dataset.stop);
    if (s) selectStop(s);
  });
}

// ---------- Ouverture / fermeture ----------
let sheet = null;

/** `stop` : la gare affichée avant un rafraîchissement. */
export function openTrains(stop) {
  switchTab("carte"); // le panneau vit sur la carte
  if (!openPanel("trains", closeTrains, () => state.stop)) return;
  state.open = true;
  el("train-panel").classList.remove("hidden");
  sheet.expand();
  if (stop) { selectStop(stop, { fly: false }); return; }
  render();
  loadNearby();
}

export function closeTrains() {
  state.open = false;
  state.loading = false;
  state.controller?.abort();
  state.searchCtrl?.abort();
  clearTimeout(state.timer);
  clearInterval(state.refresher);
  state.stop = null;
  closeOverlay("gare");
  state.rows = [];
  state.cursor = null;
  state.suggestions = [];
  state.stopMarkers.clear();
  state.pinMarker?.remove();
  state.pinMarker = null;
  renderSuggest();
  el("train-search").value = "";
  el("train-panel").classList.add("hidden");
  closePanel("trains");
}

// Le module est chargé à la demande (explorer.js, patron S11) : `initTrains` est appelé à
// chaque ouverture et doit donc être idempotent — sans ce garde, chaque tap sur « Trains »
// empilerait un jeu d'écouteurs de plus.
let wired = false;
export function initTrains() {
  if (wired || !el("train-panel")) return;
  wired = true;
  initSearch();
  const head = el("train-panel").querySelector(".panel-head");
  sheet = createSheet({ panel: el("train-panel"), grip: el("train-sheet-grip"), handle: head, peek: () => head });
  el("train-close").addEventListener("click", closeTrains);
  el("train-back").addEventListener("click", backToHome);
}
