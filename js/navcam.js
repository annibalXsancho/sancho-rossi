// Sancho Rossi — la carte en navigation : deux vues, et rien d'autre.
//   « trace »  vue aérienne : tout le tracé cadré entre les volets, nord en haut, immobile.
//   « proche » vue rapprochée : inclinée, centrée sur moi, tournée comme le téléphone.
// Un geste sur la carte la libère ; « Recentrer » ou la boussole la reprend.
import { map, boundsOf, fitBoundsL } from "./map.js";
import { shortestRotate } from "./compass.js";

const NEAR_ZOOM = 17;        // environ 170 m de large au téléphone
const NEAR_PITCH = 50;
const NEAR_LOW = 0.7;        // ma position aux 7/10 de la carte visible : on voit devant soi
const ALL_MAX_ZOOM = 17;     // échelle projet : un tracé très court ne colle pas l'écran
const MARGIN = 28;
const MOVE_MS = 900;
const FRAME_MS = 30;         // au plus 30 images par seconde
const SMOOTH_MS = 220;
const TURN_MIN_DEG = 1.5;    // le capteur tremble : en dessous, la carte ne bouge pas
const TAP_MS = 350;          // laisse au double toucher le temps d'aboutir

const cam = {
  on: false, view: "trace", framed: true, bounds: null, start: null,
  pos: null, sensor: null, course: null, aim: 0,
  drawn: null,               // { lat, lon, bearing } affichés, à la poursuite de pos et aim
  raf: 0, last: 0, waitUntil: 0,
  onState: null, onDraw: null,
};
const fingers = new Set();

export const camView = () => cam.view;
export const camFramed = () => cam.framed;
/** La vue rapprochée place elle-même le marqueur, pour qu'il glisse avec la carte. */
export const camDrives = () => cam.on && cam.view === "proche" && cam.framed;
/** Le sens du téléphone ; sans capteur, celui de la marche. */
export const camHeading = () => cam.sensor ?? cam.course;

export function startCam({ line, start, view, onState, onDraw }) {
  Object.assign(cam, {
    on: true, view: view === "proche" ? "proche" : "trace", framed: true, bounds: boundsOf(line), start,
    pos: null, sensor: null, course: null, aim: 0, drawn: null, onState, onDraw,
  });
  onState();
}

export function stopCam() {
  cam.on = false;
  cancelAnimationFrame(cam.raf);
  cam.raf = 0;
}

/** Mode primal : la carte est figée, puis reprend la vue choisie. */
export function pauseCam(on) {
  if (on) { stopCam(); return; }
  cam.on = true;
  cam.framed = true;
  frameCam(0);
}

export function setCamView(view) {
  cam.view = view;
  cam.framed = true;
  frameCam();
}

export function camFix(lat, lon, course) {
  const first = !cam.pos;
  cam.pos = [lat, lon];
  cam.course = course;
  if (first && camDrives()) frameCam();
  else aim();
}

export function camSensor(heading) {
  cam.sensor = heading;
  aim();
}

function aim() {
  const h = camHeading();
  if (h != null && Math.abs(shortestRotate(cam.aim, h) - cam.aim) > TURN_MIN_DEG) cam.aim = h;
  kick();
}

// Place prise par les volets sur chaque bord de la carte (téléphone droit, couché, Mac).
function insets() {
  const box = map.getContainer().getBoundingClientRect();
  const rect = (sel) => {
    const r = document.querySelector(sel)?.getBoundingClientRect();
    return r?.width ? { left: r.left - box.left, right: r.right - box.left, top: r.top - box.top, bottom: r.bottom - box.top } : null;
  };
  const w = box.width, h = box.height, out = { top: 0, bottom: 0, left: 0, right: 0, w, h };
  const head = rect("#nav-hud .nav-top"), sheet = rect("#nav-sheet"), fabs = rect("#nav-hud .nav-fabs");
  for (const r of [head, sheet]) {
    if (!r) continue;
    if (r.right < w * 0.6) out.left = Math.max(out.left, r.right);
    else if (r.left > w * 0.4) out.right = Math.max(out.right, w - r.left);
    else if (r === head) out.top = r.bottom;
    else out.bottom = Math.max(0, h - r.top);
  }
  out.buttons = fabs ? w - fabs.left : 0;
  return out;
}

