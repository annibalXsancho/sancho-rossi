// Sancho Rossi — tracer un itinéraire en suivant les sentiers.
//
// Chaque tronçon (d'un point de passage au suivant) est calculé à part et gardé : ajouter un
// point ne recalcule que ce qui change. Dans l'ordre :
//   1. sur l'appareil (trailnet.js), en moins d'une seconde ;
//   2. par le serveur (brouter.js), si les données de sentiers n'arrivent pas ou si les deux
//      points sont trop loin l'un de l'autre ;
//   3. en ligne droite quand aucun sentier ne relie les deux points — toujours signalé.
// Le serveur sert ensuite, en arrière-plan, à connaître la difficulté (T1…T6) et le revêtement :
// lui seul les a. Il ne change jamais le tracé affiché.
import { createNet, toRoute } from "./trailnet.js";
import { brouterRoute } from "./brouter.js";
import { elevationsAlong } from "./dem.js";
import { trackLocator, pointIndexes } from "./annotations.js";
import { cumulativeKm } from "./metrics.js";
import { fetchRetry } from "./net.js";

const SOURCE = "https://tiles.openfreemap.org/planet";
const SOURCE_KEY = "sr-sentiers"; // { url, at } : la dernière adresse des tuiles
const SOURCE_DAYS = 30;
const STEP_KM = 0.05;    // un point au moins tous les 50 m : sinon le profil saute les bosses
const KEEP_LEGS = 1000;

// ---------- Données de sentiers ----------
// L'adresse des tuiles porte la date des données ; le serveur répond aussi aux anciennes. On garde
// donc la même un mois : rien à demander avant de tracer, et les tuiles déjà vues, que le
// navigateur conserve, resservent sans réseau.
let source = null;

async function findSource() {
  let known = null;
  try { known = JSON.parse(localStorage.getItem(SOURCE_KEY)); } catch { /* illisible : on redemande */ }
  if (known && Date.now() - known.at < SOURCE_DAYS * 864e5) return known.url;
  try {
    const url = (await (await fetchRetry(SOURCE, { timeout: 8000, retries: 1 })).json()).tiles[0];
    try { localStorage.setItem(SOURCE_KEY, JSON.stringify({ url, at: Date.now() })); } catch { /* stockage plein */ }
    return url;
  } catch (err) {
    if (known) return known.url;
    throw err;
  }
}

