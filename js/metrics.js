// Sancho Rossi — métriques d'itinéraire (dénivelés, durée, cotation SAC)
// Rassemble ce qui était dupliqué (computeGain existait dans loops.js et, inline,
// dans api.js) et ajoute ce qui manquait : le D− et la cotation de difficulté.
import { haversineKm } from "./geo.js";

// Dénivelé cumulé avec hystérésis de 4 m : sans ce seuil, le bruit d'altitude de
// chaque point s'additionne et triple le D+ sur un tracé plat.
const HYST_M = 4;

export function computeGain(eles) {
  let gain = 0, ref = eles[0];
  for (const e of eles) {
    if (e - ref > HYST_M) { gain += e - ref; ref = e; }
    else if (ref - e > HYST_M) ref = e;
  }
  return Math.round(gain);
}

export function computeLoss(eles) {
  let loss = 0, ref = eles[0];
  for (const e of eles) {
    if (ref - e > HYST_M) { loss += ref - e; ref = e; }
    else if (e - ref > HYST_M) ref = e;
  }
  return Math.round(loss);
}

// ---------- Durée de marche : norme DIN 33466 (source unique) ----------
// 4 km/h à plat, 300 m/h en montée, 500 m/h en descente ; on prend le plus grand des
// temps horizontal et vertical, plus la moitié du plus petit. Pauses non comprises.
const FLAT_KMH = 4, UP_MH = 300, DOWN_MH = 500;
const din = (horiz, vert) => Math.max(horiz, vert) + Math.min(horiz, vert) / 2;

// D− inconnu : on le suppose égal au D+ (boucle ou aller-retour), jamais nul.
export function hikeHours(distKm, gainM, lossM) {
  const gain = gainM ?? 0;
  return din(distKm / FLAT_KMH, gain / UP_MH + (lossM ?? gain) / DOWN_MH);
}
// Ancien nom, encore importé par nav.js.
export const naismithHours = hikeHours;

// Heures cumulées à chaque point (kms = distances cumulées) : même règle appliquée aux
// cumuls, donc le dernier terme égale la durée totale affichée.
export function cumulativeHours(kms, eles = null) {
  const hours = [0];
  let ref = eles ? eles[0] : 0, up = 0, down = 0;
  for (let i = 1; i < kms.length; i++) {
    if (eles) {
      const d = eles[i] - ref;
      if (d > HYST_M) { up += d; ref = eles[i]; }
      else if (d < -HYST_M) { down -= d; ref = eles[i]; }
    }
    hours.push(din((kms[i] - kms[0]) / FLAT_KMH, up / UP_MH + down / DOWN_MH));
  }
  return hours;
}

// Les durées enregistrées avec l'ancienne formule (optimiste) sont recalculées au
// chargement. `eles` : altitudes du tracé si on en a, pour mesurer le D− manquant.
export function refreshDuration(t, eles = t.eles) {
  const known = t.duration && t.duration !== "—";
  if (!(t.distance > 0) || (t.elevationGain == null && !known)) return;
  const usable = eles?.length > 1 ? eles : null;
  const gain = t.elevationGain ?? (usable ? computeGain(usable) : 0);
  const loss = t.elevationLoss ?? (usable ? computeLoss(usable) : null);
  t.duration = fmtDuration(hikeHours(t.distance, gain, loss));
}

/** Kilomètres : « 12,4 ». Toujours un nombre en sortie, donc sans risque dans du HTML. */
export const fmtKm = (v) =>
  v != null && Number.isFinite(+v) ? (+v).toLocaleString("fr-FR", { maximumFractionDigits: 1 }) : "—";

/** Altitudes et dénivelés : « 1 240 m ». */
export const fmtM = (v) => `${Math.round(v).toLocaleString("fr-FR")} m`;

/** Une case de `.stats` : le chiffre, son unité en petit, son libellé. Un tiret : on ne sait pas. */
export const figure = (v, unit) => (v == null || v === "—" ? "—" : `${typeof v === "number" ? v.toLocaleString("fr-FR") : v}<small> ${unit}</small>`);
export const stat = (value, label, id = "") => `<div><span${id ? ` id="${id}"` : ""}>${value}</span><label>${label}</label></div>`;

// Toujours en heures de marche, même au-delà d'une journée : le découpage en jours
// dépend du marcheur, pas d'une division. L'arrondi porte sur les minutes totales
// (jamais « 3 h 60 »).
export function fmtDuration(h) {
  const min = Math.round(h * 60);
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
}

// Distances cumulées le long du tracé, en km. Indispensable dès qu'on raisonne « par
// kilomètre » : les points BRouter ne sont PAS équidistants, un axe par index ment.
export function cumulativeKm(track) {
  const cum = [0];
  for (let i = 1; i < track.length; i++) cum.push(cum[i - 1] + haversineKm(track[i - 1], track[i]));
  return cum;
}

// ---------- Cotation SAC (échelle du Club Alpin Suisse, T1 → T6) ----------
const SAC_ORDER = ["T1", "T2", "T3", "T4", "T5", "T6"];
const SAC_FROM_OSM = {
  hiking: "T1",
  mountain_hiking: "T2",
  demanding_mountain_hiking: "T3",
  alpine_hiking: "T4",
  demanding_alpine_hiking: "T5",
  difficult_alpine_hiking: "T6",
};

