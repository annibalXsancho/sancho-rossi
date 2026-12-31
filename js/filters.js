// Sancho Rossi — filtres et tri des itinéraires
// Rien à saisir : des jauges à deux bornes pour la distance et le dénivelé, des puces pour la forme et le tri. Seules des
// données que tout tracé possède sont proposées — un critère vide écarterait tout.
import { state, allTrails, gainOf, trackOf, haversineKm } from "./state.js";
import { renderAll, renderList } from "./trails.js";
import { openOverlay, closeOverlay } from "./overlay.js";
import { map } from "./map.js";
import { range2, setRange2 } from "./range2.js";

// Chaque jauge garde ses deux bornes dans l'état ; vide = aucune limite de ce côté.
const GAUGES = { dist: { min: "distMin", unit: "km", of: (t) => t.distance }, gain: { min: "gainMin", unit: "m", of: gainOf } };
const BOUNDS = Object.entries(GAUGES).flatMap(([max, g]) => [g.min, max]);
const gauge = (key) => document.getElementById(`filter-${key}`);

// Boucle = le départ et l'arrivée se rejoignent (à 5 % de la longueur, 150 m au moins).
const shapes = new WeakMap();
export function shapeOf(t) {
  if (!shapes.has(t)) {
    const line = t.mainline || trackOf(t) || [];
    if (line.length < 2) return "";
    const [a, b] = [line[0], line[line.length - 1]];
    const gap = haversineKm(a, b);
    shapes.set(t, gap <= Math.max(0.15, (t.distance || 0) * 0.05) ? "boucle" : "ligne");
  }
  return shapes.get(t);
}

const fold = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function passesFilters(t, q) {
  if (state.favoritesOnly && !state.favorites.has(t.id)) return false;
  for (const [max, { min, of }] of Object.entries(GAUGES)) {
    if (!state[max] && !state[min]) continue;
    const v = of(t);
    if (v == null || v < (state[min] || 0) || v > (state[max] || Infinity)) return false;
  }
  if (state.shape && shapeOf(t) !== state.shape) return false;
  if (q && !fold(`${t.name} ${t.location} ${t.region}`).includes(q)) return false;
  return true;
}

const fromCenter = (t) => {
  const c = map.getCenter();
  return t.center ? haversineKm([c.lat, c.lng], t.center) : Infinity;
};

const SORTERS = {
  proche: (a, b) => fromCenter(a) - fromCenter(b),
  distance: (a, b) => a.distance - b.distance,
  gain: (a, b) => (gainOf(a) ?? Infinity) - (gainOf(b) ?? Infinity),
};

// Le champ cherche d'abord un LIEU : il ne resserre la liste que si des randos portent ce nom,
// sinon « Chamonix » viderait la carte.
export function filteredTrails() {
  const q = fold(state.search.trim()), all = allTrails();
  const named = q ? all.filter((t) => passesFilters(t, q)) : [];
  return (named.length ? named : all.filter((t) => passesFilters(t, ""))).sort(SORTERS[state.sortBy] || SORTERS.proche);
}

const CHIPS = { "filter-shape": "shape", "sort-by": "sortBy" };
const activeCount = () => [state.dist || state.distMin, state.gain || state.gainMin, state.shape].filter(Boolean).length;

let shown = 0; // randos de la liste (zone affichée), le même nombre partout
export function updateFiltersBadge(resultCount = shown) {
  shown = resultCount;
  const n = activeCount();
  ["filters-badge", "sheet-filters-badge"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = n;
    el.classList.toggle("hidden", n === 0);
  });
  document.getElementById("filters-reset").classList.toggle("hidden", n === 0);
  document.getElementById("filters-count").textContent =
    `${resultCount} itinéraire${resultCount > 1 ? "s" : ""}`;
}

// Les barres montrent la répartition des randos chargées sur la carte.
function readGauge(key, g) {
  const { from, to } = range2(gauge(key), g.unit, allTrails().map(g.of).filter((v) => v != null));
  state[g.min] = Number.isFinite(from) ? from : "";
  state[key] = Number.isFinite(to) ? to : "";
}

function showGauges() {
  for (const [key, g] of Object.entries(GAUGES)) {
    setRange2(gauge(key), state[g.min], state[key]);
    readGauge(key, g);
  }
}

function markChips() {
  showGauges();
  for (const [id, key] of Object.entries(CHIPS)) {
    document.querySelectorAll(`#${id} .chip`).forEach((c) => {
      const on = c.dataset.value === state[key];
      c.classList.toggle("active", on);
      c.setAttribute("aria-pressed", String(on));
    });
  }
}

export function openFilters() {
  document.getElementById("filters-modal").classList.remove("hidden");
  openOverlay("filtres", () => document.getElementById("filters-modal").classList.add("hidden"));
  markChips();
  updateFiltersBadge();
}

// ---------- Rester où l'on était (session.js) ----------
export const filtersState = () => Object.fromEntries([...BOUNDS, ...Object.values(CHIPS)].map((k) => [k, state[k]]));

export function restoreFilters(saved) {
  for (const k of Object.values(CHIPS)) if (typeof saved?.[k] === "string") state[k] = saved[k];
  for (const k of BOUNDS) state[k] = typeof saved?.[k] === "number" ? saved[k] : "";
  markChips();
  renderAll();
}

export function initFilters() {
  const modal = document.getElementById("filters-modal");
  const close = () => closeOverlay("filtres");
  document.getElementById("filters-close").addEventListener("click", close);
  document.getElementById("filters-apply").addEventListener("click", close);
  modal.addEventListener("click", (e) => { if (e.target === modal) close(); });

  for (const [id, key] of Object.entries(CHIPS)) {
    document.querySelectorAll(`#${id} .chip`).forEach((chip) => {
      chip.addEventListener("click", () => {
        // Retoucher la puce active lève le critère ; le tri, lui, reste toujours réglé.
        state[key] = state[key] === chip.dataset.value && key !== "sortBy" ? "" : chip.dataset.value;
        markChips();
        renderAll();
      });
    });
  }

  for (const [key, g] of Object.entries(GAUGES)) {
    gauge(key).addEventListener("input", () => {
      readGauge(key, g);
      renderAll();
    });
  }

  document.getElementById("filters-reset").addEventListener("click", () => {
    Object.assign(state, { dist: "", distMin: "", gain: "", gainMin: "", shape: "" });
    markChips();
    renderAll();
  });

  document.getElementById("search-input").addEventListener("input", (e) => {
    state.search = e.target.value;
    renderList();
  });
}
