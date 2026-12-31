// Sancho Rossi — boussole plein écran : cap, position en grand, copie et partage.
// Ouverte depuis le bouton boussole de la carte (map.js) et de la navigation (nav.js).
import { state } from "./state.js";
import { startCompass, stopCompass, shortestRotate } from "./compass.js";
import { savePos, shareSosPosition, fmtAge } from "./security.js";
import { openOverlay, closeOverlay, overlayOpen } from "./overlay.js";
import { toast } from "./toast.js";
import { tick } from "./haptic.js";

const CARDINALS_FR = ["N", "NE", "E", "SE", "S", "SO", "O", "NO"];
export const cardinalFr = (deg) => CARDINALS_FR[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

const $ = (id) => document.getElementById(id);
let heading = null;
let needleDeg = 0;
let ticker = null;
let watchId = null;
let orientation = null; // { label(), toggle() } : action sur l'orientation de la carte

function onHeading(h) {
  heading = h;
  requestAnimationFrame(paintHeading);
}

function paintHeading() {
  if (heading == null) return;
  needleDeg = shortestRotate(needleDeg, heading);
  $("compass-view-needle").style.transform = `rotate(${needleDeg}deg)`;
  $("compass-view-deg").classList.remove("is-empty");
  $("compass-view-deg").textContent = `${Math.round(heading) % 360}°`;
  $("compass-view-card").textContent = cardinalFr(heading);
}

function paintPosition() {
  const p = state.lastPos;
  $("compass-view-coords").textContent = p ? `${p.lat.toFixed(5)}\n${p.lon.toFixed(5)}` : "Position inconnue";
  $("compass-view-copy").disabled = !p;
  $("compass-view-alt").textContent = p?.alt != null ? `${p.alt.toLocaleString("fr-FR")} m` : "—";
  $("compass-view-acc").textContent = p ? `±${p.acc} m` : "—";
  const age = $("compass-view-age");
  age.textContent = p ? fmtAge(Date.now() - p.ts) : "—";
  age.parentElement.classList.toggle("is-old", !!p && Date.now() - p.ts > 120000);
}

function paintOrientation() {
  const btn = $("compass-view-orient");
  const label = orientation?.label();
  btn.classList.toggle("hidden", !label);
  btn.textContent = label || "";
}

function hide() {
  $("compass-view").classList.add("hidden");
  stopCompass(onHeading);
  clearInterval(ticker);
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

export const isCompassOpen = () => overlayOpen("compass");

/** À appeler dans le geste utilisateur (permission capteur iOS). */
export function openCompassView(opts = {}) {
  orientation = opts.orientation || null;
  $("compass-view").classList.remove("hidden");
  openOverlay("compass", hide);
  startCompass(onHeading);
  paintPosition();
  paintOrientation();
  clearInterval(ticker);
  ticker = setInterval(paintPosition, 1000);
  if (watchId == null && navigator.geolocation) {
    watchId = navigator.geolocation.watchPosition(
      (pos) => { savePos(pos); paintPosition(); }, () => {},
      { enableHighAccuracy: true, maximumAge: 5000 });
  }
}

const HOLD_MS = 500;

/**
 * Le geste d'un bouton boussole : un toucher remet le nord (`tap`), un appui maintenu (ou un
 * clic droit) ouvre la boussole avec la position.
 */
export function bindCompass(btn, { tap, orientation } = {}) {
  if (!btn) return;
  let timer = null, held = false, from = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  const open = () => {
    cancel();
    held = true;
    navigator.vibrate?.(10);
    openCompassView({ orientation });
  };
  // Au relâchement : iOS n'accorde le capteur que dans un geste, et le clic qui suit un appui
  // long ne doit rien toucher sur l'écran qui vient de s'ouvrir sous le doigt.
  const release = () => {
    cancel();
    if (!held) return;
    if (isCompassOpen()) startCompass(onHeading);
    const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 350);
  };
  btn.addEventListener("pointerdown", (e) => {
    held = false;
    if (e.button !== 0) return;
    from = [e.clientX, e.clientY];
    cancel();
    timer = setTimeout(open, HOLD_MS);
    window.addEventListener("pointerup", release, { once: true });
  });
  btn.addEventListener("pointermove", (e) => {
    if (timer && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 10) cancel();
  });
  btn.addEventListener("pointercancel", cancel);
  btn.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!held) open(); });
  btn.addEventListener("click", () => { if (!held) { tick(); tap?.(); } });
}

export function initCompassView() {
  $("compass-view-close").addEventListener("click", () => closeOverlay("compass"));
  $("compass-view-share").addEventListener("click", () => shareSosPosition({ urgent: false }));
  $("compass-view-orient").addEventListener("click", () => { orientation?.toggle(); paintOrientation(); });
  $("compass-view-copy").addEventListener("click", () => {
    const p = state.lastPos;
    if (!p) return;
    const text = `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
    Promise.resolve(navigator.clipboard?.writeText(text))
      .then(() => toast("Coordonnées copiées.", { type: "success" }))
      .catch(() => toast("Copie impossible sur cet appareil.", { type: "error" }));
  });
}
