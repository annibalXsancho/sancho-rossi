// Sancho Rossi — packs offline « pour le terrain » (S5)
// Télécharge, autour d'une rando enregistrée, un corridor de tuiles carto (z12–15,
// tous calques utiles), les POI eau/refuges/secours et un snapshot météo, pour une
// navigation pleinement hors-ligne (mode avion). Depuis S-V2-CARTE-C les tuiles sont
// téléchargées en mode `cors` (les 7 calques embarqués répondent tous `*`) : lisibles par
// le script ET décodables comme TEXTURES WebGL hors-ligne — ce que MapLibre exige et que
// les réponses opaques de l'ère Leaflet interdisaient. Elles restent dans le Cache Storage
// (bucket "sr-pack-<id>", servi par sw.js à l'URL) ; seules les métadonnées vont en IndexedDB.
import { icon } from "./icons.js";
import { trackOf, getTrail } from "./state.js";
import { fetchRetry } from "./net.js";
import { ensureElevation, overpassFetch } from "./api.js";
import { RANDO_TILEJSON, RANDO_DEM } from "./basemap.js";
import { TILE_TEMPLATES, POI_DEFS, poiPopupHTML, domMarker, makeIcon, markerGroup } from "./map.js";
import { ensureSavedCopy } from "./trails.js";
import { saveWeatherSnapshot } from "./weather.js";
import { saveHikeWeatherSnapshot } from "./hikeweather.js";
import { putPackMeta, getPackMeta, delPackMeta } from "./storage.js";

// Calques embarqués (choix utilisateur : priorité terrain, hors mtb/ski/rain).
// « vecteur » et « relief » portent le fond Rando (données OpenFreeMap + tuiles Terrarium).
export const PACK_LAYERS = ["vecteur", "relief", "plan", "topo", "satellite"];
const RANDO_PACK = { vecteur: { maxZoom: 14 }, relief: { maxZoom: 13, url: RANDO_DEM } };
const packDef = (layer) => RANDO_PACK[layer] || TILE_TEMPLATES[layer];
const ZMIN = 12, ZMAX = 15;

// Profondeur (S-V2-ZOOM). Les 7 calques restent embarqués jusqu'à z15 ; au-delà, le poids
// explose (chaque niveau double le corridor) — c'est le NOMBRE DE CALQUES qui contient le
// poids, pas le zoom. On approfondit donc 1 à 2 calques choisis jusqu'à z16 ou z17.
export const DEEP_MAX_LAYERS = 2;
export const DEEP_ZOOMS = [16, 17];
// Calques éligibles à la profondeur : ceux dont le zoom natif atteint z16 (terrainhd
// s'arrête à 13, hillshade à 16 mais n'est qu'un ombrage — sans micro-détail utile).
export const DEEP_LAYERS = ["plan", "topo", "satellite"];

const TILE_CAP = 24000;         // garde-fou corridor : au-delà, tracé trop long pour un pack unique
// Cap des packs de ZONE (S-V2-PACKS-ZONE). Une surface légitime (« toute la vallée ») dépasse
// vite le cap corridor ; on le relève, le vrai filet restant l'estimation honnête affichée +
// assertRoomFor + le QuotaExceededError intercepté à l'écriture.
const ZONE_TILE_CAP = 60000;
const CONCURRENCY = 4; // au plus ce que demande OpenFreeMap

// Poids moyen d'une tuile, pour l'estimation affichée AVANT téléchargement. Depuis le
// passage en mode `cors` (S-V2-CARTE-C) les réponses sont lisibles : on calibre sur la
// somme EXACTE des Content-Length du dernier pack (mesure directe), avec repli sur le
// delta de `navigator.storage.estimate()` si l'échantillon manque.
// 18 ko : moyenne mesurée (curl, 35 tuiles, z12–17, topo + satellite + plan) le
// 19/07/2026. L'ancienne constante de 25 ko surestimait d'environ 45 %.
const AVG_TILE_KB_DEFAULT = 18;
const CALIB_KEY = "sr-tile-kb";
const avgTileKb = () => {
  const v = parseFloat(localStorage.getItem(CALIB_KEY) || "");
  return Number.isFinite(v) ? v : AVG_TILE_KB_DEFAULT;
};
function calibrateTileKb(deltaBytes, tiles) {
  if (!(deltaBytes > 0) || tiles < 200) return;           // échantillon trop maigre
  const kb = deltaBytes / 1024 / tiles;
  if (kb < 4 || kb > 150) return;                         // mesure aberrante (autre écriture concurrente)
  // Lissage : une mesure ne balaie pas l'historique, la valeur converge sur quelques packs.
  localStorage.setItem(CALIB_KEY, (avgTileKb() * 0.4 + kb * 0.6).toFixed(2));
}

