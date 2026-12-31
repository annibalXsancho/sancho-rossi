// Sancho Rossi — capteur d'orientation physique, partagé (extrait de S-V2-BOUSSOLE)
//
// Module à abonnés multiples : la vue carte (boussole continue) et le HUD de
// navigation (aiguille du bouton d'orientation) peuvent tous deux demander le cap
// capteur en même temps sans se marcher dessus — le listener navigateur n'est
// attaché qu'une fois (premier abonné) et détaché seulement au dernier départ.
//
// Retour terrain (25/07/2026) : sur Brave/Android le capteur est bloqué par défaut
// (réglage « Motion Sensors » par site, sans prompt contrairement à iOS Safari) —
// pas un bug de l'app, mais on prévient l'utilisateur si aucun évènement n'arrive.
import { toast } from "./toast.js";

const NO_SIGNAL_MS = 5000;

let sensorHeading = null; // dernier cap capteur (0-360°, nord réel) ; null = jamais reçu
let sensorAttached = false;
const subscribers = new Set();
let noSignalTimer = null;
let hintShown = false; // une seule fois par session, pas la peine de persister en localStorage

/**
 * Cap (0-360°) du haut de l'ÉCRAN, d'après les angles W3C et la rotation de l'écran. Téléphone
 * dressé devant soi, le haut de l'écran vise le ciel : c'est alors le dos de l'appareil qui
 * donne la direction ; entre les deux, l'un relaie l'autre sans saut.
 */
export function screenHeading(alpha, beta, gamma, screenAngle = 0) {
  const rad = Math.PI / 180;
  const [sa, ca, sb, cb, sg, cg] = [alpha, beta, gamma].flatMap((d) => [Math.sin(d * rad), Math.cos(d * rad)]);
  const sr = Math.sin(screenAngle * rad), cr = Math.cos(screenAngle * rad);
  // Axes de l'appareil (droite, haut, face) exprimés en [est, nord, ciel].
  const x = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg];
  const y = [-sa * cb, ca * cb, sb];
  const z = [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg];
  const up = y.map((v, i) => v * cr + x[i] * sr);
  const t = Math.max(0, Math.min(1, (Math.abs(up[2]) - 0.77) / 0.21)); // relais de 50° à 80°
  const back = t * t * (3 - 2 * t);
  return (Math.atan2(up[0] - z[0] * back, up[1] - z[1] * back) / rad + 360) % 360;
}

function hintUnavailable() {
  if (hintShown) return;
  hintShown = true;
  toast("Boussole indisponible : capteurs de mouvement non autorisés.", { type: "info" });
}

function onDeviceOrientation(e) {
  let heading;
  const turned = screen.orientation?.angle ?? window.orientation ?? 0;
  if (typeof e.webkitCompassHeading === "number") {
    if (e.webkitCompassAccuracy < 0) return; // boussole non calibrée
    heading = e.webkitCompassHeading + turned; // iOS : cap du haut de l'APPAREIL, pas de l'écran
  } else if (e.absolute && e.alpha != null) {
    heading = screenHeading(e.alpha, e.beta || 0, e.gamma || 0, turned);
  } else {
    return; // orientation relative non calibrée au nord : pas fiable, on ignore
  }
  sensorHeading = (heading + 360) % 360;
  clearTimeout(noSignalTimer);
  noSignalTimer = null;
  subscribers.forEach((cb) => cb(sensorHeading));
}

/**
 * S'abonne au cap capteur. `onHeading(heading)` est rappelé à chaque relevé ; si un
 * cap est déjà connu, l'abonné le reçoit tout de suite (pas besoin d'attendre le
 * prochain évènement physique pour se synchroniser).
 */
export async function startCompass(onHeading) {
  subscribers.add(onHeading);
  if (sensorHeading != null) onHeading(sensorHeading);
  if (sensorAttached) return;

  if (typeof DeviceOrientationEvent?.requestPermission === "function") {
    try {
      const perm = await DeviceOrientationEvent.requestPermission();
      if (perm !== "granted") { hintUnavailable(); return; } // les abonnés restent sur leur repli
    } catch {
      return; // pas de geste utilisateur actif (ex. reprise auto après reload) : on abandonne
    }
  }
  const evt = "ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation";
  window.addEventListener(evt, onDeviceOrientation);
  sensorAttached = true;

  if (!hintShown) {
    noSignalTimer = setTimeout(hintUnavailable, NO_SIGNAL_MS);
  }
}

export function stopCompass(onHeading) {
  subscribers.delete(onHeading);
  if (subscribers.size > 0) return;
  window.removeEventListener("deviceorientationabsolute", onDeviceOrientation);
  window.removeEventListener("deviceorientation", onDeviceOrientation);
  sensorAttached = false;
  sensorHeading = null;
  clearTimeout(noSignalTimer);
  noSignalTimer = null;
}

// Plus courte distance angulaire de `current` vers `target` (degrés, non bornés) —
// évite qu'un passage 359°→0° fasse visuellement un tour complet au lieu d'un petit pas.
export function shortestRotate(current, target) {
  const delta = (((target - current) % 360) + 540) % 360 - 180;
  return current + delta;
}