// Un tronçon coté doit peser au moins 100 m pour compter : en dessous, c'est plus
// probablement un tag isolé erroné qu'un vrai passage.
const CRUX_MIN_M = 100;
// En deçà de cette part du parcours cotée, la cote est annoncée « estimée ».
const TRUST_COVERAGE = 0.5;

export const SAC_LABEL = {
  T1: "Randonnée",
  T2: "Randonnée en montagne",
  T3: "Randonnée en montagne exigeante",
  T4: "Randonnée alpine",
  T5: "Randonnée alpine exigeante",
  T6: "Randonnée alpine difficile",
};

// Cote d'un itinéraire → { level, coverage, estimated, source, cruxM }.
//
// Deux partis pris, tous deux orientés sécurité :
//  1. LE PASSAGE CLÉ DÉFINIT LA COTE, pas la moyenne. 200 m de T4 sur 20 km de T1
//     font une course T4 : c'est le passage dur qui décide si on y va. On retient
//     donc le niveau le PLUS HAUT couvrant au moins CRUX_MIN_M.
//  2. UNE COTE N'EST JAMAIS MUETTE sur sa provenance. `sac_scale` est très inégal
//     dans OSM (0 % de couverture sur certaines vallées) → au lieu d'inventer, on
//     replie sur la pente et on marque `estimated`, à charge pour l'UI de le dire.
export function sacRating({ ways = [], eles = null, track = null } = {}) {
  const byLevel = new Map();
  let tagged = 0, total = 0;
  for (const w of ways) {
    total += w.distM;
    const lvl = SAC_FROM_OSM[w.tags?.sac_scale];
    if (!lvl) continue;
    tagged += w.distM;
    byLevel.set(lvl, (byLevel.get(lvl) || 0) + w.distM);
  }
  const coverage = total > 0 ? tagged / total : 0;

  if (byLevel.size) {
    let level = null;
    for (let i = SAC_ORDER.length - 1; i >= 0 && !level; i--) {
      if ((byLevel.get(SAC_ORDER[i]) || 0) >= CRUX_MIN_M) level = SAC_ORDER[i];
    }
    // Aucun niveau ne passe le seuil : on garde le plus haut présent, sans le faire
    // disparaître (un T4 de 60 m reste une information qu'on doit au marcheur).
    for (let i = SAC_ORDER.length - 1; i >= 0 && !level; i--) {
      if (byLevel.has(SAC_ORDER[i])) level = SAC_ORDER[i];
    }
    return {
      level,
      coverage,
      estimated: coverage < TRUST_COVERAGE,
      source: "osm",
      cruxM: Math.round(byLevel.get(level) || 0),
    };
  }

  return { level: sacFromSlope(eles, track), coverage: 0, estimated: true, source: "pente", cruxM: 0 };
}

// Cotes « par la pente » déjà enregistrées : elles ont pu être posées à T1 faute de
// mesure. On les recalcule au chargement.
export function refreshSlopeSac(trail) {
  if (trail.sac?.source !== "pente" || !trail.track) return;
  if (trail.eles?.length === trail.track.length) trail.sac.level = sacFromSlope(trail.eles, trail.track);
  else if (trail.sac.level === "T1") trail.sac.level = null;
}

// Repli quand aucun tronçon n'est coté : la pente max soutenue sur ~100 m. Plafonné
// à T4 — au-delà, la cote dépend de l'exposition et de l'usage des mains, que la
// pente seule ne peut pas révéler. Mieux vaut sous-coter et le dire que bluffer.
const SLOPE_WINDOW_KM = 0.1;
// Au-delà de cette longueur, la pente moyenne d'un tronçon peut cacher un raidillon.
const SLOPE_MAX_RUN_KM = 0.2;
// Part du parcours qui doit être mesurée finement pour oser conclure « T1 ».
const SLOPE_MIN_RESOLVED = 0.8;

function sacFromSlope(eles, track) {
  if (!eles || !track || eles.length !== track.length || eles.length < 2) return null;
  const cum = cumulativeKm(track);
  let maxSlope = 0, resolvedKm = 0, j = 0;
  for (let i = 1; i < eles.length; i++) {
    // Fenêtre la plus courte d'au moins ~100 m finissant en i. Des points espacés
    // donnent une fenêtre plus longue (jamais nulle) : la pente mesurée est un minorant.
    while (j + 1 < i && cum[i] - cum[j + 1] >= SLOPE_WINDOW_KM) j++;
    const runKm = cum[i] - cum[j];
    if (runKm < 0.06) continue; // trop court pour être une pente « soutenue »
    maxSlope = Math.max(maxSlope, Math.abs(eles[i] - eles[j]) / (runKm * 1000));
    if (cum[i] - cum[i - 1] <= SLOPE_MAX_RUN_KM) resolvedKm += cum[i] - cum[i - 1];
  }
  if (maxSlope >= 0.4) return "T4";
  if (maxSlope >= 0.25) return "T3";
  if (maxSlope >= 0.15) return "T2";
  // « Facile » ne se déduit jamais d'une absence de mesure : sans résolution suffisante
  // (ou sur un tracé plus court que la fenêtre), la cote est inconnue.
  const total = cum[cum.length - 1];
  return total >= 0.06 && resolvedKm / total >= SLOPE_MIN_RESOLVED ? "T1" : null;
}
