import { test, ok, eq, near } from "./harness.js";
import { chainedDistanceKm, orderSegments, sampleTrack, trackDistanceKm, haversineKm } from "../js/geo.js";
import {
  computeGain, computeLoss, hikeHours, cumulativeHours, fmtDuration, sacRating,
  refreshDuration, refreshSlopeSac,
} from "../js/metrics.js";

// Ligne plein nord : 0,001° de latitude ≈ 111 m.
const line = (n, step = 0.001, lat0 = 46) => Array.from({ length: n }, (_, i) => [lat0 + i * step, 7]);

test("distance : les sauts entre chaînes ne comptent pas", () => {
  const chains = orderSegments([line(11, 0.001, 46.5), line(11, 0.001, 46)]);
  eq(chains.length, 2);
  near(chainedDistanceKm(chains), 2.224, 0.01);
  ok(trackDistanceKm(chains.flat()) > 50, "le tracé à plat, lui, compte le saut");
});

test("distance : des segments désordonnés et retournés sont rechaînés", () => {
  const all = line(31);
  const chains = orderSegments([all.slice(0, 11), all.slice(20).reverse(), all.slice(10, 21)]);
  eq(chains.length, 1);
  near(chainedDistanceKm(chains), trackDistanceKm(all), 0.001);
});

test("échantillonnage régulier en distance", () => {
  // Sommets très denses puis une longue ligne droite.
  const track = [...line(200, 0.00001), [46.1, 7]];
  const s = sampleTrack(track, 101);
  eq(s.length, 101);
  eq(s[0], track[0]);
  eq(s[100], track[track.length - 1]);
  const step = trackDistanceKm(track) / 100;
  for (let i = 1; i < s.length; i++) near(haversineKm(s[i - 1], s[i]), step, step * 0.01);
  eq(sampleTrack(line(5), 100), line(5));
});

test("dénivelés avec hystérésis", () => {
  eq(computeGain([100, 102, 99, 101, 100]), 0);
  eq(computeGain([100, 200, 150, 250]), 200);
  eq(computeLoss([100, 200, 150, 250]), 50);
});

test("durée DIN 33466", () => {
  near(hikeHours(12, 0, 0), 3, 1e-9);
  // horizontal 2 h, vertical 2 h + 1 h = 3 h → 3 + 1
  near(hikeHours(8, 600, 500), 4, 1e-9);
  // D− inconnu : supposé égal au D+
  near(hikeHours(8, 600), hikeHours(8, 600, 600), 1e-9);
  const h = cumulativeHours([0, 4, 8], [1000, 1600, 1100]);
  near(h[2], hikeHours(8, 600, 500), 1e-9);
  ok(h[0] === 0 && h[1] < h[2]);
});

test("affichage des durées", () => {
  eq(fmtDuration(0.75), "0 h 45");
  eq(fmtDuration(3.9999), "4 h 00");
  eq(fmtDuration(14.5), "14 h 30");
  eq(fmtDuration(31), "31 h 00");
});

test("durée enregistrée recalculée", () => {
  const t = { distance: 8, elevationGain: 600, elevationLoss: 500, duration: "2 j (est.)" };
  refreshDuration(t);
  eq(t.duration, "4 h 00");
  const unknown = { distance: 8, elevationGain: null, duration: "—" };
  refreshDuration(unknown);
  eq(unknown.duration, "—");
});

test("cotation : jamais T1 par défaut sur des points espacés", () => {
  const track = line(6, 0.005); // un point tous les 555 m
  eq(sacRating({ track, eles: [1000, 1010, 1000, 1010, 1000, 1010] }).level, null);
  // La pente mesurée reste un minorant exploitable.
  eq(sacRating({ track, eles: [1000, 1300, 1600, 1900, 2200, 2500] }).level, "T4");
});

test("cotation : mesure fine", () => {
  const track = line(30, 0.001); // ~111 m
  eq(sacRating({ track, eles: track.map((_, i) => 1000 + i * 5) }).level, "T1");
  eq(sacRating({ track, eles: track.map((_, i) => 1000 + i * 33) }).level, "T3");
  eq(sacRating({ track: line(2, 0.0001), eles: [1000, 1001] }).level, null);
});

test("cotation OSM : le passage clé décide", () => {
  const r = sacRating({ ways: [
    { distM: 5000, tags: { sac_scale: "hiking" } },
    { distM: 200, tags: { sac_scale: "alpine_hiking" } },
  ] });
  eq([r.level, r.source, r.estimated], ["T4", "osm", false]);
});

test("ancienne cote T1 par la pente retirée faute de mesure", () => {
  const t = { track: line(6, 0.005), sac: { source: "pente", level: "T1" } };
  refreshSlopeSac(t);
  eq(t.sac.level, null);
});
