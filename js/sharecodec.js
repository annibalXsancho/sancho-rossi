// Sancho Rossi — format du lien de partage : pur (aucun DOM ni stockage), testé.
import { ANNOT_KINDS } from "./annotations.js";

const BUDGET = 1800; // caractères de payload visés (URL totale sous ~2000, marge messageries)
const DP_START = 0.00003; // ~3 m — tolérance Douglas-Peucker de départ, doublée si le lien dépasse le budget
const DP_MAX_ITERS = 12;

// ---------- base64url (UTF-8 sûr — un repère peut porter des accents/emoji) ----------
function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// ---------- Douglas-Peucker (simplification, mode "t") ----------
// Tolérance en degrés (plan, pas géodésique — suffisant pour un seuil de simplification).
export function douglasPeucker(points, tol) {
  if (points.length < 3) return points.slice();
  const sqTol = tol * tol;
  const keep = new Set([0, points.length - 1]);
  // Pile explicite : en récursif, un long tracé bruité déborde celle du navigateur.
  const todo = [[0, points.length - 1]];
  while (todo.length) {
    const [first, last] = todo.pop();
    let maxDist = 0, idx = -1;
    const [lat1, lon1] = points[first], [lat2, lon2] = points[last];
    const dx = lat2 - lat1, dy = lon2 - lon1;
    const norm = dx * dx + dy * dy;
    for (let i = first + 1; i < last; i++) {
      const [lat, lon] = points[i];
      let d;
      if (norm === 0) {
        d = (lat - lat1) ** 2 + (lon - lon1) ** 2;
      } else {
        const t = Math.max(0, Math.min(1, ((lat - lat1) * dx + (lon - lon1) * dy) / norm));
        d = (lat - (lat1 + t * dx)) ** 2 + (lon - (lon1 + t * dy)) ** 2;
      }
      if (d > maxDist) { maxDist = d; idx = i; }
    }
    if (maxDist > sqTol && idx !== -1) {
      keep.add(idx);
      todo.push([first, idx], [idx, last]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

// ---------- Polyline (algorithme Google, précision 5) ----------
function encodeNum(num) {
  let n = num < 0 ? ~(num << 1) : num << 1;
  let out = "";
  while (n >= 0x20) {
    out += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
    n >>= 5;
  }
  return out + String.fromCharCode(n + 63);
}
export function encodePolyline(points, precision = 5) {
  const factor = 10 ** precision;
  let out = "", prevLat = 0, prevLon = 0;
  for (const [lat, lon] of points) {
    const la = Math.round(lat * factor), lo = Math.round(lon * factor);
    out += encodeNum(la - prevLat) + encodeNum(lo - prevLon);
    prevLat = la; prevLon = lo;
  }
  return out;
}
export function decodePolyline(str, precision = 5) {
  const factor = 10 ** precision;
  let index = 0, lat = 0, lon = 0;
  const points = [];
  while (index < str.length) {
    let shift = 0, result = 0, byte;
    do { byte = str.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0; result = 0;
    do { byte = str.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20);
    lon += result & 1 ? ~(result >> 1) : result >> 1;
    points.push([lat / factor, lon / factor]);
  }
  return points;
}

const roundCoord = (v) => Math.round(v * 1e5) / 1e5;
const flattenTrack = (t) => (t.segments || [t.track]).flat();
const encodedLength = (payload) => b64urlEncode(JSON.stringify(payload)).length;

// Dégradations appliquées SEULEMENT si le lien dépasse encore le budget, dans l'ordre :
// notes tronquées à 140 puis 40 caractères, notes vidées, repères retirés en dernier
// recours. Chaque étape renvoie si elle a changé quelque chose (pour le flag `approx`).
const degradeSteps = [
  (p) => { let hit = false; p.pois.forEach((x) => { if (x[3].length > 140) { x[3] = x[3].slice(0, 140); hit = true; } }); return hit; },
  (p) => { let hit = false; p.pois.forEach((x) => { if (x[3].length > 40) { x[3] = x[3].slice(0, 40); hit = true; } }); return hit; },
  (p) => { const hit = p.pois.some((x) => x[3]); p.pois.forEach((x) => (x[3] = "")); return hit; },
  (p) => { const hit = p.pois.length > 0; p.pois = []; return hit; },
];

function finalize(payload, approxIn = false) {
  let approx = approxIn;
  let step = 0;
  while (encodedLength(payload) > BUDGET && step < degradeSteps.length) {
    if (degradeSteps[step](payload)) approx = true;
    step++;
  }
  return { encoded: b64urlEncode(JSON.stringify(payload)), approx };
}

// Itinéraire (+ repères) → contenu du fragment `#s=…`.
export function encodeShare(trailLike, marks = []) {
  const name = trailLike.name || "Itinéraire";
  const pois = marks.map((m) => [
    ANNOT_KINDS[m.kind] ? m.kind : "note", roundCoord(m.lat), roundCoord(m.lon), m.note || "",
  ]);

  if (Array.isArray(trailLike.waypoints) && trailLike.waypoints.length >= 2) {
    const payload = {
      v: 1, mo: "w", n: name,
      w: trailLike.waypoints.map((w) => [roundCoord(w.lat), roundCoord(w.lon), w.name || ""]),
      pois,
      ...(trailLike.own && { own: 1 }), // calculé sur l'appareil, et non par le serveur
    };
    return finalize(payload);
  }

  const track = flattenTrack(trailLike);
  let tol = DP_START;
  let approxGeom = false;
  let simplified = douglasPeucker(track, tol);
  let p = encodePolyline(simplified);
  for (let i = 0; i < DP_MAX_ITERS && encodedLength({ v: 1, mo: "t", n: name, p, pois }) > BUDGET; i++) {
    tol *= 2;
    simplified = douglasPeucker(track, tol);
    p = encodePolyline(simplified);
    approxGeom = true;
  }
  // Filet de sécurité : un tracé très dense et irrégulier (bruit GPS, virages serrés
  // rapprochés) peut résister à Douglas-Peucker — la distance perpendiculaire à la corde
  // reste grande même à forte tolérance. On garantit malgré tout la convergence par
  // décimation uniforme (un point sur deux, itéré) une fois la géométrie déjà simplifiée.
  while (encodedLength({ v: 1, mo: "t", n: name, p, pois }) > BUDGET && simplified.length > 2) {
    simplified = simplified.filter((_, i) => i % 2 === 0 || i === simplified.length - 1);
    p = encodePolyline(simplified);
    approxGeom = true;
  }
  return finalize({ v: 1, mo: "t", n: name, p, pois }, approxGeom);
}

// Fragment d'URL → payload ; null si ce n'est pas un lien de partage, erreur s'il est
// corrompu ou d'un format inconnu.
export function parseShareHash(hash) {
  const m = /^#s=(.+)$/.exec(hash);
  if (!m) return null;
  const payload = JSON.parse(b64urlDecode(m[1]));
  if (payload?.v !== 1 || (payload.mo !== "w" && payload.mo !== "t")) throw new Error("format inconnu");
  return payload;
}