function nearOffset() {
  const i = insets();
  const y = i.top + Math.max(0, i.h - i.top - i.bottom) * NEAR_LOW;
  return [(i.left - i.right) / 2, y - i.h / 2];
}

/** (Re)cadre la vue choisie. */
export function frameCam(ms = MOVE_MS) {
  if (!cam.on) return;
  cam.framed = true;
  cam.onState();
  if (cam.view === "trace") {
    const i = insets(), right = Math.max(i.right, i.buttons) + 12;
    if (i.h - i.top - i.bottom < 4 * MARGIN) return; // chiffres dépliés : plus de place pour la carte
    fitBoundsL(cam.bounds, {
      padding: { top: i.top + MARGIN, bottom: i.bottom + MARGIN, left: i.left + MARGIN, right },
      maxZoom: ALL_MAX_ZOOM, bearing: 0, pitch: 0, duration: ms,
    });
    return;
  }
  const [lat, lon] = cam.pos || cam.start;
  cam.aim = camHeading() ?? cam.aim;
  cam.drawn = { lat, lon, bearing: cam.aim };
  if (cam.pos) cam.onDraw(lat, lon);
  map.easeTo({ center: [lon, lat], zoom: NEAR_ZOOM, pitch: NEAR_PITCH, bearing: cam.aim, offset: nearOffset(), duration: ms });
  cam.waitUntil = performance.now() + ms;
  kick();
}

// La poursuite ne tourne que s'il y a un écart à combler : téléphone immobile, rien ne se redessine.
function kick() {
  if (!cam.raf && camDrives() && cam.drawn) cam.raf = requestAnimationFrame(follow);
}

function follow(now) {
  cam.raf = 0;
  if (!camDrives()) return;
  if (fingers.size || now < cam.waitUntil || now - cam.last < FRAME_MS) { kick(); return; }
  const k = 1 - Math.exp(-Math.min(200, now - cam.last) / SMOOTH_MS);
  cam.last = now;
  const d = cam.drawn, [lat, lon] = cam.pos || cam.start;
  const turn = shortestRotate(d.bearing, cam.aim) - d.bearing;
  const far = Math.max(Math.abs(lat - d.lat), Math.abs(lon - d.lon)) > 2e-6; // ~20 cm
  if (!far && Math.abs(turn) < 0.2) return;
  d.lat += (lat - d.lat) * k;
  d.lon += (lon - d.lon) * k;
  d.bearing += turn * k;
  cam.onDraw(d.lat, d.lon);
  // `follow` : les écouteurs de la carte qui ne servent qu'aux gestes ignorent ces images.
  map.easeTo({ center: [d.lon, d.lat], bearing: d.bearing, offset: nearOffset(), duration: 0 }, { follow: true });
  kick();
}

// Les mouvements de l'appli n'ont pas d'`originalEvent` : seul un geste libère la carte.
function onGesture(e) {
  if (!cam.on || !cam.framed || !e.originalEvent) return;
  cam.framed = false;
  cam.onState();
}

export function initCam() {
  for (const ev of ["dragstart", "rotatestart", "zoomstart", "pitchstart"]) map.on(ev, onGesture);
  map.on("resize", () => { if (cam.framed) frameCam(0); });
  document.getElementById("nav-sheet")?.addEventListener("transitionend", (e) => {
    if (e.target.id === "nav-sheet" && e.propertyName === "transform" && cam.framed) frameCam(300);
  });
  // Déplacer la carte interrompt le geste en cours : on s'arrête tant qu'un doigt est posé.
  const el = map.getCanvasContainer();
  const wait = () => { cam.waitUntil = Math.max(cam.waitUntil, performance.now() + TAP_MS); };
  el.addEventListener("pointerdown", (e) => fingers.add(e.pointerId), true);
  el.addEventListener("wheel", wait, { capture: true, passive: true });
  for (const ev of ["pointerup", "pointercancel"]) {
    window.addEventListener(ev, (e) => { if (fingers.delete(e.pointerId)) wait(); }, true);
  }
}