const packCacheName = (id) => `sr-pack-${id}`;

// Clé de cache normalisée — DOIT rester identique à celle de sw.js : MapLibre demande les
// tuiles via les sous-domaines a/b/c énumérés dans `tiles`, tous doivent taper l'unique
// entrée téléchargée sous le préfixe retiré. La date de version des tuiles OpenFreeMap est
// retirée aussi : leur adresse change chaque semaine, le pack doit continuer de répondre.
const DATED = /^\/planet\/\d{8}_\d+[^/]*\//;
function normTileKey(u) {
  const x = new URL(u);
  x.hostname = x.hostname.replace(/^[a-d]\./, "");
  return `${x.protocol}//${x.hostname}${x.pathname.replace(DATED, "/planet/")}`;
}

// ---------- Maths de tuiles (slippy map) ----------
function lonLatToTile(lat, lon, z) {
  const n = 2 ** z;
  const latRad = (lat * Math.PI) / 180;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  const clamp = (v) => Math.max(0, Math.min(n - 1, v));
  return { x: clamp(x), y: clamp(y) };
}

// L'adresse des tuiles vectorielles est versionnée : elle se lit dans le TileJSON, embarqué
// avec le pack (comme les glyphes des noms) pour que le fond se monte hors réseau.
let vectorUrl = "";
const GLYPHS = ["Regular", "Bold", "Italic"].flatMap((f) =>
  ["0-255", "256-511"].map((r) => `https://tiles.openfreemap.org/fonts/Noto%20Sans%20${f}/${r}.pbf`));

async function packRandoStyle(cache) {
  const res = await fetchRetry(RANDO_TILEJSON, { mode: "cors", retries: 2, timeout: 20000 });
  if (!res.ok) throw new Error("fond de carte indisponible.");
  vectorUrl = (await res.clone().json()).tiles[0];
  await cache.put(normTileKey(RANDO_TILEJSON), res);
  await Promise.all(GLYPHS.map(async (url) => {
    const glyph = await fetchRetry(url, { mode: "cors", retries: 1, timeout: 20000 }).catch(() => null);
    if (glyph?.ok) await cache.put(normTileKey(url), glyph);
  }));
}

function buildTileUrl(layer, z, x, y) {
  return (layer === "vecteur" ? vectorUrl : packDef(layer).url)
    .replace("{s}", "a")
    .replace("{z}", z)
    .replace("{x}", x)
    .replace("{y}", y);
}

// Options de profondeur normalisées : au plus DEEP_MAX_LAYERS calques éligibles, zoom
// cible dans DEEP_ZOOMS. `deepMax: 0` (ou aucun calque) = pack standard z12–15.
export function normalizeDepth(opts = {}) {
  const layers = (opts.deepLayers || []).filter((l) => DEEP_LAYERS.includes(l)).slice(0, DEEP_MAX_LAYERS);
  // Un zoom hors liste est ramené dans la plage plutôt que de dégrader silencieusement
  // le pack en standard : demander « plus fin que 17 » veut dire 17, pas 15.
  const asked = Number(opts.deepMax) || 0;
  const deepMax = asked <= 0 ? 0 : Math.min(Math.max(asked, DEEP_ZOOMS[0]), DEEP_ZOOMS.at(-1));
  return layers.length && deepMax ? { deepLayers: layers, deepMax } : { deepLayers: [], deepMax: 0 };
}

// Corridor : toutes les tuiles (calque × zoom) traversées par le tracé, + 1 tuile de
// marge en x et y (largeur du couloir). Dédupliqué. Les points OSM (~15 m) garantissent
// l'absence de trou le long de la ligne.
function computeTiles(track, depth = {}) {
  const { deepLayers, deepMax } = normalizeDepth(depth);
  const seen = new Set();
  const tiles = [];
  for (const layer of PACK_LAYERS) {
    // Plafond du calque : z15 partout, poussé à z16/z17 pour les calques approfondis.
    const target = deepLayers.includes(layer) ? deepMax : ZMAX;
    const maxZ = Math.min(target, packDef(layer).maxZoom);
    for (let z = ZMIN; z <= maxZ; z++) {
      const n = 2 ** z;
      for (const [lat, lon] of track) {
        const { x, y } = lonLatToTile(lat, lon, z);
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++) {
            const tx = x + dx, ty = y + dy;
            if (tx < 0 || ty < 0 || tx >= n || ty >= n) continue;
            const key = `${layer}|${z}|${tx}|${ty}`;
            if (seen.has(key)) continue;
            seen.add(key);
            tiles.push({ layer, z, x: tx, y: ty });
          }
      }
    }
  }
  return tiles;
}