async function getTile(x, y) {
  source ??= findSource().catch((err) => { source = null; throw err; });
  const url = (await source).replace("{z}", 14).replace("{x}", x).replace("{y}", y);
  const res = await fetchRetry(url, { timeout: 8000 });
  if (!res.ok) throw new Error(`sentiers ${x}/${y} : ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

const net = createNet(getTile);

/** Charge les sentiers et le relief autour d'un point : le tronçon suivant n'attendra pas. */
export function preload(point) {
  net.leg(point, point).catch(() => {});
  elevationsAlong([point]).catch(() => {});
}

// ---------- Tronçons ----------
// "lat,lon lat,lon" → { track, ways, straight, rated (difficulté connue), own (fait ici) }
const legs = new Map();
const keyOf = (a, b) => [...a, ...b].map((v) => v.toFixed(6)).join();
const pairs = (points) => points.slice(1).map((b, i) => [points[i], b]);

/** Tronçon déjà calculé (dans un sens ou dans l'autre), ou undefined. */
function knownLeg(a, b) {
  const leg = legs.get(keyOf(a, b));
  if (leg) return leg;
  const back = legs.get(keyOf(b, a));
  return back && keep(a, b, { ...back, track: [...back.track].reverse(), ways: [...back.ways].reverse() });
}

function keep(a, b, leg) {
  if (legs.size >= KEEP_LEGS) legs.delete(legs.keys().next().value);
  legs.set(keyOf(a, b), leg);
  return leg;
}

async function computeLeg(a, b, { signal, local }) {
  let found;
  try {
    found = await net.leg(a, b);
  } catch (err) {
    if (local) throw err;
    const { track, ways } = await brouterRoute([a, b], { signal }).catch(() => { throw err; });
    return { track, ways, rated: true };
  }
  return { ...(found ? toRoute(found) : { track: [a, b], ways: [], straight: true }), own: true };
}

// Points intermédiaires sur les longues lignes droites.
function dense(track) {
  const km = cumulativeKm(track), out = [track[0]];
  for (let i = 1; i < track.length; i++) {
    const n = Math.ceil((km[i] - km[i - 1]) / STEP_KM), [la, lo] = track[i - 1], [lb, lp] = track[i];
    for (let k = 1; k < n; k++) out.push([+(la + ((lb - la) * k) / n).toFixed(6), +(lo + ((lp - lo) * k) / n).toFixed(6)]);
    out.push(track[i]);
  }
  return out;
}

/**
 * Tronçons de l'itinéraire tels qu'on les connaît à l'instant : [{ track, straight }]. Droit =
 * pas de sentier, ou pas encore calculé ; il relie alors les bouts de sentier voisins.
 */
export function legsAlong(points) {
  const list = pairs(points).map(([a, b]) => knownLeg(a, b)).map((leg) => (leg?.straight ? null : leg));
  return list.map((leg, i) => {
    if (leg) return { track: leg.track, straight: false };
    const before = list[i - 1]?.track, after = list[i + 1]?.track;
    return { track: [before ? before[before.length - 1] : points[i], after ? after[0] : points[i + 1]], straight: true };
  });
}

/**
 * Itinéraire passant par `points` [[lat, lon]…] → { track, distance (km), ways, offKm, own }.
 * `own` : fait entièrement ici, le même calcul le redonnera à l'identique. Les altitudes
 * viennent ensuite (`elevationsAlong`) : le tracé s'affiche sans les attendre. Lève une erreur
 * si un tronçon n'a pas pu être calculé (réseau) ; les autres sont gardés.
 * `local` : ne jamais solliciter le serveur (essais nombreux de « Boucle »).
 */
export async function trailRoute(points, { signal, local } = {}) {
  const got = await Promise.allSettled(pairs(points).map(async ([a, b]) =>
    knownLeg(a, b) || keep(a, b, await computeLeg(a, b, { signal, local }))));
  const failed = got.find((g) => g.status === "rejected");
  if (failed) throw failed.reason;
  const track = [];
  let offKm = 0;
  for (const leg of legsAlong(points)) {
    if (leg.straight) offKm += cumulativeKm(leg.track)[1];
    for (const p of dense(leg.track)) {
      const last = track[track.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) track.push(p);
    }
  }
  if (track.length < 2) throw new Error("points confondus");
  const km = cumulativeKm(track);
  return { track, distance: km[km.length - 1], ways: waysAlong(points), offKm, own: got.every((g) => g.value.own) };
}

/** La même chose d'un bloc, altitudes comprises (lien reçu, recalage d'un GPX). */
export async function fullRoute(points, options) {
  const route = await trailRoute(points, options);
  return { ...route, eles: await elevationsAlong(route.track).catch(() => null) };
}

const unknownWay = (m) => [{ distM: m, tags: {} }];

/** Voies de l'itinéraire, avec ce que le serveur en a dit depuis. */
export const waysAlong = (points) => pairs(points).flatMap(([a, b]) => {
  const leg = knownLeg(a, b);
  return !leg || leg.straight || !leg.ways.length ? unknownWay(cumulativeKm(leg?.track || [a, b]).pop() * 1000) : leg.ways;
});

// ---------- Garder un tracé existant ----------
/** Rester où l'on était : les tronçons calculés survivent au rafraîchissement, sans réseau. */
export const keptLegs = (points) => pairs(points).map(([a, b]) => knownLeg(a, b) || null);
export const restoreLegs = (points, kept) => pairs(points).forEach(([a, b], i) => kept?.[i] && keep(a, b, kept[i]));

/** « Modifier » : le tracé enregistré reste tel quel, seuls les tronçons touchés seront recalculés. */
export function seedLegs(points, track, ways = []) {
  const at = pointIndexes(track, points), km = cumulativeKm(track);
  const scale = ways.reduce((m, w) => m + (w.distM || 0), 0) / (km[km.length - 1] || 1);
  pairs(points).forEach(([a, b], i) => {
    const from = at[i], to = at[i + 1];
    if (to <= from) return;
    let m = 0;
    const part = [];
    for (const way of ways) {
      const start = Math.max(m, km[from] * scale), stop = Math.min(m += way.distM || 0, km[to] * scale);
      if (stop > start) part.push({ ...way, distM: stop - start });
    }
    keep(a, b, { track: track.slice(from, to + 1), ways: part, rated: part.length > 0 });
  });
}

// ---------- Difficulté et revêtement (serveur, en arrière-plan) ----------
// Un tronçon à la fois : le serveur est partagé. On lui fait suivre NOTRE tracé, un point tous
// les 400 m, et sa réponse n'est gardée que si c'est bien le même chemin.
let queue = Promise.resolve();

export function rateLegs(points, wanted, done) {
  for (const [a, b] of pairs(points)) {
    const leg = knownLeg(a, b);
    if (!leg || leg.straight || leg.rated) continue;
    leg.rated = true;
    queue = queue.then(async () => {
      if (!wanted(a, b)) { leg.rated = false; return; }
      const ways = await terrain(leg.track).catch(() => null);
      if (ways) { leg.ways = ways; done(); }
    });
  }
}

async function terrain(track) {
  const km = cumulativeKm(track), total = km[km.length - 1], via = [track[0]];
  let next = 0.4;
  track.forEach((p, i) => { if (km[i] >= next && total - km[i] > 0.1) { via.push(p); next = km[i] + 0.4; } });
  via.push(track[track.length - 1]);
  const r = await brouterRoute(via, { timeout: 30000 });
  const locate = trackLocator(dense(track), total);
  const off = r.track.filter(([lat, lon]) => locate(lat, lon).offM > 45).length;
  return off < 0.05 * r.track.length && Math.abs(r.distance - total) < 0.08 * total + 0.05 ? r.ways : null;
}
