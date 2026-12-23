import { test, ok, eq, near } from "./harness.js";
import { createFilter, traceStats, segmentsOf } from "../js/rectrace.js";

// ~11,1 m par pas de 0,0001° de latitude.
const fix = (i, t, extra = {}) => ({ t, lat: 45 + i * 0.0001, lon: 6, acc: 8, ...extra });
const run = (list, f = createFilter()) => list.map((x) => f.push(x)).filter(Boolean);

test("trace : bruit à l'arrêt, point vague et saut impossible écartés", () => {
  const pts = run([fix(0, 0), fix(0.3, 2000), fix(1, 4000, { acc: 120 }), fix(50, 6000), fix(1, 10000)]);
  eq(pts.map((p) => p.t), [0, 10000]);
});

test("trace : écran éteint puis repris plus loin = un trou, ni relié ni compté", () => {
  const pts = run([fix(0, 0), fix(1, 10000), fix(30, 400000), fix(31, 410000)]);
  eq(segmentsOf(pts).length, 2);
  const s = traceStats(pts);
  near(s.km, 0.02, 0.005);
  eq([s.gaps, s.movingMs], [1, 20000]);
});

test("trace : long arrêt sans bouger ne coupe pas la trace", () => {
  const pts = run([fix(0, 0), fix(0.2, 50000), fix(0.1, 100000), fix(1, 110000)]);
  eq(segmentsOf(pts).length, 1);
});

test("trace : pause et reprise après rechargement ouvrent un tronçon sans doublon", () => {
  const f = createFilter(fix(0, 1000));
  eq(f.push(fix(1, 900)), null); // relevé antérieur au dernier point enregistré
  f.cut();
  eq(f.push(fix(1, 5000)).g, 1);
});

test("trace : un premier point faux ne bloque pas la suite", () => {
  const pts = run([fix(0, 0), fix(100, 2000), fix(100, 4000), fix(100, 6000), fix(101, 16000)]);
  eq(pts.map((p) => p.t), [0, 6000, 16000]);
});

test("trace : le bruit d'altitude n'invente pas de dénivelé", () => {
  const flat = Array.from({ length: 60 }, (_, i) => ({ ...fix(i, i * 10000), ele: 1000 + (i % 2 ? 6 : -6), g: 0 }));
  eq(traceStats(flat).gain, 0);
  const up = flat.map((p, i) => ({ ...p, ele: 1000 + i * 5 }));
  ok(traceStats(up).gain > 250);
  eq(traceStats([{ ...fix(0, 0), ele: null }, { ...fix(1, 9000), ele: null }]).gain, null);
});