// Estimation avant confirmation (sans rien enregistrer). `mb` est décimal : à 30 Mo près,
// arrondir à l'entier suffit, mais un petit pack ne doit pas s'annoncer « 0 Mo ».
export function estimatePack(trail, depth = {}) {
  const tiles = computeTiles(trackOf(trail), depth).length;
  const mb = (tiles * avgTileKb()) / 1024;
  return { tiles, mb, mbLabel: mb < 10 ? mb.toFixed(1) : String(Math.round(mb)), overCap: tiles > TILE_CAP };
}

// ---------- Tuiles d'une ZONE (rectangle bbox, S-V2-PACKS-ZONE) ----------
// Même modèle de profondeur que le corridor : les 7 calques jusqu'à z15, 1–2 calques
// « détaillés » jusqu'à z16/z17. La différence est la surface : on balaie TOUTES les tuiles
// (x,y) entre les coins NO (n,w) et SE (s,e) au lieu de suivre un tracé. Dédup par Set.
function computeZoneTiles(bbox, depth = {}) {
  const { deepLayers, deepMax } = normalizeDepth(depth);
  const { s, w, n, e } = bbox;
  const seen = new Set();
  const tiles = [];
  for (const layer of PACK_LAYERS) {
    const target = deepLayers.includes(layer) ? deepMax : ZMAX;
    const maxZ = Math.min(target, packDef(layer).maxZoom);
    for (let z = ZMIN; z <= maxZ; z++) {
      const nT = 2 ** z;
      const tl = lonLatToTile(n, w, z);   // coin nord-ouest
      const br = lonLatToTile(s, e, z);   // coin sud-est
      const x0 = Math.min(tl.x, br.x), x1 = Math.max(tl.x, br.x);
      const y0 = Math.min(tl.y, br.y), y1 = Math.max(tl.y, br.y);
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) {
          if (x < 0 || y < 0 || x >= nT || y >= nT) continue;
          const key = `${layer}|${z}|${x}|${y}`;
          if (seen.has(key)) continue;
          seen.add(key);
          tiles.push({ layer, z, x, y });
        }
    }
  }
  return tiles;
}

export function estimateZonePack(bbox, depth = {}) {
  const tiles = computeZoneTiles(bbox, depth).length;
  const mb = (tiles * avgTileKb()) / 1024;
  return { tiles, mb, mbLabel: mb < 10 ? mb.toFixed(1) : String(Math.round(mb)), overCap: tiles > ZONE_TILE_CAP };
}

// ---------- Manifeste (cache mémoire + persistance légère) ----------
let manifest = {};
// Téléchargements de zone interrompus, reprenables (S-V2-PACKS-ZONE). Map id→record,
// persistée sous une seule clé (comme le manifeste). Un pack terminé n'y figure plus.
let pending = {};

export async function initOffline() {
  manifest = (await getPackMeta("manifest").catch(() => null)) || {};
  pending = (await getPackMeta("pending").catch(() => null)) || {};
  if (globalThis.caches) undatePacks().catch((err) => console.warn("Packs à renommer :", err));
}

// Packs d'avant : leurs tuiles portent encore la date dans leur clé, le fond Rando disparaissait
// hors réseau à la version suivante. Renommées sur place, une fois, sans rien retélécharger.
async function undatePacks() {
  if (localStorage.getItem("sr-packs-undated")) return;
  for (const name of (await caches.keys()).filter((n) => n.startsWith(packCacheName("")))) {
    const cache = await caches.open(name);
    for (const req of await cache.keys()) {
      const key = normTileKey(req.url);
      if (key === req.url) continue;
      const res = await cache.match(req);
      if (res && !(await cache.match(key))) await cache.put(key, res);
      await cache.delete(req);
    }
  }
  localStorage.setItem("sr-packs-undated", "1");
}

