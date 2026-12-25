// Sancho Rossi — itinéraires connus (GR, tours, grands classiques) livrés avec l'appli.
// data/itineraires/ est fabriqué par scripts/build_itineraires.py à partir d'OpenStreetMap
// (ODbL). L'index se lit à la première ouverture de l'onglet, chaque tracé à la demande.
import { esc } from "./escape.js";
import { state, normalizeOsmTrail, chainedDistanceKm } from "./state.js";
import { addMarker } from "./map.js";
import { switchTab } from "./ui.js";
import { selectTrail } from "./trails.js";
import { putCatalogTrails } from "./storage.js";
import { toast } from "./toast.js";

const DIR = "data/itineraires";
const el = (id) => document.getElementById(id);

let routes = null;   // entrées de l'index
let openRel = null;  // itinéraire dont les étapes sont dépliées
let loading = null;  // lecture de l'index en cours
const geos = new Map();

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
  const segments = stage ? stage.segments : [...geo.segments, ...geo.stages.filter((s) => !s.side).flatMap((s) => s.segments)];
  const id = `osm-${stage ? stage.rel : route.rel}`;
  const trail = normalizeOsmTrail({
    id,
    osm: true,
    known: true,
    name: stage ? stage.name : route.name,
    location: stage ? route.name : route.country,
    region: "Itinéraires connus",
    difficulty: "non renseignée",
    type: "balisé",
    days: null,
    bivouac: false,
    distance: stage ? stage.km : route.km,
    elevationGain: null,
    altMax: null,
    duration: "—",
    gradient: "linear-gradient(135deg, #222224, #6a6a70)",
    description: `Itinéraire balisé issu d'OpenStreetMap${route.ref ? ` (réf. ${route.ref})` : ""}.`,
    eau: "—",
    bivouacSpot: "—",
    periode: "—",
    segments: segments.map((s) => s.slice()),
  });
  trail.center = trail.mainline[Math.floor(trail.mainline.length / 2)];
  if (!trail.distance) trail.distance = Math.round(chainedDistanceKm(trail.segments) * 10) / 10;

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

function render() {
  const q = fold(el("known-search").value.trim());
  const country = el("known-country").value;
  const list = routes.filter((r) =>
    (!country || r.country.split("/").includes(country)) &&
    (!q || fold(`${r.name} ${r.osmName} ${r.ref} ${r.country}`).includes(q)));
  el("known-list").innerHTML = list.map(rowHTML).join("") || `<p class="muted">Aucun itinéraire.</p>`;
}

async function readIndex() {
  try {
    routes = (await getJSON(`${DIR}/index.json`)).routes;
  } catch {
    el("known-list").innerHTML = `<p class="muted">Liste indisponible hors connexion.</p>`;
    return;
  }
  const countries = [...new Set(routes.flatMap((r) => r.country.split("/")))].sort((a, b) => a.localeCompare(b, "fr"));
  el("known-country").innerHTML = `<option value="">Tous les pays</option>` +
    countries.map((c) => `<option>${esc(c)}</option>`).join("");
  render();
}

function load() {
  // Un échec (hors réseau) se retente à la prochaine ouverture.
  loading ??= readIndex().finally(() => { if (!routes) loading = null; });
  return loading;
}

async function onClick(e) {
  const row = e.target.closest(".known-row");
  if (!row) return;
  const route = routes.find((r) => r.rel === Number(row.dataset.rel));
  const { stage } = row.dataset;
  try {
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
  load();
}

export function initKnown() {
  el("known-list").addEventListener("click", onClick);
  el("known-search").addEventListener("input", () => routes && render());
  el("known-country").addEventListener("change", () => routes && render());
  el("sheet-known").addEventListener("click", () => {
    switchTab("itineraires");
    // La liste d'abord : sans ses lignes, la page est trop courte pour défiler jusqu'à elle.
    load().then(() => el("known-group").scrollIntoView({ block: "start" }));
  });
}
