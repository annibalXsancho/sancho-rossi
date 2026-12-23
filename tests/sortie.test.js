import { test, ok, eq } from "./harness.js";
import { pickOuting, startedOuting, finishedOuting, plannedCopy, stateOf, durations, fitSize } from "../js/sortie.js";
import { buildRecordedGPX } from "../js/gpx.js";
import { mergeRows } from "../js/syncmerge.js";

const trail = { id: "t", track: [[45, 6], [45.01, 6.01]] };

test("sortie : une ancienne réservation est « prête » et garde ses champs au démarrage", () => {
  const old = { id: "o", trailId: "t", date: "2026-05-02", note: "covoiturage", updatedAt: 1 };
  eq(stateOf(old), "prete");
  const o = startedOuting(old, trail, {}, { now: Date.parse("2026-05-02T08:00:00"), retour: 5 });
  eq([o.state, o.note, o.date, o.retourPrevu, o.track.length], ["en-cours", "covoiturage", "2026-05-02", 5, 1]);
});

test("sortie : Démarrer reprend celle en cours ou du jour, jamais une réservation d'un autre jour", () => {
  const list = [{ id: "a", trailId: "t", date: "2027-01-01" }, { id: "b", trailId: "t", date: "2026-05-02", state: "terminee" }];
  eq(pickOuting(list, "t", "2026-05-02"), null);
  eq(pickOuting([...list, { id: "c", trailId: "t", date: "2026-05-02" }], "t", "2026-05-02").id, "c");
  eq(pickOuting([...list, { id: "d", trailId: "t", date: "2026-05-01", state: "en-cours" }], "t", "2026-05-02").id, "d");
});

test("sortie : terminée, la synchro garde la version la plus récente sans rien perdre", () => {
  const o = finishedOuting({ id: "o", state: "en-cours", note: "n" }, { now: 9 });
  const { rows } = mergeRows([{ ...o, updatedAt: 9 }], [{ id: "o", note: "n", updatedAt: 1 }]);
  eq([rows[0].state, rows[0].retour, rows[0].note], ["terminee", 9, "n"]);
});

test("sortie : la copie allégée du tracé garde les tronçons disjoints", () => {
  const seg = Array.from({ length: 3000 }, (_, i) => [45 + i * 1e-5, 6]);
  const c = plannedCopy({ segments: [seg, seg] }, 1000);
  eq(c.length, 2);
  ok(c[0].length <= 500);
});

test("bilan : durée, écart à la prévision et taille des photos", () => {
  eq(durations({ depart: 1000, retour: 7201000, plan: { hours: 1.5 } }), { totalMs: 7200000, plannedMs: 5400000, deltaMs: 1800000 });
  eq(durations({ depart: null }).deltaMs, null);
  eq(fitSize(4000, 3000, 1600), [1600, 1200]);
  eq(fitSize(800, 600, 1600), [800, 600]);
});

test("GPX de la trace : un tronçon par trou, horodaté, nom échappé", () => {
  const p = { t: 0, lat: 45, lon: 6, ele: 1000 };
  const x = buildRecordedGPX("A<b>", [[p], [{ ...p, ele: null }]]);
  eq(x.match(/<trkseg>/g).length, 2);
  ok(x.includes("<time>1970-01-01T00:00:00.000Z</time>") && x.includes("A&lt;b&gt;") && !x.includes("<ele>null"));
});