export const hasPack = (id) => !!manifest[id];
export const packInfo = (id) => manifest[id] || null;

// Message d'un pack à trous, ou null s'il est complet.
export function packWarning(p) {
  if (!p?.incomplete) return null;
  const miss = [];
  if (p.failedTiles) miss.push(`${p.failedTiles.toLocaleString("fr-FR")} tuile${p.failedTiles > 1 ? "s" : ""} de carte`);
  if (p.poiFailed) miss.push("les points d'intérêt");
  return `Pack incomplet : il manque ${miss.join(" et ")}.`;
}

// Stockage persistant : sans lui, le navigateur peut vider les packs s'il manque de place.
function requestPersist() {
  navigator.storage?.persist?.().catch(() => {});
}
export const listPacks = () => Object.values(manifest).sort((a, b) => b.createdAt - a.createdAt);
export const listPending = () => Object.values(pending).sort((a, b) => b.createdAt - a.createdAt);

async function putPending(rec) { pending[rec.id] = rec; await putPackMeta("pending", pending); }
async function clearPendingRecord(id) { delete pending[id]; await putPackMeta("pending", pending); }
// Abandon d'un téléchargement en attente : on retire le record ET le corridor partiel.
export async function delPending(id) {
  await clearPendingRecord(id);
  await caches.delete(packCacheName(id)).catch(() => {});
  await delPackMeta(`poi:${id}`).catch(() => {});
}

// ---------- POI du corridor ----------
function classifyPoi(tags) {
  if (tags.amenity === "drinking_water" || tags.natural === "spring") return "water";
  if (tags.tourism === "alpine_hut" || tags.tourism === "wilderness_hut" || tags.amenity === "shelter") return "huts";
  if (tags.emergency === "mountain_rescue" || tags.emergency === "phone") return "rescue";
  if (tags.railway === "station" || tags.railway === "halt") return "train";
  if (tags.highway === "bus_stop" || tags.amenity === "bus_station") return "bus";
  if (tags.tourism === "viewpoint") return "view";
  if (tags.natural === "peak" || tags.natural === "saddle" || tags.mountain_pass === "yes") return "peak";
  return null;
}

function bboxOfTrack(track) {
  let s = 90, w = 180, nn = -90, e = -180;
  for (const [lat, lon] of track) {
    if (lat < s) s = lat; if (lat > nn) nn = lat;
    if (lon < w) w = lon; if (lon > e) e = lon;
  }
  return { s, w, n: nn, e };
}

const fetchCorridorPoi = (track) => fetchBboxPoi(bboxOfTrack(track));

async function fetchBboxPoi({ s, w, n, e }) {
  // Marge d'environ 500 m : la gare ou l'arrêt du départ est souvent juste hors du tracé.
  const bbox = `${s - 0.005},${w - 0.007},${n + 0.005},${e + 0.007}`;
  // Une limite par famille : les arrêts d'une vallée ne doivent pas évincer l'eau et les refuges.
  const group = (kinds, max) => `(${kinds.map((k) => POI_DEFS[k].query(bbox)).join("")});out center ${max};`;
  const query = `[out:json][timeout:25];` +
    group(["water", "huts", "rescue"], 400) + group(["train", "bus"], 250) + group(["view", "peak"], 250);
  const data = await overpassFetch(query);
  // Overpass répond 200 avec une liste tronquée quand la requête expire côté serveur.
  if (/error/i.test(data.remark || "")) throw new Error(data.remark);
  const elements = data.elements || [];
  const poi = [];
  for (const el of elements) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (lat == null) continue;
    const tags = el.tags || {};
    const kind = classifyPoi(tags);
    if (!kind) continue;
    poi.push({ kind, lat, lon, name: POI_DEFS[kind].label(tags) });
  }
  return poi;
}

/** POI enregistrés avec le pack d'un tracé ([] sans pack). */
export const packPois = (id) => getPackMeta(`poi:${id}`).then((p) => p || []).catch(() => []);

// Groupe de marqueurs des POI d'un pack, affiché hors-ligne pendant la navigation
// (nav.js le pose sur la carte principale).
export async function packPoiLayer(id) {
  const poi = await getPackMeta(`poi:${id}`).catch(() => null);
  if (!poi?.length) return null;
  const group = markerGroup();
  for (const p of poi) {
    const pic = icon(POI_DEFS[p.kind].icon);
    group.add(
      domMarker(p.lat, p.lon, { element: makeIcon("poi-marker", pic, 22) })
        .setPopup(new maplibregl.Popup({ className: "map-popup", offset: 14 })
          .setHTML(poiPopupHTML(p.kind, p.name, p.lat, p.lon)))
    );
  }
  return group;
}

