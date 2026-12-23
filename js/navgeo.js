// Sancho Rossi — géométrie de navigation : fonctions PURES (aucun import, aucun DOM),
// testables isolément. Points au format [lat, lon].

const M_PER_DEG = 111195;       // rayon 6371 km, comme haversineKm
const TIE_M = 20;               // passages à moins de 20 m du meilleur : ambigus, on départage
const KEEP_STATE_M = 100;       // au-delà, on ne fait pas avancer la progression
const MOVE_M = 20;              // déplacement minimal pour connaître le sens de marche
const BACK_WEIGHT = 1.5;        // reculer sur le tracé est moins probable qu'avancer
const OPPOSED_KM = 1;           // pénalité d'un passage parcouru à contre-sens

export const OFF_BASE_M = 40;
export const OFF_REPEAT_M = 100;

function meters(a, b) {
  const kx = Math.cos((a[0] * Math.PI) / 180) * M_PER_DEG;
  return Math.hypot((b[1] - a[1]) * kx, (b[0] - a[0]) * M_PER_DEG);
}

export function bearing(a, b) {
  const kx = Math.cos((a[0] * Math.PI) / 180);
  return (Math.atan2((b[1] - a[1]) * kx, b[0] - a[0]) * 180 / Math.PI + 360) % 360;
}

const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

// Distances cumulées (km) le long d'un tracé.
export function cumulative(line) {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + meters(line[i - 1], line[i]) / 1000);
  return cum;
}

export function pointAt(line, cum, km) {
  let i = 1;
  while (i < line.length - 1 && cum[i] < km) i++;
  const span = cum[i] - cum[i - 1];
  const f = span > 0 ? Math.max(0, Math.min(1, (km - cum[i - 1]) / span)) : 0;
  const a = line[i - 1], b = line[i];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

// Projette une position sur les SEGMENTS du tracé. `prev` (état renvoyé au relevé
// précédent, ou null) départage les passages superposés (boucle, aller-retour) : on garde
// celui qui prolonge la progression, dans le sens de la marche.
export function matchTrack(line, cum, pos, prev = null) {
  const kx = Math.cos((pos[0] * Math.PI) / 180) * M_PER_DEG;
  const segs = [];
  for (let i = 0; i < line.length - 1; i++) {
    const ax = (line[i][1] - pos[1]) * kx, ay = (line[i][0] - pos[0]) * M_PER_DEG;
    const dx = (line[i + 1][1] - line[i][1]) * kx, dy = (line[i + 1][0] - line[i][0]) * M_PER_DEG;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    segs.push({ i, d: Math.hypot(ax + t * dx, ay + t * dy), along: cum[i] + t * (cum[i + 1] - cum[i]) });
  }
  if (!segs.length) return { along: 0, offM: Math.round(meters(pos, line[0])), state: prev };
  const best = Math.min(...segs.map((s) => s.d));

  // Sens de marche : relevé depuis un point d'ancrage distant d'au moins MOVE_M (bruit).
  let anchor = prev?.anchor || pos;
  let course = prev?.course ?? null;
  if (meters(anchor, pos) >= MOVE_M) { course = bearing(anchor, pos); anchor = pos; }

  // Un candidat par passage (minimum local de la distance le long du tracé). À distances
  // égales on garde tout : au demi-tour, l'aller et le retour se touchent sans creux entre eux.
  const passes = segs.filter((s, k) =>
    s.d <= best + TIE_M && s.d <= (segs[k - 1]?.d ?? Infinity) + 0.5 && s.d <= (segs[k + 1]?.d ?? Infinity) + 0.5);
  const cost = (s) => {
    if (!prev) return s.along; // premier relevé : on est au début
    const delta = s.along - prev.along;
    let c = delta >= 0 ? delta : -delta * BACK_WEIGHT;
    if (course != null && angleDiff(course, bearing(line[s.i], line[s.i + 1])) > 120) c += OPPOSED_KM;
    return c;
  };
  const pick = passes.reduce((a, b) => (cost(b) < cost(a) ? b : a));
  const offM = Math.round(pick.d);
  return {
    along: pick.along,
    offM,
    state: offM <= KEEP_STATE_M ? { along: pick.along, anchor, course } : prev,
  };
}

export const offThreshold = (accM) => Math.max(OFF_BASE_M, 1.5 * (accM || 0));

// Détection « hors tracé » : deux relevés consécutifs au-delà du seuil pour l'annoncer ;
// une fois annoncé, seul un retour net sur le tracé (≤ 40 m) l'efface — un relevé imprécis
// ne suffit pas.
export function offStep(prev = { off: false, count: 0 }, offM, accM) {
  if (offM > offThreshold(accM)) {
    const count = prev.count + 1;
    return { off: prev.off || count >= 2, count };
  }
  if (prev.off && offM > OFF_BASE_M) return prev;
  return { off: false, count: 0 };
}
