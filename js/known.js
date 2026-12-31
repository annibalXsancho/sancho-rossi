// Sancho Rossi — itinéraires connus (GR, tours, grands classiques) livrés avec l'appli.
// data/itineraires/ est fabriqué par scripts/build_itineraires.py à partir d'OpenStreetMap
// (ODbL). L'index se lit à la première ouverture de l'onglet, chaque tracé à la demande.
// Troisième vue, « Monde » : un lieu cherché partout, ses randos demandées à OpenStreetMap
// sur le moment (il faut le réseau), D+ mesuré dans le téléphone.
// Deux listes livrées : les randos d'un à deux jours (data/randos/, distance et D+ connus pour
// toutes, donc filtrables) et les grands itinéraires (data/itineraires/).
import { esc } from "./escape.js";
import { state, normalizeOsmTrail, chainedDistanceKm } from "./state.js";
import { addMarker, map } from "./map.js";
import { switchTab } from "./ui.js";
import { selectTrail } from "./trails.js";
import { putCatalogTrails } from "./storage.js";
import { toast } from "./toast.js";
import { tick } from "./haptic.js";
import { createGeoSuggest } from "./geosearch.js";
import { parseRelation, isQualityRoute, measureTrail } from "./catalog.js";
import { overpassFetch } from "./api.js";
import { refreshDuration } from "./metrics.js";

const DIR = "data/itineraires";
const DAYS = "data/randos";
const SHOWN = 60; // lignes affichées : au-delà, on resserre les jauges
const el = (id) => document.getElementById(id);

let routes = null;   // entrées de l'index
let openRel = null;  // itinéraire dont les étapes sont dépliées
let loading = null;  // lecture de l'index en cours
const geos = new Map();
let randos = [];       // index des randos d'un à deux jours
let mode = "jours";    // "jours" | "longs" | "monde"
let world = [];        // randos autour du lieu cherché
let worldState = "";   // message de la vue « Monde » (recherche, échec, lieu)
let worldSeq = 0;      // un nouveau lieu abandonne le précédent
const massifs = new Map(); // fichier → { rel: tracé }

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} : ${res.status}`);
  return res.json();
}

async function geometry(rel) {
  if (!geos.has(rel)) geos.set(rel, await getJSON(`${DIR}/${rel}.json`));
  return geos.get(rel);
}

const fold = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const km = (v) => `${v.toLocaleString("fr-FR")} km`;

// Un itinéraire entier (stage = null) ou une de ses étapes → objet tracé de l'app.
async function openRoute(route, stageIndex = null) {
  const geo = await geometry(route.rel);
  const stage = stageIndex == null ? null : geo.stages[stageIndex];
  const segments = stage ? stage.segments
    : [...geo.segments, ...geo.stages.filter((s) => !s.side).flatMap((s) => s.segments)];
  show({
    rel: stage ? stage.rel : route.rel,
    name: stage ? stage.name : route.name,
    location: stage ? route.name : route.country,
    distance: stage ? stage.km : route.km,
    elevationGain: null,
    ref: route.ref,
    segments,
  });
}

async function openRando(r) {
  if (!massifs.has(r.file)) massifs.set(r.file, await getJSON(`${DAYS}/${r.file}.json`));
  show({ rel: r.rel, name: r.name, location: r.area, distance: r.km, elevationGain: r.gain, elevationLoss: r.loss,
    segments: [massifs.get(r.file)[r.rel]] });
}

// Une rando trouvée en « Monde » est déjà un tracé de l'app.
function openFound({ trail }) {
  trail.known = true; // gardée en cache, comme celles de la liste
  state.catalog.set(trail.id, trail);
  addMarker(trail);
  putCatalogTrails([trail]).catch(() => {});
  switchTab("carte");
  selectTrail(trail.id);
}

function show({ rel, name, location, distance, elevationGain, elevationLoss = null, ref, segments }) {
  const id = `osm-${rel}`;
  const trail = normalizeOsmTrail({
    id,
    osm: true,
    known: true,
    name,
    location,
    region: "Itinéraires connus",
    difficulty: "non renseignée",
    type: "balisé",
    days: null,
    bivouac: false,
    distance,
    elevationGain,
    elevationLoss,
    altMax: null,
    duration: "—",
    gradient: "linear-gradient(135deg, #222224, #6a6a70)",
    description: `Itinéraire balisé issu d'OpenStreetMap${ref ? ` (réf. ${ref})` : ""}.`,
    eau: "—",
    bivouacSpot: "—",
    periode: "—",
    segments: segments.map((s) => s.slice()),
  });
  trail.center = trail.mainline[Math.floor(trail.mainline.length / 2)];
  if (!trail.distance) trail.distance = Math.round(chainedDistanceKm(trail.segments) * 10) / 10;
  refreshDuration(trail);

  state.catalog.set(id, trail);
  addMarker(trail);
  putCatalogTrails([trail]).catch(() => {});
  switchTab("carte");
  selectTrail(id);
}

