// Sancho Rossi — randos balisées chargées selon la zone affichée
// Les itinéraires d'OpenStreetMap (via Overpass), interrogés tout seuls dès que la carte
// est assez proche. Ne sont gardés que les tracés fiables : nommés, rattachés à un
// balisage, de longueur plausible et à géométrie continue. Cache IndexedDB par cellule.
import { state, getTrail, catalogTrails, normalizeOsmTrail, chainedDistanceKm, drawnDownhill, reverseTrail } from "./state.js";
import { overpassFetch } from "./api.js";
import { elevationProfile } from "./dem.js";
import { refreshDuration } from "./metrics.js";
import { map, addMarker, mapZoom, boundsContain } from "./map.js";
import { renderLists } from "./trails.js";
import { planner } from "./planner.js";
import { loadCatalog, loadZones, markZone, putCatalogTrails } from "./storage.js";

const CELL = 0.25;               // ~25 km : taille de la cellule de cache
const MIN_ZOOM = 11;             // en dessous, la zone est trop large pour charger
const MAX_CELLS = 6;             // garde-fou anti-batch géant
const LONG_KM = 80;              // au-delà, le dénivelé n'est pas mesuré
const RETRY_MS = 60000;          // une cellule en échec ne se redemande pas aussitôt

const fetchedZones = new Set();  // cellules déjà interrogées (clé "i_j"), depuis le cache
const inFlight = new Set();      // cellules en cours de requête
const cached = new Map();        // randos persistées (id → trail) — réaffichables sans réseau
const failedAt = new Map();      // clé → heure du dernier échec

let busy = false;

const cellKey = (lat, lon) => `${Math.floor(lat / CELL)}_${Math.floor(lon / CELL)}`;

function statusEl() {
  return document.getElementById("osm-results");
}
function setStatus(html) {
  const el = statusEl();
  if (el) el.innerHTML = html ? `<div class="osm-head">${html}</div>` : "";
}

// ---------- Filtre « vraie rando complète et vérifiée » ----------
// Réseaux de marche curatés (waymarked) : international / national / régional / local.
const WALK_NETWORKS = new Set(["iwn", "nwn", "rwn", "lwn"]);

export function isQualityRoute(rel, trail) {
  const tags = rel.tags || {};
  // 1. Nommée : les relations anonymes sont des tronçons techniques / non vérifiés.
  if (!tags.name) return false;
  // 2. Rattachée à un balisage officiel : réseau de marche, n° d'itinéraire, symbole de
  //    balisage ou cotation SAC — au moins un signal de curation communautaire.
  const curated =
    WALK_NETWORKS.has(tags.network) ||
    tags.ref ||
    tags["osmc:symbol"] ||
    tags.symbol ||
    tags.operator ||
    tags.sac_scale;
  if (!curated) return false;
  // 3. Longueur plausible d'une rando : ni fragment (< 2 km), ni méga-GR (> 80 km) qui
  //    déborde largement la zone affichée et n'est pas une « rando du jour ».
  if (trail.distance < 2 || trail.distance > 80) return false;
  // 4. Géométrie CONTINUE : une relation faite de variantes disjointes ou tronquée chaîne
  //    en plusieurs morceaux → sa ligne principale ne couvre qu'une fraction des points.
  //    C'est exactement le « ce ne sont que des parties de sentiers » à écarter.
  const total = trail.track.length;
  const main = (trail.mainline || trail.track).length;
  if (total > 0 && main / total < 0.75) return false;
  return true;
}

