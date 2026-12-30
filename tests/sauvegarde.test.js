import { test, ok, eq } from "./harness.js";
import { crc32, zip, unzip } from "../js/zip.js";
import { buildRecordedGPX, readRecordedGPX } from "../js/gpx.js";
import { segmentsOf } from "../js/rectrace.js";
import { photoPath, planPath, shotPath, trackPath, parsePath, trackMove, planFiles, restoredPath } from "../js/syncmerge.js";

// ---------- Archive ----------
test("archive : somme de contrôle de référence", () => {
  eq(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("archive : relue à l'identique, noms accentués et fichier vide compris", async () => {
  const bytes = Uint8Array.from({ length: 70000 }, (_, i) => (i * 31) % 256);
  async function* files() {
    yield { name: "données.json", blob: new Blob(['{"a":1}']), date: new Date(2026, 11, 30, 8, 5) };
    yield { name: "photos/été.jpg", blob: new Blob([bytes]) };
    yield { name: "vide", blob: new Blob([]) };
  }
  const back = await unzip(await zip(files()));
  eq(back.map((e) => e.name), ["données.json", "photos/été.jpg", "vide"]);
  eq(await (await back[0].read()).text(), '{"a":1}');
  const again = new Uint8Array(await (await back[1].read()).arrayBuffer());
  ok(again.length === bytes.length && again.every((b, i) => b === bytes[i]));
  eq((await back[2].read()).size, 0);
});

test("archive : recompressée par un ordinateur, dans un dossier", async () => {
  const mac = Uint8Array.from(atob("UEsDBBQAAAAIAABAnl0AAAAAAgAAAAAAAAALAAAAU2F1dmVnYXJkZS8DAFBLAwQUAAAACAAAQJ5dcKMSlSgAAAA7AAAAFwAAAFNhdXZlZ2FyZGUvZG9ubmVlcy5qc29uq1YqSy0qzszPU7Iy0lHKyy9JLVayqlZKVLJSOryy5PBKBRykUm0tAFBLAwQUAAAACAAAQJ5dgxbcjAMAAAABAAAAIgAAAF9fTUFDT1NYL1NhdXZlZ2FyZGUvLl9kb25uZWVzLmpzb26rAABQSwECFAMUAAAACAAAQJ5dAAAAAAIAAAAAAAAACwAAAAAAAAAAAAAAgAEAAAAAU2F1dmVnYXJkZS9QSwECFAMUAAAACAAAQJ5dcKMSlSgAAAA7AAAAFwAAAAAAAAAAAAAAgAErAAAAU2F1dmVnYXJkZS9kb25uZWVzLmpzb25QSwECFAMUAAAACAAAQJ5dgxbcjAMAAAABAAAAIgAAAAAAAAAAAAAAgAGIAAAAX19NQUNPU1gvU2F1dmVnYXJkZS8uX2Rvbm5lZXMuanNvblBLBQYAAAAAAwADAM4AAADLAAAAAAA="), (c) => c.charCodeAt(0));
  const entry = (await unzip(new Blob([mac]))).find((e) => e.name === "Sauvegarde/donnees.json");
  eq(JSON.parse(await (await entry.read()).text()).notes.a, "été été été été été");
});

test("archive : coupée ou étrangère, elle est refusée", async () => {
  const whole = await zip([{ name: "a", blob: new Blob(["texte"]) }]);
  for (const blob of [whole.slice(0, whole.size - 30), new Blob(["bonjour"]), new Blob([])]) {
    let refused = false;
    await unzip(blob).catch(() => { refused = true; });
    ok(refused);
  }
});

// ---------- Trace ----------
const point = (t, lat, lon, ele, g = 0) => ({ t, lat, lon, ele, acc: null, g });

test("trace : le GPX rend les mêmes points et les mêmes tronçons", () => {
  const points = [
    point(1767081600123, 46.00510000000001, 8.33, 1500, 1), point(1767081660000, 46.0053, 8.3301, null),
    point(1767085200000, -46.1, -0.0004, -3, 1), point(1767085260000, -46.1001, -0.0005, 0),
  ];
  eq(readRecordedGPX(buildRecordedGPX("Tour & <détour>", segmentsOf(points))), points);
  eq(readRecordedGPX("<gpx>"), []);
});

// ---------- Chemins ----------
test("chemins : aller et retour, identifiants spéciaux compris", () => {
  eq(parsePath(photoPath("mh3k2abcd")), { kind: "photo", id: "mh3k2abcd" });
  eq(parsePath(planPath("t~conflit-20/é", "mh3k2abcd")), { kind: "plan", trailId: "t~conflit-20/é", id: "mh3k2abcd" });
  eq(parsePath(shotPath("outing-1-ab", "p-mh3k2")), { kind: "shot", oid: "outing-1-ab", id: "p-mh3k2" });
  eq(parsePath(trackPath("outing-1-ab")), { kind: "track", oid: "outing-1-ab" });
});

test("chemins : le reste du coffre est ignoré", () => {
  for (const p of ["README.md", "itineraries/t.json", "photos/Mer 2026.jpg", "photos/a/b.jpg", "plans/x.jpg", "plans/%E0%/a.jpg", "outings/o/notes.gpx"]) eq(parsePath(p), null);
});

// ---------- Échange ----------
const here = (o) => new Map(Object.entries(o));
const there = (o) => new Map(Object.entries(o).map(([p, sha]) => [p, { sha }]));
const P = photoPath("a1"), Q = planPath("t", "b2"), S = shotPath("o", "p-c3"), T = trackPath("o");
const outings = new Set(["o"]);

test("échange : ce qui manque d'un côté y est copié, rien n'est effacé", () => {
  const plan = planFiles(here({ [P]: 1, [S]: 1 }), there({ [S]: "x", [Q]: "y" }), { outings });
  eq(plan, { send: [P], receive: [Q], dropHere: [], dropThere: [] });
});

test("échange : coffre neuf ou téléphone neuf, tout est copié et rien n'est effacé", () => {
  const all = { [P]: 1, [Q]: 1, [S]: 1, [T]: 200 };
  const first = planFiles(here(all), there({}), { outings });
  eq([first.send[0], first.send.length, first.dropHere.length], [T, 4, 0]);
  const fresh = planFiles(here({}), there(all), { outings });
  eq([fresh.receive[0], fresh.receive.length, fresh.dropThere.length], [T, 4, 0]);
});

test("échange : une image supprimée l'est des deux côtés", () => {
  const plan = planFiles(here({ [P]: 1 }), there({ [P]: "x", [Q]: "y" }), { deleted: { [P]: 5, [Q]: 5 } });
  eq(plan, { send: [], receive: [], dropHere: [P], dropThere: [P, Q] });
});

test("échange : une sortie supprimée emporte sa trace et ses photos, une sortie inconnue ne bouge pas", () => {
  const files = [here({ [S]: 1, [T]: 9 }), there({ [S]: "x", [T]: "y" })];
  const gone = planFiles(...files, { gone: { o: 5 } });
  eq([gone.dropHere.length, gone.dropThere.length], [2, 2]);
  eq(planFiles(...files, {}), { send: [], receive: [], dropHere: [], dropThere: [] });
  // Modifiée après sa suppression, elle est revenue : ses fichiers aussi.
  eq(planFiles(files[0], there({}), { outings, gone: { o: 5 } }).send, [T, S]);
});

test("échange : la sortie en cours d'enregistrement attend", () => {
  eq(planFiles(here({ [S]: 1, [T]: 9, [P]: 1 }), there({}), { outings, skip: "o" }).send, [P]);
});

test("trace : envoyée une fois, renvoyée si elle s'allonge, fusionnée si l'autre a changé", () => {
  eq(trackMove(9, undefined, undefined), "send");
  eq(trackMove(0, undefined, undefined), null);
  eq(trackMove(9, "x", { n: 9, sha: "x" }), null);
  eq(trackMove(12, "x", { n: 9, sha: "x" }), "send");
  eq(trackMove(9, "y", { n: 9, sha: "x" }), "receive");
  eq(trackMove(0, "x", { n: 9, sha: "x" }), "receive"); // stockage vidé par le téléphone
});

test("restauration : une image supprimée revient sous un autre nom, toujours le même", () => {
  for (const p of [photoPath("mh3k2abcd1234"), planPath("t", "mh3k2abcd1234"), shotPath("o", "p-mh3k2abcd")]) {
    eq(restoredPath(p, {}), p);
    const deleted = { [p]: 1767081600123 };
    const back = restoredPath(p, deleted);
    ok(back !== p && parsePath(back).kind === parsePath(p).kind);
    eq(restoredPath(p, deleted), back);
    // Supprimée une seconde fois, au même instant près d'un tour complet de la marque.
    deleted[back] = deleted[p] + 36 ** 4;
    const again = restoredPath(p, deleted);
    ok(!(again in deleted) && parsePath(again).kind === parsePath(p).kind);
  }
  eq(restoredPath(trackPath("o"), { [trackPath("o")]: 1 }), trackPath("o"));
});
