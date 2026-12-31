import { test, ok, eq } from "./harness.js";
import { nightWalk } from "../js/astro.js";

const LAT = 46, LON = 8.33;
const walk = (from, hours) => {
  const depart = new Date(from);
  return nightWalk(LAT, LON, depart, new Date(depart.getTime() + hours * 3600000));
};

test("lumière : une marche de nuit ne dépend pas de l'heure de départ exacte", () => {
  // Lever vers 7 h, coucher vers 15 h 45 (UTC) fin décembre dans le Val Grande.
  const before = walk("2026-12-23T23:20:00Z", 4.5), after = walk("2026-12-23T23:31:00Z", 4.5);
  ok(before && after, "reconnue avant comme après minuit solaire");
  eq(before.toISOString().slice(0, 10), "2026-12-24");
  ok(Math.abs(before - after) < 60000, "même lever annoncé");
});

test("lumière : départ avant l'aube ou en journée, la marge de jour s'applique", () => {
  eq(walk("2026-12-24T04:00:00Z", 6), null);
  eq(walk("2026-12-24T08:00:00Z", 4.5), null);
  eq(walk("2026-12-24T13:00:00Z", 6), null);
});
