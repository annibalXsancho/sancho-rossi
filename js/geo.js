// Sancho Rossi — géométrie pure des tracés ([lat, lon]) : aucun accès au DOM ni au
// stockage, donc testable tel quel (tests/).

export function haversineKm([lat1, lon1], [lat2, lon2]) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function trackDistanceKm(track) {
  let d = 0;
  for (let i = 1; i < track.length; i++) d += haversineKm(track[i - 1], track[i]);
  return d;
}

// Longueur d'un tracé en plusieurs chaînes : le saut d'une chaîne à la suivante n'est
// pas un sentier, il ne se compte pas.
export function chainedDistanceKm(chains) {
  return chains.reduce((d, c) => d + trackDistanceKm(c), 0);
}

// Les membres d'une relation OSM arrivent dans un ordre arbitraire :
// on reconstitue le fil du tracé par chaînage des extrémités les plus proches.
export function orderSegments(segments) {
  const near2 = 0.003 ** 2; // ~300 m : tolère les petites coupures du balisage
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
  const segs = segments.filter((s) => s.length > 1).map((s) => s.slice());
  if (!segs.length) return [segments.flat()];
  const chains = [];
  let cur = segs.shift();
  while (segs.length) {
    const end = cur[cur.length - 1];
    let best = -1, bestD = Infinity, rev = false;
    segs.forEach((s, i) => {
      const d0 = d2(end, s[0]);
      const d1 = d2(end, s[s.length - 1]);
      if (d0 < bestD) { bestD = d0; best = i; rev = false; }
      if (d1 < bestD) { bestD = d1; best = i; rev = true; }
    });
    if (bestD < near2) {
      const s = segs.splice(best, 1)[0];
      if (rev) s.reverse();
      cur = cur.concat(s);
    } else {
      chains.push(cur);
      cur = segs.shift();
    }
  }
  chains.push(cur);
  chains.sort((a, b) => b.length - a.length);
  return chains;
}

// n points régulièrement espacés EN DISTANCE le long du tracé (interpolés sur ses
// segments). Prendre un point sur k par indice suivait la densité des sommets : les
// lacets étaient suréchantillonnés, les longues lignes droites sautées. Un tracé de n
// points ou moins est rendu tel quel. Tous ceux qui réalignent des altitudes sur un
// tracé DOIVENT passer par ici.
export function sampleTrack(track, n = 100) {
  if (track.length <= n || n < 2) return track;
  const cum = [0];
  for (let i = 1; i < track.length; i++) cum.push(cum[i - 1] + haversineKm(track[i - 1], track[i]));
  const total = cum[cum.length - 1];
  const out = [track[0]];
  for (let k = 1, i = 1; k < n - 1; k++) {
    const d = (total * k) / (n - 1);
    while (i < track.length - 1 && cum[i] < d) i++;
    const len = cum[i] - cum[i - 1];
    const f = len > 0 ? (d - cum[i - 1]) / len : 0;
    const [a, b] = [track[i - 1], track[i]];
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  out.push(track[track.length - 1]);
  return out;
}
