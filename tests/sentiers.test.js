// Calcul d'itinéraire sur l'appareil : de fausses tuiles, dessinées ici, à la place du réseau.
import { test, eq, ok } from "./harness.js";
import { createNet, toRoute } from "../js/trailnet.js";
import { trailRoute, legsAlong, seedLegs } from "../js/routing.js";

// ---------- Une tuile vectorielle, juste ce qu'il faut ----------
const varint = (n) => { const out = []; do { out.push((n % 128) + (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return out; };
const field = (id, type, body) => [...varint(id * 8 + type), ...(type === 2 ? varint(body.length) : []), ...body];
const text = (s) => [...new TextEncoder().encode(s)];
const index = (list, v) => (list.includes(v) ? list.indexOf(v) : list.push(v) - 1);

function tile(ways) {
  const keys = [], values = [];
  const features = ways.map(({ line, ...props }) => {
    const tags = Object.entries(props).flatMap(([k, v]) => [...varint(index(keys, k)), ...varint(index(values, v))]);
    let x = 0, y = 0;
    const geometry = line.flatMap(([px, py], i) => {
      const out = i === 0 ? varint(9) : i === 1 ? varint((line.length - 1) * 8 + 2) : [];
      for (const d of [px - x, py - y]) out.push(...varint(d < 0 ? -2 * d - 1 : 2 * d));
      [x, y] = [px, py];
      return out;
    });
    return field(2, 2, [...field(2, 2, tags), ...field(3, 0, [2]), ...field(4, 2, geometry)]);
  });
  return new Uint8Array(field(3, 2, [
    ...field(1, 2, text("transportation")), ...features.flat(),
    ...keys.flatMap((k) => field(3, 2, text(k))), ...values.flatMap((v) => field(4, 2, field(1, 2, text(v)))),
    ...field(5, 0, varint(4096)),
  ]));
}

// ---------- Un coin de montagne ----------
const TX = 8570, TY = 5820, WORLD = 2 ** 26;
/** Unités de la tuile (4096 = 1,7 km) → [lat, lon]. */
const at = (x, y) => [
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * (TY * 4096 + y)) / WORLD))) * 180) / Math.PI,
  ((TX * 4096 + x) / WORLD) * 360 - 180,
];
const path = (...line) => ({ class: "path", line });
const netOf = (tiles) => createNet(async (x, y) => {
  const t = tiles[`${x - TX},${y - TY}`];
  if (t === "coupure") throw new Error("réseau");
  return tile(t || []);
});
const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 2e-5;
const passes = (found, x, y) => toRoute(found).track.some((p) => near(p, at(x, y)));

test("sentiers : un détour par le sentier plutôt que la nationale", async () => {
  const net = netOf({ "0,0": [
    { class: "primary", line: [[500, 1000], [2500, 1000]] },
    path([500, 1000], [1500, 1600], [2500, 1000]),
  ] });
  ok(passes(await net.leg(at(500, 1000), at(2500, 1000)), 1500, 1600));
});

test("sentiers : deux chemins qui se croisent se rejoignent, sauf par un pont", async () => {
  const cross = (extra) => netOf({ "0,0": [path([1000, 500], [1000, 2500]), { ...path([500, 1500], [2500, 1500]), ...extra }] });
  ok(passes(await cross({}).leg(at(1000, 600), at(2400, 1500)), 1000, 1500));
  eq(await cross({ brunnel: "bridge" }).leg(at(1000, 600), at(2400, 1500)), null);
});

test("sentiers : une voie privée ne sert pas", async () => {
  const net = netOf({ "0,0": [{ class: "service", access: "no", line: [[500, 1000], [2500, 1000]] }] });
  eq(await net.leg(at(500, 1000), at(2500, 1000)), null);
});

test("sentiers : un chemin continue d'une tuile à l'autre", async () => {
  // Chaque tuile dessine un peu au-delà de son bord, et arrondit de son côté.
  const net = netOf({ "0,0": [path([3000, 2000], [4160, 2010])], "1,0": [path([-64, 2008], [1000, 2000])] });
  const { track } = toRoute(await net.leg(at(3000, 2000), at(5000, 2000)));
  ok(near(track[0], at(3000, 2000)) && near(track[track.length - 1], at(5000, 2000)));
});

test("sentiers : tuile injoignable, rien d'inventé, mais ce qui est sûr reste utilisable", async () => {
  const net = netOf({ "0,0": [path([500, 2000], [4000, 2000])], "1,0": "coupure" });
  const fails = (to) => net.leg(at(600, 2000), to).then(() => false, () => true);
  ok(await fails(at(6000, 2000)), "arrivée dans la tuile qui manque");
  ok(await fails(at(9000, 2000)), "arrivée derrière elle");
  ok(await net.leg(at(600, 2000), at(2500, 2000)), "tracé loin d'elle");
});

// ---------- L'itinéraire entier ----------
/** Remplace le réseau le temps d'un essai ; le serveur de calcul, lui, ne répond pas. */
async function withTiles(tiles, run) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const at = /(\d+)\/(\d+)\.pbf$/.exec(url);
    if (at) return new Response(tile(tiles[`${at[1] - TX},${at[2] - TY}`] || []));
    if (/openfreemap/.test(url)) return new Response('{"tiles":["https://t/{z}/{x}/{y}.pbf"]}');
    throw new TypeError("réseau");
  };
  try { await run(); } finally { globalThis.fetch = real; }
}

test("itinéraire : les tronçons se suivent, le hors sentier relie les bouts de sentier", () =>
  withTiles({ "0,0": [path([200, 200], [200, 3000]), path([3900, 200], [3900, 3000])] }, async () => {
    const points = [at(230, 300), at(230, 2900), at(3870, 2900), at(3870, 300)];
    const route = await trailRoute(points);
    eq(legsAlong(points).map((l) => l.straight), [false, true, false]);
    ok(near(route.track[0], at(200, 300)) && near(route.track[route.track.length - 1], at(3900, 300)));
    ok(route.track.some((p) => near(p, at(200, 2900))) && route.track.some((p) => near(p, at(3900, 2900))));
    ok(Math.abs(route.offKm - 1.536) < 0.02, `hors sentier ${route.offKm}`);
    ok(route.own);
  }));

test("itinéraire : modifier un tracé enregistré ne change que les tronçons touchés", () =>
  withTiles({}, async () => {
    const points = [at(100, 100), at(600, 700), at(1200, 100)];
    const track = [at(100, 100), at(300, 650), at(600, 700), at(900, 500), at(1200, 100)].map((p) => p.map((v) => +v.toFixed(6)));
    seedLegs(points, track, [{ distM: 5000, tags: { highway: "path", sac_scale: "hiking" } }]);
    const kept = await trailRoute(points);
    ok(track.every((p) => kept.track.some((q) => near(p, q))));
    eq(kept.ways.map((w) => w.tags.sac_scale), ["hiking", "hiking"]);
    ok(!kept.own); // tracé venu d'ailleurs : un lien de partage doit le savoir
  }));
