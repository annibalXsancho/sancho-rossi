// Sancho Rossi — la trace réellement parcourue : filtrage du GPS et chiffres. Fonctions PURES.
// Un point = { t, lat, lon, ele, acc, g } ; `g: 1` ouvre un tronçon. Entre deux tronçons on ne
// sait pas ce qui s'est passé (écran éteint, pause, rechargement) : rien n'est relié ni compté.
import { haversineKm } from "./geo.js";

export const MAX_ACC_M = 50;     // au-delà, le point est trop vague pour dessiner un chemin
export const GAP_MS = 60000;     // silence du GPS au-delà duquel on ne relie plus…
export const GAP_MIN_M = 50;     // …si l'on a réellement bougé
const MIN_MOVE_M = 8;            // en deçà : tremblement à l'arrêt
const MAX_SPEED_MS = 12;         // saut impossible à pied
const MOVING_MS = 0.3;           // en deçà : à l'arrêt
const ELE_HYST_M = 10;           // l'altitude GPS oscille bien plus que celle d'un profil

const meters = (a, b) => haversineKm([a.lat, a.lon], [b.lat, b.lon]) * 1000;

// `push(fix)` renvoie le point à enregistrer, ou null. `cut()` force un nouveau tronçon.
export function createFilter(last = null) {
  let seen = last?.t || 0;  // dernier relevé exploitable, retenu ou non
  let forced = false;
  let jumps = 0;
  return {
    cut() { forced = true; },
    push({ t, lat, lon, ele = null, acc = null }) {
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || acc > MAX_ACC_M) return null;
      if (last && t <= seen) return null;
      const p = { t, lat, lon, ele, acc, g: 0 };
      const open = () => { forced = false; jumps = 0; seen = t; last = { ...p, g: 1 }; return last; };
      if (!last || forced) return open();
      const d = meters(last, p);
      if (t - seen > GAP_MS && d >= GAP_MIN_M) return open();
      if (d < Math.max(MIN_MOVE_M, Math.min(acc || 0, 25))) { seen = t; jumps = 0; return null; }
      if (d / ((t - seen) / 1000) > MAX_SPEED_MS) {
        // Trois « sauts » de suite : c'est le point retenu qui était faux, on repart d'ici.
        return ++jumps >= 3 ? open() : null;
      }
      jumps = 0; seen = t; last = p;
      return p;
    },
  };
}

export function segmentsOf(points) {
  const out = [];
  for (const p of points) {
    if (p.g || !out.length) out.push([]);
    out[out.length - 1].push(p);
  }
  return out;
}

// Altitude GPS lissée puis hystérésis, tronçon par tronçon.
function climb(seg) {
  const e = seg.map((p) => p.ele).filter((v) => v != null);
  if (e.length < 2) return null;
  const s = e.map((_, i) => {
    const w = e.slice(Math.max(0, i - 2), i + 3);
    return w.reduce((a, b) => a + b, 0) / w.length;
  });
  let up = 0, down = 0, ref = s[0];
  for (const v of s) {
    if (v - ref > ELE_HYST_M) { up += v - ref; ref = v; }
    else if (ref - v > ELE_HYST_M) { down += ref - v; ref = v; }
  }
  return { up, down };
}

export function traceStats(points) {
  let m = 0, moving = 0, up = 0, down = 0, hasEle = false;
  const segs = segmentsOf(points);
  for (const seg of segs) {
    for (let i = 1; i < seg.length; i++) {
      const d = meters(seg[i - 1], seg[i]), dt = seg[i].t - seg[i - 1].t;
      m += d;
      if (dt > 0 && d / (dt / 1000) >= MOVING_MS) moving += dt;
    }
    const c = climb(seg);
    if (c) { hasEle = true; up += c.up; down += c.down; }
  }
  return {
    km: Math.round(m / 10) / 100,
    movingMs: moving,
    gain: hasEle ? Math.round(up) : null,
    loss: hasEle ? Math.round(down) : null,
    gaps: Math.max(0, segs.length - 1),
    points: points.length,
  };
}
