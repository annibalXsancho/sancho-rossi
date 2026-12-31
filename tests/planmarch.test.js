import { test, ok, eq } from "./harness.js";
import { timeline, planText, age, splitNight, nextTime, halfwayKm } from "../js/planmarch.js";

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
  ok(txt.includes("il y a 12 min à l'envoi") && txt.includes("aucun envoi automatique"));
  ok(!txt.includes("undefined"));
  ok(planText({ trail: { name: "T" }, topic: "x", alertH: 5 }).includes("non disponible"));
  eq(age(3 * 3600000 + 5 * 60000), "3 h 05");
});

// ---------- Une nuit au bivouac ----------
const flat = { departMs: at, totalKm: 30, hours: 10 };

test("nuit : l'horloge repart de l'heure de reprise le lendemain", () => {
  const s = splitNight({ ...flat, night: { km: 15, time: "07:30" } });
  eq([s.h, s.arriveMs], [5, at + 5 * 3600000]);
  eq(new Date(s.resumeMs).toString().slice(0, 21), "Tue Jun 02 2026 07:30");
  eq(s.endMs, s.resumeMs + 5 * 3600000);
  const t = timeline({ ...flat, night: { km: 15, time: "07:30" }, steps: [{ label: "Col", kmEnd: 21 }] });
  eq(t.map((m) => m.label), ["Bivouac", "Reprise", "Col", "Arrivée"]);
  eq([t[2].t, t[3].t], [s.resumeMs + 2 * 3600000, s.endMs]);
});

test("nuit : arrivée après minuit, on repart le matin même ; hors du tracé, pas de nuit", () => {
  eq(new Date(nextTime(Date.parse("2026-06-02T01:00:00"), "08:00")).getDate(), 2);
  eq(splitNight({ ...flat, night: { km: 30, time: "08:00" } }), null);
  eq(splitNight({ ...flat, hours: null, night: { km: 10, time: "08:00" } }), null);
  eq(splitNight({ ...flat, night: null }), null);
});

test("nuit : le lieu proposé partage l'effort, pas la distance", () => {
  eq(halfwayKm(flat), 15);
  ok(halfwayKm({ ...flat, profile: [{ km: 0, ele: 500 }, { km: 10, ele: 2500 }, { km: 30, ele: 2500 }] }) < 12);
});

test("plan de marche : la nuit y figure avec son lieu et le jour de chaque étape", () => {
  const night = { km: 15, time: "08:00" };
  const txt = planText({ trail: { name: "T", distance: 30 }, departMs: at, retourMs: at + 1, steps: timeline({ ...flat, night }), camp: [45.5, 6.5], topic: "x", alertH: 5 });
  ok(txt.includes("nuit en bivouac") && txt.includes("Lieu de la nuit : https://maps.google.com/?q=45.50000,6.50000"));
  ok(txt.includes("lun. 13 h 00 : Bivouac, km 15") && txt.includes("mar. 08 h 00 : Reprise"), txt);
});
