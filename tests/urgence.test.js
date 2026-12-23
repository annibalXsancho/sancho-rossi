import { test, eq, ok } from "./harness.js";
import { countryAt, countriesFor, emergencyHtml } from "../js/emergency.js";

const PLACES = [
  ["Chamonix", 45.9237, 6.8694, "FR"], ["Vallorcine", 46.031, 6.933, "FR"], ["Annecy", 45.899, 6.129, "FR"],
  ["Ajaccio", 41.92, 8.74, "FR"], ["Gavarnie", 42.73, -0.01, "FR"], ["Genève", 46.204, 6.143, "CH"],
  ["Zermatt", 46.02, 7.749, "CH"], ["Bellinzona", 46.195, 9.023, "CH"], ["Grindelwald", 46.624, 8.041, "CH"],
  ["Courmayeur", 45.797, 6.969, "IT"], ["Cervinia", 45.934, 7.631, "IT"], ["Cortina", 46.537, 12.136, "IT"],
  ["Domodossola", 46.115, 8.292, "IT"], ["Branzi", 46.0, 9.76, "IT"], ["Innsbruck", 47.269, 11.404, "AT"],
  ["Zell am See", 47.323, 12.797, "AT"], ["Zakopane", 49.299, 19.949, "PL"], ["Štrbské Pleso", 49.12, 20.06, "SK"],
  ["Špindlerův Mlýn", 50.726, 15.609, "CZ"], ["Fort William", 56.82, -5.105, "GB"], ["Lom", 61.84, 8.57, "NO"],
  ["Berlin", 52.52, 13.405, null], ["Madrid", 40.42, -3.7, null], ["Ljubljana", 46.05, 14.5, null],
  ["Garmisch", 47.49, 11.096, null], ["Stockholm", 59.33, 18.07, null],
];

test("urgence : le pays est reconnu hors-ligne", () => {
  for (const [name, lat, lon, code] of PLACES) eq(countryAt(lat, lon), code, name);
});

test("urgence : 112 toujours, numéros nationaux seulement si le pays est connu", () => {
  eq(emergencyHtml([[52.52, 13.405]]).match(/tel:/g).length, 1);
  ok(emergencyHtml([]).includes("tel:112"));
  const ch = emergencyHtml([[46.02, 7.749]]);
  ok(ch.includes("tel:1414") && ch.includes("Suisse") && !ch.includes("tel:118"));
  ok(!emergencyHtml([[46.02, 7.749]], { without112: true }).includes("tel:112"));
});

test("urgence : un tracé transfrontalier liste chaque pays", () => {
  eq(countriesFor([[45.92, 6.87], [45.8, 6.97], [45.98, 7.07]]).sort(), ["CH", "FR", "IT"]);
});
