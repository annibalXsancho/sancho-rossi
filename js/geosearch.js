// Sancho Rossi — recherche par lieu (S7) + fabrique d'autocomplétion réutilisable
// Le champ de recherche de la carte est un géocodeur : en tapant un lieu
// (« Chamonix », « Dolomites », « Massif des Écrins »…), une liste de suggestions
// apparaît ; la sélection recentre et cadre la carte sur le lieu. Le chargement des
// tracés de la zone est ensuite déclenché par le bouton « charger les sentiers »
// (catalog.js) — il était automatique sur `moveend` jusqu'à la refonte du chargement.
// Le filtre texte local de la liste reste actif en parallèle (géré dans filters.js).
//
// Géocodeur : Nominatim (OpenStreetMap). Open-Meteo (spec initiale) trie par
// population → il égarait les massifs (« Mont Blanc » → Maurice, « Dolomites » → un
// barrage du Montana, « Triglav » → Bulgarie). Nominatim couvre les reliefs européens
// et renvoie une bbox par résultat, qui sert à cadrer la vue (serré pour une ville,
// large pour un massif). Politique d'usage : ≤ 1 req/s → débounce confortable, requête
// annulée à chaque frappe, mono-utilisateur donc largement dans les clous.
//
// `createGeoSuggest` est la fabrique : le module était un singleton (état de module +
// ids câblés en dur), donc un second champ ne pouvait pas s'y brancher. Le
// planificateur (S-PLAN) en monte une deuxième instance pour son champ « point de
// passage » — d'où l'état déplacé en closure, une instance = un champ.
import { state } from "./state.js";
import { boundsOf, boundsZoomL, flyToL, map } from "./map.js";
import { pingSearchResult } from "./places.js";
import { switchTab } from "./ui.js";
import { renderList } from "./trails.js";
import { fetchRetry } from "./net.js";
import { openOverlay, closeOverlay } from "./overlay.js";

const GEO_URL = "https://nominatim.openstreetmap.org/search";
const DEBOUNCE_MS = 500;
const MIN_CHARS = 3;
const FIT_MIN_ZOOM = 11;  // en deçà, le catalogue ne charge pas (catalog.js MIN_ZOOM 10)
const FIT_MAX_ZOOM = 13;  // au-delà, on dépasserait le détail utile d'un point de départ

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );

const PIN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
  'stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.5-7-11a7 7 0 0 1 14 0c0 4.5-7 11-7 11Z"/>' +
  '<circle cx="12" cy="10" r="2.4"/></svg>';

// Zone affichée, élargie à une vingtaine de kilomètres : ses lieux passent devant leurs
// homonymes (« La Colma », « Alpe », « refuge ») sans écarter les autres. Vue trop large : rien.
function nearby() {
  const c = map.getCenter(), b = map.getBounds();
  const dLat = Math.max(0.1, (b.getNorth() - b.getSouth()) / 2);
  const dLng = Math.max(0.15, (b.getEast() - b.getWest()) / 2);
  if (dLng > 5) return "";
  return `&viewbox=${[c.lng - dLng, c.lat + dLat, c.lng + dLng, c.lat - dLat].map((v) => v.toFixed(3)).join()}`;
}

// Résultat Nominatim → { name court, sub commune/région, lat, lon, bounds }.
function shape(r) {
  const a = r.address || {};
  const name = r.name || String(r.display_name).split(",")[0].trim();
  const region = a.state || a.region || a.county || a.state_district;
  const town = a.city || a.town || a.village; // départage les homonymes
  const sub = (town && town !== name ? [town, region] : [region, a.country]).filter(Boolean).join(", ");
  // boundingbox Nominatim : [sud, nord, ouest, est] (chaînes).
  const bb = r.boundingbox?.map(Number);
  const bounds =
    bb && bb.length === 4 ? [[bb[0], bb[2]], [bb[1], bb[3]]] : null;
  return { name, sub, lat: +r.lat, lon: +r.lon, bounds };
}

