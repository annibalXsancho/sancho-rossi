// Sancho Rossi — image plein écran avec zoom (pincement, molette, double toucher).
import { openOverlay, closeOverlay } from "./overlay.js";

const $ = (id) => document.getElementById(id);
const MAX = 8;
let view = { s: 1, x: 0, y: 0 };
let current = null; // { key, url, onDelete }
const pointers = new Map();
let lastTap = 0;

const paint = () => { $("viewer-img").style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`; };

// Zoom autour d'un point (coordonnées écran) : il reste sous le doigt.
function zoomAt(s, cx, cy) {
  const r = $("viewer-stage").getBoundingClientRect();
  const px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
  s = Math.min(MAX, Math.max(1, s));
  const k = s / view.s;
  view = s === 1 ? { s: 1, x: 0, y: 0 } : { s, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
  paint();
}

export const viewerKey = () => current?.key || null;

export function openViewer({ key = null, url, caption = "", onDelete = null }) {
  current = { key, url, onDelete };
  view = { s: 1, x: 0, y: 0 };
  pointers.clear();
  $("viewer-img").src = url;
  paint();
  $("viewer-caption").textContent = caption;
  const del = $("viewer-delete");
  del.textContent = "Supprimer";
  del.classList.toggle("hidden", !onDelete);
  del.dataset.armed = "";
  $("viewer").classList.remove("hidden");
  openOverlay("viewer", () => {
    $("viewer").classList.add("hidden");
    $("viewer-img").removeAttribute("src");
    URL.revokeObjectURL(current.url);
    current = null;
  });
}

export function initViewer() {
  $("viewer-close").addEventListener("click", () => closeOverlay("viewer"));
  $("viewer-delete").addEventListener("click", (e) => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = "1"; b.textContent = "Confirmer"; return; }
    const onDelete = current.onDelete;
    closeOverlay("viewer");
    onDelete();
  });

  const stage = $("viewer-stage");
  stage.addEventListener("wheel", (e) => { e.preventDefault(); zoomAt(view.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY); }, { passive: false });
  stage.addEventListener("pointerdown", (e) => {
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      if (e.timeStamp - lastTap < 300) zoomAt(view.s > 1 ? 1 : 3, e.clientX, e.clientY);
      lastTap = e.timeStamp;
    }
  });
  stage.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const next = { x: e.clientX, y: e.clientY };
    if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== e.pointerId)[1];
      const before = Math.hypot(p.x - other.x, p.y - other.y);
      const after = Math.hypot(next.x - other.x, next.y - other.y);
      view.x += (next.x - p.x) / 2;
      view.y += (next.y - p.y) / 2;
      if (before) zoomAt(view.s * (after / before), (next.x + other.x) / 2, (next.y + other.y) / 2);
    } else if (view.s > 1) {
      view.x += next.x - p.x;
      view.y += next.y - p.y;
      paint();
    }
    pointers.set(e.pointerId, next);
  });
  for (const ev of ["pointerup", "pointercancel"]) stage.addEventListener(ev, (e) => pointers.delete(e.pointerId));
}
