import { test, eq } from "./harness.js";
import { legIndex } from "../js/annotations.js";

const line = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const at = ([lat, lon]) => ({ lat, lon });

test("tronçon : points de passage inégalement espacés", () => {
  const track = line(101, (i) => [45 + i * 1e-3, 6]);
  const pts = [track[0], track[90], track[100]].map(at);
  eq([10, 50, 89, 95].map((i) => legIndex(track, pts, ...track[i])), [1, 1, 1, 2]);
});

test("tronçon : une boucle finit au point de départ, pas sur lui", () => {
  const track = line(101, (i) => [45 + Math.sin((i / 50) * Math.PI) * 0.01, 6 - Math.cos((i / 50) * Math.PI) * 0.01]);
  const pts = [track[0], track[20], track[60], track[100]].map(at);
  eq([5, 40, 80].map((i) => legIndex(track, pts, ...track[i])), [1, 2, 3]);
});

test("tronçon : aller-retour, chaque point reste dans l'ordre de parcours", () => {
  const out = line(51, (i) => [45 + i * 1e-3, 6]);
  const track = [...out, ...out.slice(0, -1).reverse()];
  eq(legIndex(track, [out[0], out[50], out[0]].map(at), ...out[25]), 1);
  eq(legIndex(track, [out[0], out[25], out[50], out[25], out[0]].map(at), ...out[40]), 2);
});

test("tronçon : toucher un bout du tracé insère encore entre deux points", () => {
  const track = line(11, (i) => [45, 6 + i * 1e-3]);
  const pts = [track[0], track[10]].map(at);
  eq([legIndex(track, pts, 45, 5.99), legIndex(track, pts, 45, 6.02)], [1, 1]);
});