// Relation OSM Overpass → objet tracé de l'app (géométrie chaînée).
export function parseRelation(rel) {
  const segments = (rel.members || [])
    .filter((m) => m.type === "way" && m.geometry)
    .map((m) => m.geometry.map((g) => [g.lat, g.lon]));
  const track = segments.flat();
  if (track.length < 2) return null;
  const tags = rel.tags || {};
  const parts = [tags.from && `de ${tags.from}`, tags.to && `à ${tags.to}`].filter(Boolean).join(" ");
  const trail = normalizeOsmTrail({
    id: `osm-${rel.id}`,
    osm: true,
    name: tags.name || tags.ref || `Sentier OSM ${rel.id}`,
    location: parts || "Itinéraire balisé OpenStreetMap",
    region: "Sentiers OSM",
    difficulty: tags.sac_scale ? tags.sac_scale.replace(/_/g, " ") : "non renseignée",
    type: "balisé",
    days: null,
    bivouac: false,
    distance: 0,
    elevationGain: null,
    altMax: null,
    duration: "—",
    center: track[Math.floor(track.length / 2)],
    gradient: "linear-gradient(135deg, #222224, #6a6a70)",
    description:
      `Itinéraire balisé issu d'OpenStreetMap${tags.ref ? ` (réf. ${tags.ref})` : ""}` +
      `${tags.network ? `, réseau ${tags.network}` : ""}.`,
    eau: "—",
    bivouacSpot: "—",
    periode: "—",
    track,
    segments,
  });
  // Mesurée APRÈS chaînage : sur les membres bruts, les sauts entre segments désordonnés
  // s'ajoutaient à la longueur.
  trail.distance = Math.round(chainedDistanceKm(trail.segments) * 10) / 10;
  return trail;
}

// Cellules 0,25° intersectant la vue courante.
function visibleCells() {
  const b = map.getBounds();
  const i0 = Math.floor(b.getSouth() / CELL), i1 = Math.floor(b.getNorth() / CELL);
  const j0 = Math.floor(b.getWest() / CELL), j1 = Math.floor(b.getEast() / CELL);
  const cells = [];
  for (let i = i0; i <= i1; i++)
    for (let j = j0; j <= j1; j++) cells.push({ i, j, key: `${i}_${j}` });
  return cells;
}

function cellBbox({ i, j }) {
  const south = i * CELL, west = j * CELL;
  return `${south},${west},${south + CELL},${west + CELL}`;
}

// Nombre de randos actuellement affichées dont le centre est visible (compteur d'état).
function countInView() {
  const b = map.getBounds();
  return catalogTrails().filter((t) => boundsContain(b, t.center)).length;
}

function keep(trail, fresh) {
  if (state.catalog.has(trail.id)) return;
  state.catalog.set(trail.id, trail);
  cached.set(trail.id, trail);
  addMarker(trail);
  fresh.push(trail);
}

async function osmRoutes(cell, fresh) {
  const query = `[out:json][timeout:25];relation["route"~"^(hiking|foot)$"]["name"](${cellBbox(cell)});out geom 400;`;
  const data = await overpassFetch(query);
  for (const rel of data.elements || []) {
    const t = parseRelation(rel);
    if (t && isQualityRoute(rel, t)) keep(t, fresh);
  }
}

// La cellule n'est mémorisée que si le serveur a répondu et que ses randos sont écrites.
async function loadCell(cell) {
  inFlight.add(cell.key);
  const fresh = [];
  try {
    await osmRoutes(cell, fresh);
    fetchedZones.add(cell.key);
    putCatalogTrails(fresh)
      .then(() => markZone(cell.key))
      .catch((err) => console.warn("Zone non mise en cache :", err));
    return true;
  } catch {
    failedAt.set(cell.key, Date.now());
    return false;
  } finally {
    inFlight.delete(cell.key);
  }
}

// Montée, descente et durée d'un tracé OSM, dans le sens qui part du bas. false si le relief manque.
export async function measureTrail(t) {
  const p = await elevationProfile(t.mainline || t.track).catch(() => null);
  if (!p) return false;
  // Ouvert ou enregistré entre-temps : on ne retourne pas un tracé sous les yeux ni sous les pas.
  const used = state.selectedId === t.id || state.imported.some((x) => x.id === t.id);
  if (drawnDownhill(p.gain, p.loss) && t.segments && !used) {
    reverseTrail(t);
    [p.gain, p.loss] = [p.loss, p.gain];
  }
  t.elevationGain = p.gain;
  t.elevationLoss = p.loss;
  t.altMax = p.max;
  refreshDuration(t);
  return true;
}