function rowHTML(r) {
  const meta = [r.country, km(r.km), r.stages ? `${r.stages} étapes` : ""].filter(Boolean).join(" · ");
  const open = r.rel === openRel;
  const stages = open
    ? `<div class="known-stages">
        <button type="button" class="known-row" data-rel="${r.rel}" data-stage="all"><span>Itinéraire entier</span><small>${km(r.km)}</small></button>
        ${(geos.get(r.rel)?.stages || []).map((s, i) =>
          `<button type="button" class="known-row" data-rel="${r.rel}" data-stage="${i}"><span>${esc(s.name)}</span><small>${km(s.km)}</small></button>`).join("")}
      </div>`
    : "";
  return `<button type="button" class="known-row" data-rel="${r.rel}"${r.stages ? ` aria-expanded="${open}"` : ""}><span>${esc(r.name)}</span><small>${esc(meta)}</small></button>${stages}`;
}

const BINS = 36;
const num = (v) => v.toLocaleString("fr-FR");

// Jauge double : une borne posée au bout de sa course ne filtre plus. Au-dessus, la
// répartition des randos ; les barres retenues sont claires.
function range2(key, unit, values) {
  const root = el(`known-${key}`);
  const [low, high] = root.querySelectorAll("input");
  const min = Number(low.min), max = Number(low.max);
  const [a, b] = [Number(low.value), Number(high.value)].sort((x, y) => x - y);
  const from = a === min ? -Infinity : a;
  const to = b === max ? Infinity : b;
  root.querySelector("b").textContent =
    from === -Infinity && to === Infinity ? "Toutes"
      : from === -Infinity ? `≤ ${num(to)} ${unit}`
        : to === Infinity ? `≥ ${num(from)} ${unit}` : `${num(from)} – ${num(to)} ${unit}`;
  const at = (v) => String((v - min) / (max - min));
  root.style.setProperty("--fa", at(a));
  root.style.setProperty("--fb", at(b));
  // Les deux poignées au bout droit : celle du bas doit rester saisissable.
  low.style.zIndex = Number(low.value) > (min + max) / 2 ? 2 : 1;
  high.style.zIndex = 1;

  const bins = new Array(BINS).fill(0);
  for (const v of values) bins[Math.max(0, Math.min(BINS - 1, Math.floor(((v - min) / (max - min)) * BINS)))] += 1;
  const top = Math.max(1, ...bins);
  root.querySelector(".range2-bars").innerHTML = bins.map((n, i) => {
    const mid = min + ((i + 0.5) / BINS) * (max - min);
    const on = mid >= from && mid <= to ? ' class="on"' : "";
    return `<i${on} style="height:${n ? Math.max(8, (n / top) * 100) : 0}%"></i>`;
  }).join("");
  return (v) => v >= from && v <= to;
}

// Randos autour d'un lieu, n'importe où. Une vingtaine de kilomètres de part et d'autre.
async function searchPlace(place) {
  const seq = ++worldSeq;
  world = [];
  worldState = "Recherche…";
  render();
  const bbox = [place.lat - 0.15, place.lon - 0.2, place.lat + 0.15, place.lon + 0.2].map((v) => v.toFixed(3)).join();
  try {
    const data = await overpassFetch(`[out:json][timeout:25];relation["route"~"^(hiking|foot)$"]["name"](${bbox});out geom 300;`);
    if (seq !== worldSeq) return;
    for (const rel of data.elements || []) {
      const trail = parseRelation(rel);
      if (!trail || !isQualityRoute(rel, trail)) continue;
      const line = trail.mainline || trail.track;
      const [a, b] = [line[0], line[line.length - 1]];
      world.push({ rel: rel.id, name: trail.name, area: place.name, km: trail.distance, gain: null, trail,
        loop: Math.abs(a[0] - b[0]) < 0.003 && Math.abs(a[1] - b[1]) < 0.004, center: trail.center });
    }
    worldState = "";
  } catch {
    if (seq !== worldSeq) return;
    worldState = navigator.onLine === false ? "Hors connexion." : "Serveur indisponible. Relancez la recherche.";
  }
  render();
  // Le dénivelé arrive ensuite, une rando à la fois.
  let done = 0;
  for (const r of [...world]) {
    const known = await measureTrail(r.trail);
    if (seq !== worldSeq) return;
    if (!known) continue;
    r.gain = r.trail.elevationGain;
    if (++done % 5 === 0) render();
  }
  render();
}

