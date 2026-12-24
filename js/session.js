// Sancho Rossi — « rester où l'on était » au rafraîchissement : onglet, volet de la carte et son
// contenu (brouillon d'itinéraire, boucle, gare…), filtres, fiche, plein écran, « Avant de partir »,
// défilement. La position de la carte principale est gardée par map.js (`sr-map`) et ses calques
// par `sr-layers`. L'historique suit tout seul : rouvrir un écran suffit (overlay.js).
// L'état est RELEVÉ au moment utile (départ de la page, mise en arrière-plan, gestes) plutôt
// que noté par chaque module. sessionStorage (propre à l'onglet) prime ; localStorage sert au
// relancement de l'app installée.
import { state, getTrail } from "./state.js";
import { switchTab, getBeforeSettings } from "./ui.js";
import { getDetailId, renderDetail, fullMapState, openFullMap } from "./detail.js";
import { overlayOpen } from "./overlay.js";
import { openHome, showTrains, trainsState } from "./explorer.js";
import { getPreviewId, showPreview, toggleLayers } from "./map.js";
import { plannerState, resumePlanner } from "./planner.js";
import { loopsState, resumeLoops } from "./loops.js";
import { placeState, resumePlace } from "./places.js";
import { filtersState, restoreFilters, openFilters } from "./filters.js";
import { departState, openDepart } from "./depart.js";
import { selectTrail } from "./trails.js";
import { getBilanId, openBilan } from "./bilan.js";
import { getOuting } from "./outings.js";
import { openCompassView, isCompassOpen } from "./compassview.js";
import { viewerKey } from "./viewer.js";
import { openMedia } from "./media.js";
import { pendingReturned, offerReturned, openSosPanel } from "./security.js";

const KEY = "sr-session";
const VIEWS = ["carte", "itineraires", "securite", "reglages"];
const SCROLLERS = ["#view-itineraires", "#view-securite", "#view-reglages", "#results-panel .sheet-scroll", "#detail-panel", "#depart-panel", "#bilan-panel", "#layers-panel", "#train-scroll"];
// Volets de la carte : ce qu'on garde de chacun, et comment le rouvrir.
const PANELS = {
  plan: [plannerState, resumePlanner],
  loop: [loopsState, resumeLoops],
  trains: [trainsState, ({ stop }) => showTrains(stop)],
  preview: [getPreviewId, (id) => { const t = getTrail(id); if (t) showPreview(t); }],
  place: [placeState, resumePlace],
};
const $ = (s) => document.querySelector(s);
let stopped = false;

function snapshot() {
  const id = getDetailId();
  const panel = $("#results-panel");
  return {
    view: state.view,
    bilan: getBilanId(),
    compass: isCompassOpen(),
    media: viewerKey(),
    returned: pendingReturned(),
    before: getBeforeSettings(),
    detail: id && {
      id,
      tab: $("#detail-content .tab.active")?.dataset.tab,
      relief: !!$("#viewer3d:not(.hidden)"),
      full: fullMapState(),
      depart: departState(),
    },
    panels: Object.fromEntries(Object.entries(PANELS).map(([name, [keep]]) => [name, keep()])),
    layers: overlayOpen("calques"),
    filters: filtersState(),
    filtering: overlayOpen("filtres"),
    sos: overlayOpen("urgence"),
    sheet: panel && { collapsed: panel.classList.contains("collapsed"), low: panel.classList.contains("sheet-collapsed") },
    map3d: $("#btn-3d")?.getAttribute("aria-pressed") === "true",
    poi: [...document.querySelectorAll(".overlay-row[data-poi] input:checked")].map((i) => i.closest("[data-poi]").dataset.poi),
    scroll: Object.fromEntries(SCROLLERS.map((s) => [s, $(s)?.scrollTop || 0]).filter(([, y]) => y > 0)),
  };
}

function save() {
  if (stopped) return;
  const s = snapshot();
  // Stockage presque plein : sans le contenu des volets, le reste revient quand même.
  for (const json of [JSON.stringify(s), JSON.stringify({ ...s, panels: null })]) {
    try {
      sessionStorage.setItem(KEY, json);
      localStorage.setItem(KEY, json);
      return;
    } catch { /* plein ou interdit */ }
  }
}