// Le dénivelé se calcule dans le téléphone (tuiles de relief), un tracé à la fois : sans
// lui le filtre « Dénivelé » n'aurait rien à filtrer.
let measuring = false;
async function measureGains() {
  if (measuring) return;
  measuring = true;
  let done = 0;
  const b = map.getBounds();
  for (const t of catalogTrails()) {
    if (t.elevationLoss != null || t.distance > LONG_KM || !boundsContain(b, t.center)) continue;
    if (!(await measureTrail(t))) continue;
    cached.set(t.id, t);
    putCatalogTrails([t]).catch(() => {});
    if (++done % 8 === 0) renderLists();
  }
  if (done) renderLists();
  measuring = false;
}

// Réaffiche sans réseau les randos déjà chargées (filtrées, en cache) visibles dans la vue.
function showCachedInView() {
  const b = map.getBounds();
  let n = 0;
  for (const [id, t] of cached) {
    if (state.catalog.has(id) || !boundsContain(b, t.center)) continue;
    state.catalog.set(id, t);
    addMarker(t);
    n++;
  }
  return n;
}

// ---------- Chargement au fil de la carte ----------
async function loadView() {
  if (busy || planner.active || mapZoom() < MIN_ZOOM) {
    if (!busy) { setStatus(""); renderLists(); }
    return;
  }
  const cells = visibleCells();
  if (cells.length > MAX_CELLS) return renderLists();

  busy = true;
  // 1. Cache : réaffiche instantanément les randos déjà chargées, sans réseau.
  showCachedInView();
  renderLists();

  // 2. Réseau : cellules jamais interrogées, l'une après l'autre (serveurs partagés).
  const missing = cells.filter((c) => !fetchedZones.has(c.key) && !inFlight.has(c.key) &&
    Date.now() - (failedAt.get(c.key) || 0) > RETRY_MS);
  let netOk = true;
  if (missing.length && navigator.onLine !== false) {
    setStatus("Chargement des randos…");
    for (const cell of missing) {
      netOk = (await loadCell(cell)) && netOk;
      renderLists();
    }
  }
  setStatus(netOk ? "" : "Chargement partiel.");
  busy = false;
  measureGains();
}

// Ré-hydrate le cache persisté au boot SANS rien poser sur la carte : la carte reste propre
// et les randos ne réapparaissent qu'au passage sur leur zone (depuis ce cache, sans réseau).
export async function hydrateCatalog() {
  try {
    const [keys, trails] = await Promise.all([loadZones(), loadCatalog()]);
    keys.forEach((k) => fetchedZones.add(k));
    trails.forEach((t) => {
      // Les caches antérieurs portent la distance gonflée par les sauts : on la remesure.
      if (t.segments) t.distance = Math.round(chainedDistanceKm(t.segments) * 10) / 10;
      cached.set(t.id, t);
      if (t.known) state.catalog.set(t.id, t); // ouvert depuis la liste : reste accessible
    });
  } catch {
    /* IndexedDB indisponible : le cache restera vide jusqu'au prochain chargement */
  }
}

// Une sortie prévue ou une navigation interrompue désigne une rando balisée jamais enregistrée :
// elle est encore dans le cache, on la remet à portée.
export function recallTrails(ids) {
  for (const id of ids) if (cached.has(id) && !getTrail(id)) state.catalog.set(id, cached.get(id));
}

export function initCatalog() {
  let timer = null;
  map.on("moveend", () => {
    clearTimeout(timer);
    timer = setTimeout(loadView, 900);
  });
  map.once("idle", loadView);
}
