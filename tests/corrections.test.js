import { test, ok, eq, near } from "./harness.js";
import { cumulativeClimb, computeGain, computeLoss, hikeHours } from "../js/metrics.js";
import { hazards } from "../js/hazards.js";
import { betterFix, sosText, smsLink } from "../js/sos.js";
import { gpxLine } from "../js/gpx.js";

test("arrivée : au sommet, la descente restante compte", () => {
  const eles = [1000, 1200, 1202, 1500, 1900, 1400, 1000];
  const { up, down } = cumulativeClimb(eles);
  eq(up.at(-1), computeGain(eles));
  eq(down.at(-1), computeLoss(eles));
  eq(down[4], 0);
  eq(up.at(-1) - up[4], 0);
  // 900 m à redescendre sur 5 km : 2 h 25, et non 1 h 15 de plat.
  near(hikeHours(5, up.at(-1) - up[4], down.at(-1) - down[4]), 2.425, 0.001);
});

// Une réponse Open-Meteo de 48 h ; `set` remplace des valeurs à partir d'une heure.
const DAY = "2026-07-10T";
const forecast = (set = {}) => {
  const time = Array.from({ length: 48 }, (_, i) => `2026-07-${10 + Math.floor(i / 24)}T${String(i % 24).padStart(2, "0")}:00`);
  const base = { temperature_2m: 12, precipitation: 0, precipitation_probability: 5, weather_code: 1,
    wind_speed_10m: 15, wind_gusts_10m: 25, uv_index: 4, cape: 50, snow_depth: 0, freezing_level_height: 3800 };
  const hourly = { time };
  for (const [k, v] of Object.entries(base)) hourly[k] = time.map((_, i) => (set[k] && i >= set[k][0] ? set[k][1] : v));
  return { hourly };
};
const walk = (set, depart = "08:00", hours = 6) => {
  const samples = [{ h: 1, ele: 1500 }, { h: 3, ele: 2400 }, { h: 5, ele: 1800 }];
  return hazards(samples, samples.map(() => forecast(set)), new Date(DAY + depart), hours);
};

test("météo : une journée calme ne signale rien", () => {
  const h = walk({});
  ok(h.covered && !h.stormAt && !h.wet && !h.gusty && !h.snowCm && h.snowGuess == null);
});

test("météo : pluie, rafales et neige au sol sont signalées", () => {
  const h = walk({ precipitation_probability: [10, 90], precipitation: [10, 2], wind_gusts_10m: [11, 85], snow_depth: [0, 0.4] });
  ok(h.wet && h.gusty);
  eq(h.gustMax, 85);
  eq(h.rain, 10); // 10 h à 14 h, heure par heure
  eq([h.snowCm, h.snowFrom].join(), "40,1500");
});

test("météo : l'orage de l'après-midi entre deux relevés n'est pas sauté", () => {
  eq(walk({ weather_code: [14, 95] }).stormAt?.getHours(), 14);
  eq(walk({ cape: [12, 1800] }).stormAt, null, "air instable sans averse : pas d'orage annoncé");
});

test("météo : une marche qui dépasse la prévision n'est jamais « couverte »", () => {
  eq(walk({}, "08:00", 60).covered, false);
});

test("GPS : un point d'antenne ne remplace pas un bon point récent", () => {
  const good = { lat: 45, lon: 6, acc: 10, ts: 0 };
  const cell = (min) => ({ lat: 45.1, lon: 6, acc: 2000, ts: min * 60000 });
  eq(betterFix(good, cell(1)), good);
  eq(betterFix(good, cell(30)).acc, 2000);
  eq(betterFix(good, { ...good, acc: 40, ts: 60000 }).acc, 40);
  eq(betterFix(null, cell(0)).acc, 2000);
});

test("SOS : nom, position lisible à voix haute, rando et kilomètre", () => {
  const t = sosText({ lat: 45.92371, lon: 6.86942, acc: 12, alt: 2010, ts: Date.now() },
    { name: "Ana", route: { name: "Tour du Buet", km: 12.34, total: 28 } });
  for (const part of ["SOS de Ana", "45.92371, 6.86942", "altitude 2010 m", "Tour du Buet, km 12,3 sur 28"]) ok(t.includes(part), part);
  ok(sosText(null).includes("inconnue"));
  ok(!sosText(null, { urgent: false }).includes("SOS"));
});

test("SOS : le lien SMS porte le numéro et la syntaxe du téléphone", () => {
  eq(smsLink("+33 6 12 34 56 78", "a b", "iPhone"), "sms:+33612345678&body=a%20b");
  eq(smsLink("0612", "a", "Android"), "sms:0612?body=a");
  eq(smsLink("0612", "a", "Macintosh", 5), "sms:0612&body=a");
});

test("GPX : points illisibles écartés, tracés sans rapport jamais reliés", () => {
  const pts = (lat0, n) => Array.from({ length: n }, (_, i) => ({ lat: lat0 + i * 0.001, lon: 6, ele: 1000 }));
  const bad = { lat: NaN, lon: 6, ele: 1 };
  let r = gpxLine([[...pts(45, 5), bad, { lat: 999, lon: 6 }, ...pts(45.005, 5)]]);
  eq([r.pts.length, r.left].join(), "10,0");
  r = gpxLine([pts(45, 5), pts(45.005, 5)]); // étapes qui se suivent
  eq([r.pts.length, r.left].join(), "10,0");
  r = gpxLine([pts(45, 5), pts(47, 20)]);
  eq([r.pts.length, r.pts[0].lat, r.left].join(), "20,47,1");
  eq(gpxLine([[bad]]).pts.length, 0);
});