// ---------- Construction / suppression ----------
// `resume` : saute les tuiles déjà en cache (re-run idempotent et bon marché d'un pack de
// zone interrompu). `shouldStop()` : arrêt coopératif propre (bouton Annuler) — le partiel
// reste en place, reprenable ; on ne jette rien.
async function downloadTiles(id, tiles, onProgress, { resume = false, shouldStop = null } = {}) {
  const cache = await caches.open(packCacheName(id));
  await packRandoStyle(cache);
  const total = tiles.length;
  let done = 0, i = 0, quotaHit = false, stopped = false, bytes = 0, measured = 0, failed = 0;
  async function worker() {
    while (i < tiles.length && !quotaHit && !stopped) {
      if (shouldStop?.()) { stopped = true; break; }
      const t = tiles[i++];
      const url = buildTileUrl(t.layer, t.z, t.x, t.y);
      const key = normTileKey(url);
      try {
        // Reprise : une tuile déjà téléchargée (persistée en Cache Storage) n'est pas
        // refetchée — c'est ce qui rend « Reprendre » économe après une interruption.
        if (resume && (await cache.match(key))) {
          /* déjà en cache */
        } else {
          // Mode `cors` (et non plus `no-cors`) : sous MapLibre chaque tuile devient une
          // texture WebGL, qui refuse une réponse opaque. Les 7 calques embarqués répondent
          // tous `Access-Control-Allow-Origin: *` → réponse lisible, décodable hors-ligne.
          const res = await fetchRetry(url, { mode: "cors", retries: 1, timeout: 20000 });
          if (res.ok) {
            // Content-Length est un en-tête de réponse sûr (toujours lisible, même cross-
            // origin) : on somme le poids réel plutôt que de le deviner (calibration exacte).
            const len = Number(res.headers.get("content-length"));
            if (Number.isFinite(len) && len > 0) { bytes += len; measured++; }
            await cache.put(key, res);
          } else if (res.status !== 404) {
            failed++; // 404 = tuile qui n'existe pas : la redemander ne servirait à rien
          }
        }
      } catch (err) {
        // Quota dépassé : inutile de marteler, tout le reste échouera aussi. On arrête net
        // et on remonte une erreur lisible (le pack partiel est supprimé par l'appelant).
        if (err?.name === "QuotaExceededError") { quotaHit = true; break; }
        failed++; // trou dans la carte : compté, le pack sera marqué incomplet
      }
      done++;
      if (done % 12 === 0 || done === total) onProgress?.(done, total);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (quotaHit) throw new Error("stockage plein : supprimer un pack.");
  return { bytes, measured, stopped, failed };
}

// Place restante, en Mo — ou null si le navigateur ne donne pas de lecture exploitable.
// Certains navigateurs plafonnent `usage` à `quota` (on lit alors 0 octet libre alors que
// le disque est vide) : sur une lecture dégénérée on ne prétend rien, plutôt que de
// bloquer à tort tous les téléchargements. Le garde-fou réel reste le QuotaExceededError
// intercepté pendant l'écriture.
export async function freeSpaceMB() {
  const est = await storageEstimate();
  if (!est?.quotaMB) return null;
  const free = est.quotaMB - est.usedMB;
  return free > 0 ? free : null;
}

// Vérifie qu'il reste la place annoncée. Refus propre (message clair) plutôt que
// remplissage jusqu'au QuotaExceededError au milieu du téléchargement.
async function assertRoomFor(tiles) {
  const freeMB = await freeSpaceMB();
  if (freeMB == null) return;                          // lecture inexploitable : on n'invente pas de refus
  const needMB = (tiles * avgTileKb()) / 1024;
  if (needMB > freeMB * 0.9) {
    throw new Error(
      `il faut ~${Math.round(needMB)} Mo et il ne reste que ~${Math.round(freeMB)} Mo. ` +
      `Supprimer un pack.`
    );
  }
}

// Télécharge un pack complet. `depth` = { deepLayers, deepMax } (voir normalizeDepth).
// onProgress reçoit ({phase} | {phase:"tiles",done,total}). Les tuiles déjà en cache ne sont
// jamais redemandées : relancer un pack incomplet ne télécharge que les trous.
// Renvoie l'entrée manifeste, ou null si `shouldStop()` a interrompu.
export async function buildPack(trail, depth = {}, onProgress, { shouldStop = null } = {}) {
  const { deepLayers, deepMax } = normalizeDepth(depth);
  requestPersist();
  onProgress?.({ phase: "prepare" });
  const local = await ensureSavedCopy(trail);   // copie locale complète (auto-save si OSM)
  await ensureElevation(local).catch(() => null); // profil garanti hors-ligne

  const track = trackOf(local);
  const tiles = computeTiles(track, { deepLayers, deepMax });
  if (tiles.length > TILE_CAP) {
    throw new Error(`Corridor de ${tiles.length} tuiles : tracé trop long pour un pack unique.`);
  }
  const previous = manifest[local.id]; // reprise d'un pack incomplet
  if (!previous) await assertRoomFor(tiles.length);

  const before = (await storageEstimate())?.usedMB;
  onProgress?.({ phase: "tiles", done: 0, total: tiles.length });
  let dl;
  try {
    dl = await downloadTiles(local.id, tiles, (done, total) => onProgress?.({ phase: "tiles", done, total }),
      { resume: true, shouldStop });
  } catch (err) {
    // Pack inutilisable : on ne laisse pas un demi-corridor occuper la place ni se faire
    // passer pour un pack valide (il n'entre jamais au manifeste).
    if (!previous) await caches.delete(packCacheName(local.id)).catch(() => {});
    throw err;
  }
  if (dl.stopped) return null;
  const after = (await storageEstimate())?.usedMB;
  // Calibration : mesure EXACTE (somme des Content-Length) dès que l'échantillon suffit,
  // sinon repli sur le delta de storage.estimate comme avant le passage en mode `cors`.
  if (dl.measured >= 200) calibrateTileKb(dl.bytes, dl.measured);
  else if (!previous && !dl.failed && before != null && after != null) calibrateTileKb((after - before) * 1048576, tiles.length);

  onProgress?.({ phase: "poi" });
  let poi = [], poiFailed = false;
  try { poi = await fetchCorridorPoi(track); await putPackMeta(`poi:${local.id}`, poi); } catch { poiFailed = true; }

  onProgress?.({ phase: "weather" });
  let weatherAt = null;
  try { await saveWeatherSnapshot(local); weatherAt = Date.now(); } catch { /* snapshot best-effort */ }
  // Météo à l'heure de passage (S-METEO) : mêmes garanties best-effort que le
  // snapshot météo classique — un échec ne condamne pas le pack.
  try { await saveHikeWeatherSnapshot(local); } catch { /* snapshot best-effort */ }

  manifest[local.id] = {
    id: local.id,
    name: local.name,
    tileCount: tiles.length,
    // Poids réel du corridor, désormais connu exactement (mode `cors` → Content-Length
    // lisible). Champ neuf, structured-clone, aucune migration IndexedDB.
    sizeBytes: (previous?.sizeBytes || 0) + dl.bytes || null,
    layers: PACK_LAYERS.length,
    deepLayers,
    deepMax,
    poiCount: poi.length,
    failedTiles: dl.failed,
    poiFailed,
    incomplete: dl.failed > 0 || poiFailed,
    weatherAt,
    createdAt: Date.now(),
  };
  await putPackMeta("manifest", manifest);
  onProgress?.({ phase: "done" });
  return manifest[local.id];
}

// Pack de ZONE (S-V2-PACKS-ZONE) : une surface bbox, indépendante de tout tracé. Même
// socle que buildPack (Cache Storage `sr-pack-<id>`, clé normalisée, calibration) mais
// tuiles de surface, POI de la bbox, pas de snapshot météo (une zone n'est pas une rando).
// Un record de reprise est posé AVANT le téléchargement : une interruption (fermeture,
// quota, Annuler) le laisse en place → « Reprendre » relance sans re-télécharger le déjà-fait.
// `opts`: { id, resume, createdAt, shouldStop }. Renvoie l'entrée manifeste, ou null si annulé.
export async function buildZonePack(name, bbox, depth = {}, onProgress, opts = {}) {
  const { deepLayers, deepMax } = normalizeDepth(depth);
  const id = opts.id || `zone-${Date.now()}`;
  const resume = !!opts.resume;
  const createdAt = opts.createdAt || Date.now();
  const previous = manifest[id]; // reprise d'un pack incomplet : déjà au manifeste
  requestPersist();

  onProgress?.({ phase: "prepare" });
  const tiles = computeZoneTiles(bbox, { deepLayers, deepMax });
  if (tiles.length > ZONE_TILE_CAP) {
    throw new Error(`Zone de ${tiles.length} tuiles : trop vaste pour un pack unique à ce niveau de détail.`);
  }
  // À la reprise, une partie est déjà sur le disque : ne pas re-refuser sur la place totale.
  if (!resume) await assertRoomFor(tiles.length);

  if (!previous) await putPending({ id, name, bbox, depth: { deepLayers, deepMax }, tileCount: tiles.length, createdAt });

  const before = (await storageEstimate())?.usedMB;
  onProgress?.({ phase: "tiles", done: 0, total: tiles.length });
  const dl = await downloadTiles(
    id, tiles,
    (done, total) => onProgress?.({ phase: "tiles", done, total }),
    { resume, shouldStop: opts.shouldStop }
  ); // quota → throw (partiel conservé en pending, reprenable), pas de suppression du cache
  if (dl.stopped) { onProgress?.({ phase: "stopped" }); return null; }  // annulé : pending gardé

  const after = (await storageEstimate())?.usedMB;
  if (dl.measured >= 200) calibrateTileKb(dl.bytes, dl.measured);
  else if (!resume && !dl.failed && before != null && after != null) calibrateTileKb((after - before) * 1048576, tiles.length);

  onProgress?.({ phase: "poi" });
  let poi = [], poiFailed = false;
  try { poi = await fetchBboxPoi(bbox); await putPackMeta(`poi:${id}`, poi); } catch { poiFailed = true; }

  manifest[id] = {
    id, name, kind: "zone", bbox,
    tileCount: tiles.length,
    sizeBytes: (previous?.sizeBytes || 0) + dl.bytes || null,
    layers: PACK_LAYERS.length,
    deepLayers, deepMax,
    poiCount: poi.length,
    failedTiles: dl.failed,
    poiFailed,
    incomplete: dl.failed > 0 || poiFailed,
    createdAt,
  };
  await putPackMeta("manifest", manifest);
  await clearPendingRecord(id);
  onProgress?.({ phase: "done" });
  return manifest[id];
}

// Reprend un téléchargement de zone interrompu depuis son record pending.
export async function resumeZonePack(id, onProgress, shouldStop) {
  const rec = pending[id];
  if (!rec) throw new Error("Téléchargement introuvable.");
  return buildZonePack(rec.name, rec.bbox, rec.depth, onProgress, {
    id: rec.id, resume: true, createdAt: rec.createdAt, shouldStop,
  });
}

// Reprend un pack marqué incomplet (rando ou zone).
export async function resumePack(id, onProgress, shouldStop) {
  const p = manifest[id];
  if (!p) throw new Error("Pack introuvable.");
  if (p.kind === "zone") {
    return buildZonePack(p.name, p.bbox, p, onProgress, { id, resume: true, createdAt: p.createdAt, shouldStop });
  }
  const trail = getTrail(id);
  if (!trail) throw new Error("Itinéraire introuvable : pack à supprimer.");
  return buildPack(trail, p, onProgress, { shouldStop });
}

export async function deletePack(id) {
  await caches.delete(packCacheName(id)).catch(() => {});
  await delPackMeta(`poi:${id}`).catch(() => {});
  await delPackMeta(`wx:${id}`).catch(() => {});
  await delPackMeta(`hw:${id}`).catch(() => {});
  await delPackMeta(`cond:${id}`).catch(() => {});
  delete manifest[id];
  await putPackMeta("manifest", manifest);
  if (pending[id]) await clearPendingRecord(id);
}

// Purge de tous les packs (bouton « Tout effacer » des Réglages).
export async function deleteAllPacks() {
  const names = await caches.keys().catch(() => []);
  await Promise.all(names.filter((n) => n.startsWith("sr-pack-")).map((n) => caches.delete(n)));
  manifest = {};
}

// ---------- Jauge de stockage ----------
export async function storageEstimate() {
  try {
    const { usage = 0, quota = 0 } = (await navigator.storage?.estimate?.()) || {};
    return {
      usedMB: usage / 1048576,
      quotaMB: quota / 1048576,
      pct: quota ? Math.min(100, (usage / quota) * 100) : 0,
    };
  } catch {
    return null;
  }
}