// Effacement des données : ne pas réécrire l'état en quittant la page.
export function forgetSession() {
  stopped = true;
  sessionStorage.removeItem(KEY);
  localStorage.removeItem(KEY);
}

// Après la restauration seulement : un second rafraîchissement pendant le démarrage ne doit
// pas écraser l'état par un écran encore vide.
export function watchSession() {
  addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
  // Filet si le système tue l'app sans prévenir.
  let timer;
  const later = () => { clearTimeout(timer); timer = setTimeout(save, 500); };
  for (const ev of ["click", "pointerup", "change", "scroll", "popstate"]) addEventListener(ev, later, { capture: true, passive: true });
}

// Le contenu arrive en différé (profil, photos, météo) : on insiste quelques secondes, et on
// lâche au premier geste.
function restoreScroll(targets) {
  let pending = Object.entries(targets || {});
  const stop = () => { pending = []; };
  for (const ev of ["pointerdown", "wheel", "touchstart", "keydown"]) addEventListener(ev, stop, { once: true, passive: true });
  let tries = 30;
  const step = () => {
    pending = pending.filter(([s, y]) => {
      const el = $(s);
      if (el) el.scrollTop = y;
      return !el || Math.abs(el.scrollTop - y) > 2;
    });
    if (pending.length && --tries) setTimeout(step, 150);
  };
  step();
}

function saved() {
  try { return JSON.parse(sessionStorage.getItem(KEY) || localStorage.getItem(KEY) || "null"); } catch { return null; }
}

async function reopen(name, s) {
  try {
    if (s?.panels?.[name]) await PANELS[name][1](s.panels[name]);
  } catch (err) { console.warn("Volet non rouvert :", err); } // ne doit jamais empêcher de démarrer
}

/** Navigation reprise (main.js) : le brouillon attend dessous, le reste revient par-dessus. */
export function restoreAround(startNav) {
  const s = saved();
  reopen("plan", s);
  startNav();
  if (s?.layers) toggleLayers(true);
  if (s?.compass) $("#nav-heading").click(); // par le bouton : elle retrouve son action d'orientation
  if (s?.sos) openSosPanel();
}

// Du dessous vers le dessus : c'est aussi l'ordre dans lequel le retour refermera.
export async function restoreSession() {
  const s = saved();
  const view = VIEWS.includes(s?.view) ? s.view : "carte";
  if (s?.filters) restoreFilters(s.filters);
  const panel = $("#results-panel");
  if (panel && s?.sheet) {
    const desktop = matchMedia("(min-width: 701px)").matches;
    if (desktop) {
      panel.classList.toggle("collapsed", s.sheet.collapsed);
      $("#panel-edge-toggle")?.classList.toggle("collapsed", s.sheet.collapsed);
    } else if (!s.sheet.low) openHome();
  }
  for (const name of ["plan", "loop", "trains"]) await reopen(name, s);
  if (view === "reglages") switchTab(VIEWS.includes(s.before) ? s.before : "carte");
  switchTab(view);
  for (const name of ["preview", "place"]) await reopen(name, s); // après l'onglet, qui les fermerait

  const d = s?.detail;
  // Tracé supprimé depuis : on reste sur l'onglet, sans fiche.
  if (d && getTrail(d.id)) {
    selectTrail(d.id, { pan: false, openDetail: false });
    renderDetail(d.id);
    if (d.tab && d.tab !== "apercu") $(`#detail-content .tab[data-tab="${d.tab}"]`)?.click();
    if (d.relief) $("#btn-load-3d")?.click();
    if (d.full) openFullMap(getTrail(d.id), d.full);
    else if (d.depart) openDepart(d.id, d.depart);
  }
  if (s?.bilan && getOuting(s.bilan)) await openBilan(s.bilan, { restore: true });

  if (s?.map3d) $("#btn-3d")?.click();
  for (const kind of s?.poi || []) {
    const box = $(`.overlay-row[data-poi="${kind}"] input`);
    if (box && !box.checked) box.click();
  }
  if (s?.layers) toggleLayers(true);
  if (s?.filtering) openFilters();
  if (s?.compass) openCompassView();
  // Rafraîchi sur « Vous êtes rentré ? » : la question revient, puis le bilan.
  if (s?.returned && getOuting(s.returned)) offerReturned(() => openBilan(s.returned), s.returned);
  if (s?.media) await openMedia(s.media).catch(() => {});
  restoreScroll(s?.scroll);
}
