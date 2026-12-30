// Sancho Rossi — trace parcourue et photos de sortie : base IndexedDB à part, trop lourde pour le
// fichier des sorties. Le coffre et la sauvegarde les prennent un par un (files.js).
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open("sancho-rossi-sorties", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("points", { keyPath: ["oid", "t"] });
      req.result.createObjectStore("photos", { keyPath: ["oid", "id"] });
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

function run(store, mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  }));
}

const ofOuting = (oid) => IDBKeyRange.bound([oid], [oid, []]);

// Une écriture par point : un arrêt brutal ne perd que le dernier.
export const putPoint = (p) => run("points", "readwrite", (s) => s.put(p));
export const putPoints = (list) => run("points", "readwrite", (s) => { for (const p of list) s.put(p); });
export const countPoints = (oid) => run("points", "readonly", (s) => s.count(ofOuting(oid)));
export const delPoints = (oid) => run("points", "readwrite", (s) => s.delete(ofOuting(oid)));
export const loadPoints = (oid) => run("points", "readonly", (s) => s.getAll(ofOuting(oid)));
export const putPhoto = (p) => run("photos", "readwrite", (s) => s.put(p));
export const getPhoto = (oid, id) => run("photos", "readonly", (s) => s.get([oid, id]));
export const photoKeys = () => run("photos", "readonly", (s) => s.getAllKeys());
export const loadPhotos = (oid) => run("photos", "readonly", (s) => s.getAll(ofOuting(oid)));
export const delPhoto = (oid, id) => run("photos", "readwrite", (s) => s.delete([oid, id]));

export const delRecords = (oid) => Promise.all(["points", "photos"].map((n) => run(n, "readwrite", (s) => s.delete(ofOuting(oid)))));
export const clearRecords = () => Promise.all(["points", "photos"].map((n) => run(n, "readwrite", (s) => s.clear())));
