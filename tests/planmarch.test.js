import { test, ok, eq } from "./harness.js";
import { timeline, planText, age } from "../js/planmarch.js";

const at = Date.parse("2026-06-01T08:00:00");

test("plan de marche : la montée prend plus de temps que la descente", () => {
  const profile = [{ km: 0, ele: 1000 }, { km: 2, ele: 1600 }, { km: 4, ele: 1600 }, { km: 8, ele: 1000 }];
  const t = timeline({ departMs: at, totalKm: 8, hours: 4, profile, steps: [{ label: "Col", kmEnd: 2 }] });
  eq(t.map((s) => s.label), ["Col", "Arrivée"]);
  ok(t[0].t - at > 3600000, "le quart de la distance, en montée, dépasse le quart du temps");
  eq(t[1].t, at + 4 * 3600000);
});

test("plan de marche : étapes automatiques, et rien sans durée", () => {
  eq(timeline({ departMs: at, totalKm: 10, hours: 5 }).map((s) => s.km), [5, 10]);
  eq(timeline({ departMs: at, totalKm: 10, hours: 0 }), []);
});

test("plan de marche : position datée avec son âge, aucune promesse d'envoi automatique", () => {
  const txt = planText({ trail: { name: "Tour", distance: 8 }, departMs: at, retourMs: at + 3600000,
    lastPos: { lat: 45, lon: 6, acc: 10, ts: at }, now: at + 12 * 60000, topic: "x", alertH: 5 });
  ok(txt.includes("il y a 12 min à l'envoi") && txt.includes("aucune position ne part automatiquement"));
  ok(!txt.includes("undefined"));
  ok(planText({ trail: { name: "T" }, topic: "x", alertH: 5 }).includes("non disponible"));
  eq(age(3 * 3600000 + 5 * 60000), "3 h 05");
});
