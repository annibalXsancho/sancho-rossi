// Sancho Rossi — un seul volet à la fois sur la carte.
//
// Chaque volet s'annonce en s'ouvrant : celui qui était là se ferme. `body[data-panel]` dit au
// CSS lequel est en place ; sans volet, l'accueil (ou la réglette météo) occupe le bas. Les
// calques passent PAR-DESSUS (`body[data-over]`) : on change de fond sans quitter l'itinéraire
// qu'on dessine. Échap et le retour matériel ferment le volet.
import { openOverlay, closeOverlay } from "./overlay.js";
import { isPhone } from "./sheet.js";

const el = (id) => document.getElementById(id);
const inNav = () => document.body.classList.contains("nav-active");

// ---------- Volet principal ----------
let current = null; // { name, close, stepBack }

/**
 * Ouvre un volet. Faux si celui en place refuse de se fermer (brouillon qu'on garde).
 * `stepBack` : ce que fait le retour, quand il ne ferme pas d'emblée (sous-écran du volet).
 */
export function openPanel(name, close, stepBack = close) {
  closeOver();
  if (current && current.name !== name) {
    const prev = current;
    prev.close();
    if (current === prev) return false;
  }
  current = { name, close, stepBack };
  document.body.dataset.panel = name;
  openOverlay("volet", back);
  return true;
}

export function closePanel(name) {
  if (current?.name !== name) return;
  current = null;
  delete document.body.dataset.panel;
  closeOverlay("volet");
}

/** Ferme ce qui est ouvert, sauf `except` — au départ d'une navigation. */
export function clearPanels(except) {
  closeOver();
  if (current && current.name !== except) current.close();
}

function back() {
  if (!current) return;
  const { name, stepBack } = current;
  if (inNav()) { /* brouillon gardé sous la navigation */ }
  // Volet resté ouvert pendant qu'on lisait un autre onglet : retour à la carte d'abord.
  else if (el("view-carte").classList.contains("hidden")) document.querySelector('.tab-nav-btn[data-view="carte"]').click();
  else stepBack();
  if (current?.name === name) openOverlay("volet", back); // toujours là : le prochain retour le fermera
}

// ---------- Volet posé par-dessus ----------
let over = null; // { name, close }

export function openOver(name, close) {
  over = { name, close };
  document.body.dataset.over = name;
  openOverlay("dessus", closeOver);
}

export function closeOver() {
  if (!over) return;
  const { close } = over;
  over = null;
  delete document.body.dataset.over;
  close();
  closeOverlay("dessus");
}

export const isOver = (name) => over?.name === name;

// ---------- Place prise par les volets ----------
// Hauteur visible du volet du bas : l'échelle, le crédit de la carte et les boutons de la
// navigation se posent juste au-dessus ; s'il ne reste plus la place, les boutons s'effacent.
const PHONE_DOCK = ["layers-panel", "trail-preview", "place-sheet", "loops-bar", "plan-bar", "train-panel", "meteo-bar", "results-panel", "nav-sheet", "primal-panel"];
const DESK_DOCK = ["plan-result", "meteo-bar"]; // les autres volets sont à gauche
const shown = (node) => !!node?.getClientRects().length && getComputedStyle(node).visibility !== "hidden";

function dockHeight() {
  let h = 0;
  for (const id of isPhone() ? PHONE_DOCK : DESK_DOCK) {
    const node = el(id);
    if (!shown(node)) continue;
    h = Math.max(h, node.classList.contains("sheet-collapsed")
      ? parseFloat(node.style.getPropertyValue("--sheet-peek")) || 0 : node.offsetHeight);
  }
  return h && !isPhone() ? h + 16 : h; // sur ordinateur, le volet flotte à 16 px du bord
}

let raf = 0;
function measure() {
  raf = 0;
  const view = el("view-carte").clientHeight;
  if (!view) return; // autre onglet : la dernière mesure reste bonne
  const h = dockHeight();
  document.body.style.setProperty("--dock-h", `${h}px`);
  document.body.classList.toggle("dock-tall", view - h < (inNav() ? 420 : 316));
}
const later = () => { raf ||= requestAnimationFrame(measure); };

export function initPanels() {
  const size = new ResizeObserver(later);
  const cls = new MutationObserver(later);
  for (const id of new Set([...PHONE_DOCK, ...DESK_DOCK, "view-carte"])) {
    size.observe(el(id));
    cls.observe(el(id), { attributes: true, attributeFilter: ["class", "style"] });
  }
  cls.observe(document.body, { attributes: true, attributeFilter: ["class", "data-panel", "data-over"] });
  addEventListener("resize", later);
  measure();
}

/** Marges à laisser autour d'un tracé qu'on cadre : tout ce qui recouvre la carte. */
export function mapInsets() {
  measure();
  const box = el("map").getBoundingClientRect();
  const view = el("view-carte").getBoundingClientRect();
  const dock = parseFloat(document.body.style.getPropertyValue("--dock-h")) || 0;
  const phone = isPhone();
  const side = phone ? null : ["primal-panel", "nav-sheet", "plan-bar", "train-panel", "loops-bar", "results-panel"].map(el)
    .find((n) => shown(n) && !n.classList.contains("collapsed"));
  // Sur un petit écran, un volet haut ne doit pas réduire le cadre à rien.
  return {
    top: view.top - box.top + (phone ? 84 : 32),
    left: side ? side.offsetLeft + side.offsetWidth + 32 : 40,
    right: phone ? 40 : 96,
    bottom: Math.min(box.bottom - view.bottom + dock + 40, box.height - 220),
  };
}
