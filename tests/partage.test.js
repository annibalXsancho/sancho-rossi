import { test, ok, eq, near } from "./harness.js";
import { esc } from "../js/escape.js";
import { encodePolyline, decodePolyline, encodeShare, parseShareHash } from "../js/sharecodec.js";
import { buildGPX } from "../js/gpx.js";

test("échappement HTML", () => {
  eq(esc(`<img src=x onerror="a('b')">&`), "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
  eq(esc(null), "");
  eq(esc(0), "0");
});

test("polyline : exemple de référence Google et aller-retour", () => {
  const pts = [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]];
  eq(encodePolyline(pts), "_p~iF~ps|U_ulLnnqC_mqNvxq`@");
  eq(decodePolyline(encodePolyline(pts)), pts);
});

test("lien de partage : points de passage et repères, accents compris", () => {
  const trail = { name: "Été à l'Aiguille 🏔", waypoints: [{ lat: 45.9, lon: 6.8, name: "Départ" }, { lat: 46, lon: 6.9 }] };
  const { encoded, approx } = encodeShare(trail, [{ kind: "water", lat: 45.95, lon: 6.85, note: "source" }]);
  const p = parseShareHash("#s=" + encoded);
  eq([p.mo, p.n, approx], ["w", trail.name, false]);
  eq(p.w, [[45.9, 6.8, "Départ"], [46, 6.9, ""]]);
  eq(p.pois, [["water", 45.95, 6.85, "source"]]);
});

test("lien de partage : un long tracé bruité tient dans le budget", () => {
  const track = Array.from({ length: 5000 }, (_, i) => [45 + i * 0.0001, 6 + (i % 2) * 0.001]);
  const { encoded, approx } = encodeShare({ name: "Long", track });
  ok(encoded.length <= 1800, `longueur ${encoded.length}`);
  ok(approx);
  const pts = decodePolyline(parseShareHash("#s=" + encoded).p);
  near(pts[0][0], 45, 1e-5);
  near(pts[pts.length - 1][0], track[4999][0], 1e-5);
});

test("lien de partage : fragments étrangers ou corrompus", () => {
  eq(parseShareHash("#carte"), null);
  for (const bad of ["#s=%%%", "#s=" + btoa('{"v":2}')]) {
    let threw = false;
    try { parseShareHash(bad); } catch { threw = true; }
    ok(threw, bad);
  }
});

test("export GPX : un trkseg par tronçon, altitudes alignées, texte échappé", () => {
  const segments = [[[45, 6], [45.001, 6]], [[46, 7], [46.001, 7]]];
  const gpx = buildGPX(
    { name: "A & <B>", segments, track: segments.flat(), eles: [1, 2, 3, 4] },
    [{ kind: "water", lat: 45, lon: 6, note: '"fraîche"' }]
  );
  eq(gpx.match(/<trkseg>/g).length, 2);
  eq(gpx.match(/<ele>\d<\/ele>/g), ["<ele>1</ele>", "<ele>2</ele>", "<ele>3</ele>", "<ele>4</ele>"]);
  ok(gpx.includes("<name>A &amp; &lt;B&gt;</name>"));
  ok(gpx.includes("<desc>&quot;fraîche&quot;</desc>"));
  ok(gpx.includes("<sym>water</sym>"));
  // Altitudes désalignées : omises plutôt que fausses.
  ok(!buildGPX({ name: "x", track: segments.flat(), eles: [1] }).includes("<ele>"));
});