// Branche une autocomplétion Nominatim sur un couple champ/liste.
//   input     : <input type="text">
//   box       : conteneur des suggestions
//   onPick    : (résultat mis en forme) => void
//   container : zone « à l'intérieur » de laquelle un clic ne referme pas la liste
// → { clear() } pour vider le champ et la liste de l'extérieur.
export function createGeoSuggest({ input, box, onPick, container = input?.parentElement }) {
  if (!input || !box) return { clear() {} };
  let controller, timer;
  let results = [];
  let asked = ""; // le texte auquel `results` répond
  let activeIdx = -1;

  function show(html) {
    box.innerHTML = html;
    box.classList.remove("hidden");
    input.setAttribute("aria-expanded", "true");
    openOverlay("recherche", hide); // le retour du téléphone referme la liste
  }

  async function fetchSuggest(q) {
    controller?.abort();
    controller = new AbortController();
    const ctrl = controller;   // capturé localement : distingue un abort-frappe d'un timeout
    show(`<div class="geo-empty geo-loading">Recherche…</div>`);
    try {
      const url =
        `${GEO_URL}?q=${encodeURIComponent(q)}&format=jsonv2` +
        `&limit=6&addressdetails=1&accept-language=fr${nearby()}`;
      // Pas de retry : politique Nominatim ≤ 1 req/s + recherche live (chaque frappe annule).
      const res = await fetchRetry(url, { signal: ctrl.signal, retries: 0, timeout: 12000 });
      if (!res.ok) throw new Error();
      results = (await res.json()).map(shape);
      asked = q;
      activeIdx = -1;
      render(q);
    } catch {
      if (ctrl.signal.aborted) return; // remplacée par une frappe plus récente (pas un timeout)
      results = [];
      asked = "";
      show(`<div class="geo-empty">Recherche indisponible.</div>`);
    }
  }

  function render(q) {
    if (!results.length) {
      show(`<div class="geo-empty">Aucun lieu « ${escapeHtml(q)} ».</div>`);
      return;
    }
    show(results
      .map(
        (r, i) => `<button type="button" class="geo-item${i === activeIdx ? " active" : ""}" data-i="${i}" role="option">
          <span class="geo-pin">${PIN_SVG}</span>
          <span class="geo-text">
            <span class="geo-name">${escapeHtml(r.name)}</span>
            ${r.sub ? `<span class="geo-sub">${escapeHtml(r.sub)}</span>` : ""}
          </span>
        </button>`
      )
      .join(""));
  }

  function hide() {
    clearTimeout(timer);
    controller?.abort(); // une réponse tardive ne rouvre pas la liste
    box.classList.add("hidden");
    box.innerHTML = "";
    activeIdx = -1;
    input.setAttribute("aria-expanded", "false");
    closeOverlay("recherche");
  }

  function pick(i) {
    const r = results[i];
    if (r) onPick(r);
  }

  // Entrée : si des suggestions sont affichées, on prend la surlignée (sinon la
  // première) ; sinon on géocode à la volée puis on file au premier résultat.
  async function submit() {
    const q = input.value.trim();
    if (q.length < MIN_CHARS) return;
    clearTimeout(timer);
    if (asked !== q) await fetchSuggest(q);
    if (asked === q && input.value.trim() === q) pick(Math.max(activeIdx, 0));
  }

  function move(delta) {
    if (!results.length) return;
    activeIdx = (activeIdx + delta + results.length) % results.length;
    render(input.value.trim());
    box.querySelector(".geo-item.active")?.scrollIntoView({ block: "nearest" });
  }

  input.addEventListener("input", () => {
    const q = input.value.trim();
    clearTimeout(timer);
    if (q.length < MIN_CHARS) {
      results = [];
      asked = "";
      hide();
      return;
    }
    timer = setTimeout(() => fetchSuggest(q), DEBOUNCE_MS);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { e.preventDefault(); submit(); }
    else if (e.key === "Escape") { hide(); }
  });

  // `mousedown` (avant le blur du champ) : garde le focus et sélectionne l'item.
  box.addEventListener("mousedown", (e) => {
    const item = e.target.closest(".geo-item");
    if (!item) return;
    e.preventDefault();
    pick(Number(item.dataset.i));
  });

  // Clic hors du champ + suggestions → on referme.
  document.addEventListener("click", (e) => {
    if (container && !container.contains(e.target)) hide();
  });

  return {
    clear() {
      input.value = "";
      results = [];
      asked = "";
      hide();
    },
  };
}

// Recentre la carte sur le lieu choisi. On cadre sur la bbox du lieu (bornée pour
// rester dans la plage de zoom où le catalogue accepte de charger), et on vide le
// filtre texte pour ne pas masquer la nouvelle liste.
export function initGeoSearch() {
  const input = document.getElementById("search-input");
  const box = document.getElementById("search-suggest");
  if (!input || !box) return;

  const suggest = createGeoSuggest({
    input,
    box,
    container: input.closest(".map-search"),
    onPick(r) {
      suggest.clear();
      if (state.search) {
        state.search = "";
        renderList();
      }
      if (state.view !== "carte") switchTab("carte");

      if (r.bounds) {
        const b = boundsOf(r.bounds);
        const c = b.getCenter();
        const z = Math.max(FIT_MIN_ZOOM, Math.min(FIT_MAX_ZOOM, boundsZoomL(b)));
        flyToL(c.lat, c.lng, z, { duration: 900 });
      } else {
        flyToL(r.lat, r.lon, FIT_MAX_ZOOM, { duration: 900 });
      }
      // Le vol seul ne DÉSIGNE rien : sur un massif cadré large, rien ne dit lequel des
      // vingt villages visibles on a demandé. Une punaise pulsée marque le point exact,
      // porte son nom, et un tap suffit à l'enregistrer (places.js) — le nom vient d'être
      // renvoyé par Nominatim, aucun géocodage inverse ne sera nécessaire.
      // On épingle le POINT du résultat, pas le centre de sa bbox : le centre du rectangle
      // d'un massif tombe volontiers dans une vallée voisine.
      pingSearchResult(r);
      closeDock();
    },
  });

  // ---------- Barre de recherche, toujours visible en haut de la carte ----------
  const toggle = document.getElementById("search-toggle");
  if (!toggle) return;

  function closeDock() {
    if (state.search) { state.search = ""; renderList(); }
    input.value = "";
    input.blur();
    suggest.clear();
  }

  toggle.addEventListener("click", () => input.focus());
  input.addEventListener("focus", () => {
    closeOverlay("accueil"); // au téléphone, la feuille se replie : place aux suggestions
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.stopPropagation(); closeDock(); }
  });
}
