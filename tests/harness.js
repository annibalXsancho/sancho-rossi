// Les mêmes fichiers de tests tournent sous `node --test` et dans le navigateur
// (tests/index.html) : seule cette couche diffère.
const inNode = typeof process !== "undefined" && !!process.versions?.node;

export const results = [];
const pending = [];
const nodeTest = inNode ? (await import("node:test")).test : null;

export function test(name, fn) {
  if (nodeTest) return nodeTest(name, fn);
  pending.push(
    Promise.resolve().then(fn).then(
      () => results.push({ name, ok: true }),
      (err) => results.push({ name, ok: false, error: err.message })
    )
  );
}
export const done = () => Promise.all(pending);

export function ok(value, msg = "condition fausse") {
  if (!value) throw new Error(msg);
}
export function eq(actual, expected, msg = "") {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg} attendu ${b}, obtenu ${a}`.trim());
}
export function near(actual, expected, tol, msg = "") {
  if (!(Math.abs(actual - expected) <= tol)) throw new Error(`${msg} attendu ${expected} ± ${tol}, obtenu ${actual}`.trim());
}
