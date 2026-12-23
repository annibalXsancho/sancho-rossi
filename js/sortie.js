// Sancho Rossi — cycle de vie d'une sortie (prête → en cours → terminée). Fonctions PURES.
// Une sortie est un enregistrement du magasin `outings`, donc synchronisé : on n'y met que le
// tracé PRÉVU et le résumé chiffré, jamais la trace réellement parcourue (recstore.js).
import { sampleTrack } from "./geo.js";

export const stateOf = (o) => o?.state || "prete"; // les réservations d'avant n'ont pas d'état
export const isDone = (o) => stateOf(o) === "terminee";

export function localDay(ms = Date.now()) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const localTime = (ms) => new Date(ms).toTimeString().slice(0, 5);

// La sortie que « Démarrer » reprend : celle en cours sur ce tracé, sinon une réservation du
// jour ou sans date. Une réservation d'un autre jour reste intacte.
export function pickOuting(outings, trailId, today) {
  const mine = outings.filter((o) => o.trailId === trailId && !isDone(o));
  return mine.find((o) => stateOf(o) === "en-cours")
    || mine.find((o) => o.date === today)
    || mine.find((o) => !o.date)
    || null;
}

// Copie du tracé prévu : elle reste lisible si le tracé est modifié ou supprimé ensuite.
// Allégée (synchro) sans jamais relier deux tronçons disjoints.
export function plannedCopy(trail, maxPoints = 1200) {
  const segs = (trail.segments || [trail.track]).filter((s) => s?.length);
  const total = segs.reduce((n, s) => n + s.length, 0) || 1;
  return segs.map((s) =>
    sampleTrack(s, Math.max(2, Math.round((maxPoints * s.length) / total)))
      .map(([lat, lon]) => [+lat.toFixed(5), +lon.toFixed(5)]));
}

// `plan` : { name, distance, gain, hours } du tracé au moment du départ.
export function startedOuting(outing, trail, plan, { now = Date.now(), retour = null } = {}) {
  return {
    ...outing,
    trailId: trail.id,
    date: outing?.date || localDay(now),
    time: outing?.time || localTime(now),
    state: "en-cours",
    track: outing?.track || plannedCopy(trail),
    plan: outing?.plan || plan,
    depart: outing?.depart || now,
    retour: null,
    retourPrevu: retour || outing?.retourPrevu || null,
  };
}

export const finishedOuting = (outing, { now = Date.now(), stats = null } = {}) =>
  ({ ...outing, state: "terminee", retour: outing.retour || now, stats: stats || outing.stats || null });

// Chiffres du bilan qui ne viennent pas du GPS. L'écart compare la durée TOTALE (pauses
// comprises) à la durée de marche estimée.
export function durations(o) {
  const totalMs = o.depart && o.retour ? Math.max(0, o.retour - o.depart) : null;
  const plannedMs = o.plan?.hours ? Math.round(o.plan.hours * 3600000) : null;
  return { totalMs, plannedMs, deltaMs: totalMs != null && plannedMs != null ? totalMs - plannedMs : null };
}

// Dimensions d'une photo ramenée à `max` pixels sur son grand côté, jamais agrandie.
export function fitSize(w, h, max) {
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.round(w * k), Math.round(h * k)];
}