function randoRows(q, area) {
  const all = mode === "monde" ? world : randos;
  const scope = all.filter((r) => (!area || r.area === area) && (!q || fold(`${r.name} ${r.area}`).includes(q)));
  const okKm = range2("dist", "km", scope.map((r) => r.km));
  const okGain = range2("gain", "m", scope.filter((r) => r.gain != null).map((r) => r.gain));
  // Un D+ pas encore mesuré ne passe que si la jauge ne borne rien.
  const gainOpen = el("known-gain").querySelector("b").textContent === "Toutes";
  const here = map.getCenter(); // les plus proches de la carte d'abord
  const flat = Math.cos((here.lat * Math.PI) / 180);
  const far = (r) => (r.center[0] - here.lat) ** 2 + ((r.center[1] - here.lng) * flat) ** 2;
  const list = scope.filter((r) => okKm(r.km) && (r.gain == null ? gainOpen : okGain(r.gain))).sort((a, b) => far(a) - far(b));
  el("known-count").textContent = `${num(list.length)} rando${list.length > 1 ? "s" : ""}`;
  return list.slice(0, SHOWN).map((r) =>
    `<button type="button" class="known-row known-rando" data-rando="${r.rel}">
      <span>${esc(r.name)}</span><small>${esc(r.area)}${r.loop ? " · boucle" : " · aller simple"}</small>
      <b>${num(r.km)}<i> km</i></b><em>↗ ${r.gain == null ? "…" : num(r.gain)}<i> m</i></em>
    </button>`).join("");
}

function render() {
  const q = fold(el("known-search").value.trim());
  const where = el("known-country").value;
  const days = mode === "jours", abroad = mode === "monde";
  el("known-gauges").hidden = !(days || (abroad && world.length));
  el("known-tools").hidden = abroad;
  el("known-world").hidden = !abroad;
  const html = abroad
    ? (worldState ? `<p class="muted">${esc(worldState)}</p>` : world.length ? randoRows("", "") : "")
    : days
    ? randoRows(q, where)
    : routes.filter((r) =>
        (!where || r.country.split("/").includes(where)) &&
        (!q || fold(`${r.name} ${r.osmName} ${r.ref} ${r.country}`).includes(q))).map(rowHTML).join("");
  // En « Monde », rien à dire tant qu'aucun lieu n'a été cherché.
  el("known-list").innerHTML = html || (abroad && !worldSeq ? "" : `<p class="muted">Aucun itinéraire.</p>`);
}

// Le second menu liste les massifs ou les pays, selon la vue.
function fillWhere() {
  const days = mode === "jours";
  const names = days ? randos.map((r) => r.area) : routes.flatMap((r) => r.country.split("/"));
  el("known-country").innerHTML = `<option value="">${days ? "Massifs" : "Pays"}</option>` +
    [...new Set(names)].sort((a, b) => a.localeCompare(b, "fr")).map((c) => `<option>${esc(c)}</option>`).join("");
}

function setMode(next) {
  mode = next;
  for (const chip of el("known-mode").children) {
    chip.classList.toggle("active", chip.dataset.value === mode);
    chip.setAttribute("aria-pressed", String(chip.dataset.value === mode));
  }
  openRel = null;
  fillWhere();
  render();
}

async function readIndex() {
  try {
    const [long, short] = await Promise.all([getJSON(`${DIR}/index.json`), getJSON(`${DAYS}/index.json`)]);
    routes = long.routes;
    randos = short.routes;
  } catch {
    el("known-list").innerHTML = `<p class="muted">Liste indisponible hors connexion.</p>`;
    return;
  }
  setMode(mode);
}

function load() {
  // Un échec (hors réseau) se retente à la prochaine ouverture.
  loading ??= readIndex().finally(() => { if (!routes) loading = null; });
  return loading;
}

async function onClick(e) {
  const row = e.target.closest(".known-row");
  if (!row) return;
  const { stage, rando } = row.dataset;
  const route = routes.find((r) => r.rel === Number(row.dataset.rel));
  try {
    if (rando && mode === "monde") return openFound(world.find((r) => r.rel === Number(rando)));
    if (rando) return await openRando(randos.find((r) => r.rel === Number(rando)));
    if (stage === undefined && route.stages) {
      if (openRel !== route.rel) await geometry(route.rel);
      openRel = openRel === route.rel ? null : route.rel;
      return render();
    }
    await openRoute(route, stage === undefined || stage === "all" ? null : Number(stage));
  } catch {
    toast("Tracé indisponible hors connexion.", { type: "error" });
  }
}

export function renderKnown() {
  // Rouvrir l'onglet retrie selon la carte.
  load().then(() => routes && render());
}

export function initKnown() {
  createGeoSuggest({
    input: el("known-place"),
    box: el("known-suggest"),
    container: el("known-world"),
    onPick: (place) => {
      el("known-place").value = place.name;
      el("known-suggest").classList.add("hidden");
      el("known-place").blur();
      searchPlace(place);
    },
  });
  el("known-list").addEventListener("click", onClick);
  el("known-search").addEventListener("input", () => routes && render());
  el("known-country").addEventListener("change", () => routes && render());
  el("known-gauges").addEventListener("input", () => {
    tick(); // un cran de la jauge
    if (routes) render();
  });
  el("known-mode").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (chip && routes) setMode(chip.dataset.value);
  });
  el("sheet-known").addEventListener("click", () => {
    switchTab("itineraires");
    // La liste d'abord : sans ses lignes, la page est trop courte pour défiler jusqu'à elle.
    load().then(() => el("known-group").scrollIntoView({ block: "start" }));
  });
}
