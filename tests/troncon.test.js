import { test, eq } from "./harness.js";
import { pointIndexes } from "../js/annotations.js";

const line = (n, f) => Array.from({ length: n }, (_, i) => f(i));

test("points de passage : inégalement espacés", () => {
  const track = line(101, (i) => [45 + i * 1e-3, 6]);
  eq(pointIndexes(track, [track[0], track[90], track[100]]), [0, 90, 100]);
});

test("points de passage : une boucle finit au point de départ, pas sur lui", () => {
  const track = line(101, (i) => [45 + Math.sin((i / 50) * Math.PI) * 0.01, 6 - Math.cos((i / 50) * Math.PI) * 0.01]);
  eq(pointIndexes(track, [track[0], track[20], track[60], track[100]]), [0, 20, 60, 100]);
});

test("points de passage : aller-retour, chacun reste dans l'ordre de parcours", () => {
  const out = line(51, (i) => [45 + i * 1e-3, 6]);
  const track = [...out, ...out.slice(0, -1).reverse()];
  eq(pointIndexes(track, [out[0], out[25], out[50], out[25], out[0]]), [0, 25, 50, 75, 100]);
});
