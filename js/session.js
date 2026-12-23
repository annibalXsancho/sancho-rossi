// Sancho Rossi — « rester où l'on était » au rafraîchissement : onglet, fiche, plein écran,
// « Avant de partir », panneau, défilement. La position de la carte principale est gardée par
// map.js (`sr-map`) et ses calques par `sr-layers`.
// L'état est RELEVÉ au moment utile (départ de la page, mise en arrière-plan, gestes) plutôt
// que noté par chaque module. sessionStorage (propre à l'onglet) prime ; localStorage sert au
// relancement de l'app installée.
import { state, getTrail } from "./state.js";
import { switchTab, getBeforeSettings } from "./ui.js";
import { getDetailId, renderDetail, fullMapState, openFullMap } from "./detail.js";
import { dropEntries, dropOrphan } from "./overlay.js";
import { departState, openDepart } from "./depart.js";
import { selectTrail } from "./trails.js";
import { getBilanId, openBilan } from "./bilan.js";
import { getOuting } from "./outings.js";
import { openCompassView, isCompassOpen } from "./compassview.js";
import { viewerKey } from "./viewer.js";
import { openMedia } from "./media.js";
import { pendingReturned, offerReturned } from "./security.js";

const KEY = "sr-session";
const VIEWS = ["carte", "itineraires", "securite", "reglages"];
const SCROLLERS = ["#view-itineraires", "#view-securite", "#view-reglages", "#results-panel .sheet-scroll", "#detail-panel", "#depart-panel", "#bilan-panel"];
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
    sheet: panel && { collapsed: panel.classList.contains("collapsed"), low: panel.classList.contains("sheet-collapsed") },
    map3d: $("#btn-3d")?.getAttribute("aria-pressed") === "true",
    poi: [...document.querySelectorAll(".overlay-row[data-poi] input:checked")].map((i) => i.closest("[data-poi]").dataset.poi),
    scroll: Object.fromEntries(SCROLLERS.map((s) => [s, $(s)?.scrollTop || 0]).filter(([, y]) => y > 0)),
  };
}

function save() {
  if (stopped) return;
  const json = JSON.stringify(snapshot());
  try {
    sessionStorage.setItem(KEY, json);
    localStorage.setItem(KEY, json);
  } catch { /* stockage plein ou interdit : on repartira de la carte */ }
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
  for (const ev of ["click", "change", "scroll", "popstate"]) addEventListener(ev, later, { capture: true, passive: true });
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

// Navigation reprise (main.js) : le reste de la session n'est pas rejoué, la boussole si.
export const compassWasOpen = () => !!saved()?.compass;

export function restoreSession() {
  const s = saved();
  const view = VIEWS.includes(s?.view) ? s.view : "carte";
  if (view === "reglages") switchTab(VIEWS.includes(s.before) ? s.before : "carte");
  switchTab(view);

  let depth = 0; // entrées d'historique que les écrans restaurés occupent
  const d = s?.detail;
  // Tracé supprimé depuis : on reste sur l'onglet, sans fiche.
  if (d && getTrail(d.id)) {
    selectTrail(d.id, { pan: false, openDetail: false });
    renderDetail(d.id, { restore: true });
    depth = 1;
    if (d.tab && d.tab !== "apercu") $(`#detail-content .tab[data-tab="${d.tab}"]`)?.click();
    if (d.relief) $("#btn-load-3d")?.click();
    if (d.full) { openFullMap(getTrail(d.id), d.full); depth = 2; }
    else if (d.depart) { openDepart(d.id, d.depart); depth = 2; }
  }
  if (s?.bilan && getOuting(s.bilan)) { openBilan(s.bilan, { restore: true }); depth = 1; }
  // Après un rafraîchissement l'historique est conservé : les entrées en trop (écran non
  // restauré) sont dépilées, sinon « retour » ne ferait rien.
  dropEntries((h) => Math.max(0, (h?.srFullmap || h?.srDepart ? 2 : h?.srDetail || h?.srBilan ? 1 : 0) - depth));

  if (s?.map3d) $("#btn-3d")?.click();
  for (const kind of s?.poi || []) {
    const box = $(`.overlay-row[data-poi="${kind}"] input`);
    if (box && !box.checked) box.click();
  }
  const panel = $("#results-panel");
  if (panel && s?.sheet) {
    const desktop = matchMedia("(min-width: 701px)").matches;
    if (desktop) {
      panel.classList.toggle("collapsed", s.sheet.collapsed);
      $("#panel-edge-toggle")?.classList.toggle("collapsed", s.sheet.collapsed);
    } else panel.classList.toggle("sheet-collapsed", s.sheet.low);
  }
  if (s?.compass) openCompassView();
  // Rafraîchi sur « Vous êtes rentré ? » : la question revient, puis le bilan.
  if (s?.returned && getOuting(s.returned)) offerReturned(() => openBilan(s.returned), s.returned);
  if (s?.media) openMedia(s.media).catch(() => {});
  dropOrphan();
  restoreScroll(s?.scroll);
}
