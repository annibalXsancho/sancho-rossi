import { test, ok, eq } from "./harness.js";
import { mergeRows, mergeDeleted, mergePrefs, reconcileTrail, isDeleted } from "../js/syncmerge.js";

const ids = (rows) => rows.map((r) => r.id).sort();

test("lieux : deux appareils, rien n'est perdu", () => {
  const { rows } = mergeRows([{ id: "A", ts: 1 }], [{ id: "B", ts: 2 }]);
  eq(ids(rows), ["A", "B"]);
});

test("lieux : suppression explicite propagée, modification postérieure conservée", () => {
  eq(ids(mergeRows([{ id: "A", ts: 1 }], [], { A: 5 }).rows), []);
  eq(ids(mergeRows([{ id: "A", ts: 1, updatedAt: 9 }], [], { A: 5 }).rows), ["A"]);
  eq(mergeDeleted({ A: 1, B: 4 }, { A: 3 }), { A: 3, B: 4 });
});

test("lieux : la modification la plus récente gagne, l'égalité suit preferRemote", () => {
  const l = [{ id: "A", n: "local", updatedAt: 2 }], r = [{ id: "A", n: "distant", updatedAt: 3 }];
  eq(mergeRows(l, r).rows[0].n, "distant");
  eq(mergeRows(r, l).rows[0].n, "distant");
  const tie = [{ id: "A", n: "distant", updatedAt: 2 }];
  eq(mergeRows(l, tie).rows[0].n, "local");
  eq(mergeRows(l, tie, {}, true).rows[0].n, "distant");
});

const prefs = (o) => ({ favorites: [], notes: {}, contacts: [], meta: {}, deleted: {}, ...o });

test("préférences : union des favoris et contacts des deux appareils", () => {
  const m = mergePrefs(prefs({ favorites: ["a"], contacts: [{ id: "1" }] }), { favorites: ["b"], contacts: [{ id: "2" }] });
  eq(m.favorites.sort(), ["a", "b"]);
  eq(ids(m.contacts), ["1", "2"]);
});

test("préférences : contact supprimé non ressuscité", () => {
  const m = mergePrefs(prefs({ deleted: { "c:1": 10 } }), prefs({ contacts: [{ id: "1" }], meta: { "c:1": 5 } }));
  eq(m.contacts, []);
  eq(m.deleted["c:1"], 10);
});

test("notes : conflit = les deux textes, et pas de doublon à la synchro suivante", () => {
  const a = prefs({ notes: { x: "eau au col" }, meta: { "n:x": 20 } });
  const b = prefs({ notes: { x: "refuge fermé" }, meta: { "n:x": 30 } });
  const m = mergePrefs(a, b, { base: 10, now: 40 });
  ok(m.notes.x.includes("eau au col") && m.notes.x.includes("refuge fermé"));
  eq(mergePrefs(b, m, { base: 10, now: 50 }).notes.x, m.notes.x);
});

test("notes : une seule version modifiée remplace l'ancienne sans conflit", () => {
  const a = prefs({ notes: { x: "vieux" }, meta: { "n:x": 5 } });
  const b = prefs({ notes: { x: "neuf" }, meta: { "n:x": 30 } });
  eq(mergePrefs(a, b, { base: 10 }).notes.x, "neuf");
});

const trail = (updatedAt, name) => ({ id: "t", name, updatedAt, track: [[1, 2]] });

test("itinéraire : modifié des deux côtés = copie de conflit", () => {
  const r = reconcileTrail(trail(20, "ici"), trail(30, "là"), 10);
  eq(r.keep.name, "là");
  eq(r.copy.id, "t~conflit-20");
  ok(r.copy.name.startsWith("ici"));
});

test("itinéraire : local non modifié depuis l'envoi = simple mise à jour", () => {
  const r = reconcileTrail(trail(10, "ici"), trail(30, "là"), 10);
  eq([r.keep.name, r.copy], ["là", null]);
});

test("itinéraire : suppression contre modification", () => {
  ok(isDeleted(trail(5, "a"), { t: 6 }));
  ok(!isDeleted(trail(7, "a"), { t: 6 }));
});
