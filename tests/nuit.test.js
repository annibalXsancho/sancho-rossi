import { test, ok, eq } from "./harness.js";
import { nightParts } from "../js/hazards.js";

const start = new Date("2026-06-01T08:00:00");
// 72 h de prévision : orage la nuit seulement (de 22 h à 23 h), 10 °C partout.
const forecast = (temp) => {
  const t0 = new Date("2026-06-01T00:00:00").getTime(), time = [], code = [], t = [];
  for (let k = 0; k < 72; k++) {
    time.push(new Date(t0 + k * 3600000).toISOString());
    code.push(k === 22 || k === 23 ? 95 : 1);
    t.push(temp);
  }
  return { hourly: { time, weather_code: code, temperature_2m: t } };
};
const split = { h: 5, arriveMs: +start + 5 * 3600000, resumeMs: +start + 24 * 3600000 };
const run = (samples, temps, camp, total = 10) => nightParts(samples, temps.map(forecast), start, split, camp, total);

test("nuit : l'orage de la nuit n'est attribué ni au premier jour ni au second", () => {
  const camp = { h: 5, ele: 2000 };
  const [one, night, two] = run([{ h: 2, ele: 1500 }, { h: 8, ele: 1200 }, camp], [15, 18, 5], camp);
  eq([one.stormAt, two.stormAt, new Date(night.stormAt).getHours()], [null, null, 22]);
  eq([one.tMin, one.tMax, night.tMin, two.tMax], [5, 15, 5, 18]);
  ok(one.covered && night.covered && two.covered);
});

test("nuit : prévision enregistrée sans relevé au bivouac, température ramenée à son altitude", () => {
  const [, night] = run([{ h: 4, ele: 1000 }, { h: 9, ele: 900 }], [10, 11], { h: 5, ele: 2000 });
  eq(night.tMin, 3.5);
});

test("nuit : un second jour hors prévision reste inconnu, le premier non", () => {
  const camp = { h: 5, ele: 2000 };
  const [one, , two] = run([{ h: 2, ele: 1500 }, camp], [15, 5], camp, 60);
  eq([one.covered, two.covered], [true, false]);
});
