// Sancho Rossi — filtres et tri des itinéraires
// Quatre critères en puces, rien à saisir : distance, dénivelé, forme, tri. Seules des
// données que tout tracé possède sont proposées — un critère vide écarterait tout.
import { state, allTrails, gainOf, trackOf, haversineKm } from "./state.js";
import { renderAll, renderList } from "./trails.js";
import { openOverlay, closeOverlay } from "./overlay.js";
import { map } from "./map.js";

const DIST = { court: [0, 10], moyen: [10, 20], long: [20, Infinity] };
const GAIN = { doux: [0, 500], moyen: [500, 1000], fort: [1000, Infinity] };
const inBand = ([min, max], v) => v >= min && v < max;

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

function passesFilters(t, q) {
  if (state.favoritesOnly && !state.favorites.has(t.id)) return false;
  if (state.dist && !inBand(DIST[state.dist], t.distance)) return false;
  if (state.gain) {
    const g = gainOf(t);
    if (g == null || !inBand(GAIN[state.gain], g)) return false;
  }
  if (state.shape && shapeOf(t) !== state.shape) return false;
  if (q && !`${t.name} ${t.location} ${t.region}`.toLowerCase().includes(q)) return false;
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

export function filteredTrails() {
  const q = state.search.trim().toLowerCase();
  return allTrails().filter((t) => passesFilters(t, q)).sort(SORTERS[state.sortBy] || SORTERS.proche);
}

const CHIPS = { "filter-dist": "dist", "filter-gain": "gain", "filter-shape": "shape", "sort-by": "sortBy" };
const activeCount = () => [state.dist, state.gain, state.shape].filter(Boolean).length;

export function updateFiltersBadge(resultCount = filteredTrails().length) {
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

function markChips() {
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
export const filtersState = () => Object.fromEntries(Object.values(CHIPS).map((k) => [k, state[k]]));

export function restoreFilters(saved) {
  for (const k of Object.values(CHIPS)) if (typeof saved?.[k] === "string") state[k] = saved[k];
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

  document.getElementById("filters-reset").addEventListener("click", () => {
    Object.assign(state, { dist: "", gain: "", shape: "" });
    markChips();
    renderAll();
  });

  document.getElementById("search-input").addEventListener("input", (e) => {
    state.search = e.target.value;
    renderList();
  });
}
