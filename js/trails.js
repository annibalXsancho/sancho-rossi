// Sancho Rossi — rendu des cartes d'itinéraires, favoris, sélection, GPX import/export
import { esc } from "./escape.js";
import { state, allTrails, getTrail, trackOf, trackDistanceKm, sampleTrack } from "./state.js";
import { ensureElevation } from "./api.js";
import { filteredTrails, updateFiltersBadge } from "./filters.js";
import { map, markers, addMarker, drawActiveTrack, fitBoundsL, setMarkerVisible, boundsContain } from "./map.js";
import { renderDetail, closeDetail, getDetailId } from "./detail.js";
import { switchTab } from "./ui.js";
import { saveTraces } from "./storage.js";
import { toast } from "./toast.js";
import { trailMarks } from "./fieldmarks.js";
import { ANNOT_KINDS, trackLocator, ANNOT_NEAR_M } from "./annotations.js";
import { touchPrefs, tombstoneTrace } from "./sync.js";
import { dropPlans } from "./media.js";
import { highest, computeGain, computeLoss, hikeHours, fmtDuration, refreshDuration, sacRating } from "./metrics.js";
import { emptyState, icon } from "./icons.js";
import { buildGPX, gpxLine } from "./gpx.js";

// ---------- Rendu des cartes d'itinéraires ----------
export function cardHTML(t) {
  const faved = state.favorites.has(t.id);
  const gain = t.elevationGain ?? state.elev[t.id]?.gain;
  const meta = [
    `${esc(t.distance)} km`,
    gain ? `${Math.round(gain)} m` : "",
    t.duration && t.duration !== "—" ? esc(t.duration) : "",
    t.bivouac ? "2 jours" : "",
  ].filter(Boolean).join(" · ");
  return `
  <article class="trail-card ${t.id === state.selectedId ? "selected" : ""}" data-id="${esc(t.id)}">
    <div class="card-body">
      <h3 class="card-title">${esc(t.name)}</h3>
      <div class="card-meta">${meta}</div>
    </div>
    <button class="card-fav ${faved ? "faved" : ""}" data-fav="${esc(t.id)}" title="${faved ? "Retirer" : "Enregistrer"}" aria-label="${faved ? "Retirer" : "Enregistrer"}">${icon(faved ? "heartFull" : "heart")}</button>
  </article>`;
}

function bindCardEvents(container) {
  if (!container) return;
  container.addEventListener("click", (e) => {
    const favBtn = e.target.closest("[data-fav]");
    if (favBtn) {
      toggleFavorite(favBtn.dataset.fav);
      return;
    }
    const card = e.target.closest(".trail-card");
    if (card) selectTrail(card.dataset.id);
  });
}

export function renderList() {
  const listEl = document.getElementById("trail-list");
  const countEl = document.getElementById("results-count");
  const all = filteredTrails();
  // La liste suit la carte : seules les randos de la zone affichée.
  const trails = all.filter((t) => !t.center || boundsContain(map.getBounds(), t.center));
  const more = document.getElementById("sheet-more");
  more.classList.toggle("has-count", trails.length > 0);
  more.querySelector("span").textContent = trails.length ? `${trails.length} rando${trails.length > 1 ? "s" : ""}` : "";
  countEl.textContent = `${trails.length} itinéraire${trails.length > 1 ? "s" : ""}`;
  const loaded = allTrails().length > 0;
  document.getElementById("results-head").classList.toggle("hidden", !loaded);
  listEl.innerHTML = !loaded ? "" : trails.length
    ? trails.slice(0, 80).map(cardHTML).join("") +
      (trails.length > 80 ? `<p class="muted" style="text-align:center">… et ${trails.length - 80} autres</p>` : "")
    : emptyState("signpost", "Aucun itinéraire ne correspond.");

  // Les itinéraires exclus par les filtres disparaissent aussi de la carte
  const visible = new Set(all.map((t) => t.id));
  markers.forEach((marker, id) => {
    setMarkerVisible(marker, visible.has(id) || id === state.selectedId);
  });
  updateFiltersBadge(trails.length);
}

// Rafraîchit la liste d'Explorer SANS re-rendre la fiche ouverte. À utiliser pour les
// rafraîchissements en tâche de fond (chargement de zone catalog) : re-rendre la fiche
// détruirait l'onglet actif (on retombait sur l'Aperçu au moment de charger la vue 3D).
export function renderLists() {
  renderList();
}

export function renderAll() {
  renderLists();
  // Re-render de la fiche OUVERTE, réservé aux actions volontaires (ex. cœur favori) : jamais
  // déclenché par un chargement de zone en arrière-plan (voir renderLists / catalog.js).
  const id = getDetailId();
  if (id && id === state.selectedId && getTrail(id)) renderDetail(id);
}

// ---------- Favoris / « Mes randos » ----------
function persistFavorites() {
  localStorage.setItem("sr-favorites", JSON.stringify([...state.favorites]));
  touchPrefs();
}

// Retire la copie locale d'un tracé enregistré (OSM). Ne touche pas aux GPX/circuits
// de l'utilisateur (supprimés via le bouton dédié, pas par le cœur).
function removeSavedCopy(id) {
  state.imported = state.imported.filter((t) => t.id !== id);
  saveTraces(state.imported);
  tombstoneTrace(id);
  const cat = state.catalog.get(id);
  if (cat) addMarker(cat); // le tracé existe encore au catalogue : rebranche son marqueur
  else { markers.get(id)?.remove(); markers.delete(id); }
}

// Enregistrer = copier localement géométrie complète + méta + profil altimétrique,
// pour un affichage intégral hors-ligne même si le cache catalogue est vidé.
// Renvoie le tracé local exploitable hors-ligne (la copie pour un OSM, le tracé lui-même
// pour une graine/GPX/circuit déjà local). Réutilisé par le pack offline (S5).
export async function ensureSavedCopy(t) {
  // Déjà une copie locale (ré-enregistrement, ou tracé importé) : rien à copier.
  const existing = state.imported.find((x) => x.id === t.id);
  if (existing) { await ensureElevation(existing).catch(() => null); return existing; }
  // Profil relevé une fois (renseigne state.elev, persisté dans le store meta) : suffit
  // à afficher hors-ligne le profil des tracés déjà locaux (graine, GPX, circuits).
  const eles = await ensureElevation(t).catch(() => null);
  // Seuls les tracés OSM (catalogue volatile, vidable) doivent être copiés localement.
  if (!t.osm) return t;
  const copy = structuredClone(t);
  copy.saved = true;
  copy.updatedAt = Date.now(); // S-V2-SYNC : réconciliation « dernier écrit gagne » par tracé
  if (eles && eles.length > 1) {
    copy.eles = eles;
    const e = state.elev[t.id];
    if (e?.gain != null) Object.assign(copy, { elevationGain: e.gain, elevationLoss: e.loss, altMax: e.max });
    refreshDuration(copy);
  }
  state.imported = state.imported.filter((x) => x.id !== t.id);
  state.imported.unshift(copy);
  await saveTraces(state.imported);
  // Enregistrer = « Mes randos » : le cœur suit (ex. téléchargement d'un pack sur un OSM
  // non encore favori). Idempotent si l'appel vient déjà de toggleFavorite.
  if (!state.favorites.has(copy.id)) {
    state.favorites.add(copy.id);
    persistFavorites();
    renderFavCount();
  }
  addMarker(copy); // tooltip avec le D+ relevé, masque le marqueur catalogue (même id)
  renderAll();
  return copy;
}

// Met à jour le cœur d'un id sur TOUTES les cartes affichées, y compris celles que les
// rendus de liste ne réécrivent pas (sortie agent).
function syncFavButtons(id) {
  const faved = state.favorites.has(id);
  document.querySelectorAll(`[data-fav="${CSS.escape(id)}"]`).forEach((btn) => {
    btn.classList.toggle("faved", faved);
    btn.innerHTML = icon(faved ? "heartFull" : "heart");
    btn.title = faved ? "Retirer" : "Enregistrer";
  });
}

export function toggleFavorite(id) {
  if (state.favorites.has(id)) {
    state.favorites.delete(id);
    persistFavorites();
    const local = state.imported.find((t) => t.id === id);
    if (local?.saved) removeSavedCopy(id);
    renderAll();
    syncFavButtons(id);
    renderFavCount();
    return;
  }
  state.favorites.add(id);
  persistFavorites();
  renderAll(); // retour immédiat : le cœur s'allume
  syncFavButtons(id);
  renderFavCount();
  const t = getTrail(id);
  if (t) ensureSavedCopy(t).catch(() => {}); // copie + profil en tâche de fond
}

export function renderFavCount() {
  const el = document.getElementById("fav-count");
  el.textContent = state.favorites.size;
  // Un badge rouge sur « 0 » alerte sans rien signaler : il ne s'allume qu'à partir
  // du premier itinéraire enregistré.
  el.classList.toggle("has-items", state.favorites.size > 0);
}

// ---------- Sélection d'un itinéraire ----------
export function selectTrail(id, { pan = true, openDetail = true } = {}) {
  state.selectedId = id;
  const trail = getTrail(id);

  const line = drawActiveTrack(trail);
  if (pan) fitBoundsL(line.getBounds(), { padding: 60, maxZoom: 14 });

  renderList();
  if (openDetail) renderDetail(id);
}

// Échappe le texte inséré dans un nœud XML (name/desc) : un repère ou un nom de
// tracé peut contenir &, <, >, ", ' — sans échappement le GPX généré serait invalide.
// ---------- GPX : export ----------
// La construction du XML est pure (gpx.js, testée) ; `trailMarks` fusionne pois préparés
// + repères de terrain — fonctionne aussi sur un brouillon sans id.
export const trailToGPX = (trail) => buildGPX(trail, trailMarks(trail));

export function downloadGPX(trail) {
  const blob = new Blob([trailToGPX(trail)], { type: "application/gpx+xml" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  // `trail.id` est absent pour un brouillon du planificateur non enregistré
  // (S-V2-PARTAGE, `plannerDraft`) : repli sur un slug du nom.
  a.download = `${trail.id || trail.name?.replace(/[^\w-]+/g, "_") || "itineraire"}.gpx`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- GPX : import ----------
// Repères <wpt> → `pois` (S-V2-PARTAGE). Un GPX tiers n'a pas notre vocabulaire de
// <sym> (🌙💧⚠️🛒📷📝) : le kind retombe sur "note" et rien n'est perdu, le libellé
// original atterrit dans `note`. Le km le long du tracé est calculé après coup (une
// fois `track`/`distance` connus) par `trackLocator`, même règle que le planificateur
// et les repères de terrain : au-delà de `ANNOT_NEAR_M`, le repère est gardé mais
// « hors itinéraire » (km null).
function parseWpts(doc, track, distanceKm) {
  const wpts = [...doc.querySelectorAll("wpt")];
  if (!wpts.length) return [];
  const locate = trackLocator(track, distanceKm);
  return wpts.map((w) => {
    const lat = parseFloat(w.getAttribute("lat"));
    const lon = parseFloat(w.getAttribute("lon"));
    const sym = w.querySelector("sym")?.textContent.trim();
    const kind = sym && ANNOT_KINDS[sym] ? sym : "note";
    const rawName = w.querySelector("name")?.textContent.trim() || "";
    const desc = w.querySelector("desc")?.textContent.trim() || "";
    // Un GPX tiers loge tout dans <name> (pas de <desc>) : on le récupère quand même.
    const note = desc || (kind === "note" && rawName ? rawName : "");
    const ele = parseFloat(w.querySelector("ele")?.textContent);
    const p = locate?.(lat, lon);
    return {
      kind,
      note,
      lat,
      lon,
      ele: isNaN(ele) ? null : ele,
      km: p && p.offM <= ANNOT_NEAR_M ? Math.round(p.km * 10) / 10 : null,
    };
  });
}

function parseGPX(xmlText, fileName) {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("XML invalide");
  const read = (box, tag) => [...box.querySelectorAll(tag)].map((p) => ({
    lat: parseFloat(p.getAttribute("lat")),
    lon: parseFloat(p.getAttribute("lon")),
    ele: parseFloat(p.querySelector("ele")?.textContent),
  }));
  let { pts, left } = gpxLine([...doc.querySelectorAll("trk")].map((t) => read(t, "trkpt")));
  if (pts.length < 2) ({ pts, left } = gpxLine([...doc.querySelectorAll("rte")].map((r) => read(r, "rtept"))));
  if (pts.length < 2) throw new Error("aucun tracé lisible");

  const track = pts.map((p) => [p.lat, p.lon]);
  // Tout ou rien : un seul <trkpt> sans <ele> désynchroniserait eles de track (index
  // décalés par le filtre) — même politique que brouter.js, jamais un tableau partiel.
  const rawEles = pts.map((p) => p.ele);
  const eles = rawEles.every((v) => !isNaN(v)) ? rawEles : null;

  const name =
    doc.querySelector("trk > name")?.textContent.trim() ||
    doc.querySelector("metadata > name")?.textContent.trim() ||
    fileName.replace(/\.gpx$/i, "");

  const distance = Math.round(trackDistanceKm(track) * 10) / 10;
  const pois = parseWpts(doc, track, distance);

  // Élévations/durée/SAC/revêtements sont calculés après coup par `enrichTrail`, une
  // fois le choix brut/recalé tranché (S-V2-SORTIES) — pas ici.
  return {
    id: `gpx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    imported: true,
    name,
    location: "Tracé GPX personnel",
    region: "Mes GPX",
    difficulty: "importé",
    type: "importé",
    days: null,
    bivouac: false,
    distance,
    center: track[Math.floor(track.length / 2)],
    gradient: "linear-gradient(135deg, #1c1c1e, #55555a)",
    description: `Fichier « ${fileName} » importé le ${new Date().toLocaleDateString("fr-FR")} — ${track.length} points de trace.` +
      (left ? ` ${left} autre${left > 1 ? "s" : ""} tracé${left > 1 ? "s" : ""} du fichier non importé${left > 1 ? "s" : ""}.` : "") +
      (pois.length ? ` · ${pois.length} repère${pois.length > 1 ? "s" : ""}.` : ""),
    eau: "—",
    bivouacSpot: "—",
    periode: "—",
    track,
    eles,
    pois,
    left,
  };
}

// ---------- Enrichissement (S-V2-SORTIES) ----------
// Calcule élévations/D+/D−/durée/SAC pour un tracé brut (GPX importé) ou recalé
// (BRouter, `ways` renseigné) — mutualisé avec le calcul déjà fait par `savePlan`
// (planner.js) pour qu'une fiche importée soit aussi riche qu'une fiche planifiée.
export async function enrichTrail(trail, ways = null) {
  const track = trail.track;
  // Invariant tenu ailleurs dans l'app (profil, 3D, export GPX) : eles.length ===
  // track.length, sinon absent — jamais un tableau partiel ou mal aligné.
  let eles = trail.eles && trail.eles.length === track.length ? trail.eles : null;
  let gain, loss, altMax, sacEles, sacTrack;

  if (eles) {
    gain = computeGain(eles);
    loss = computeLoss(eles);
    altMax = Math.round(highest(eles));
    sacEles = eles;
    sacTrack = track;
  } else {
    // Pas d'altitude point par point dans le fichier : on la relève (Open-Meteo,
    // échantillonnée) — `ensureElevation` met en cache `state.elev[trail.id]`, la
    // fiche (detail.js) le retrouvera instantanément sans second appel réseau.
    try {
      const sampled = await ensureElevation(trail);
      const cached = state.elev[trail.id];
      gain = cached?.gain ?? null;
      altMax = cached?.max ?? null;
      loss = cached?.eles ? computeLoss(cached.eles) : null;
      sacEles = sampled;
      sacTrack = sampleTrack(trail.mainline || track);
    } catch {
      gain = trail.elevationGain ?? null;
      altMax = trail.altMax ?? null;
      loss = trail.elevationLoss ?? null;
      sacEles = null;
      sacTrack = null;
    }
  }

  const hours = hikeHours(trail.distance, gain, loss);
  const sac = sacRating({ ways: ways || [], eles: sacEles, track: sacTrack });

  return {
    ...trail,
    eles: eles || undefined,
    elevationGain: gain,
    elevationLoss: loss,
    altMax,
    duration: fmtDuration(hours),
    sac,
    ways: ways || undefined,
  };
}

// Renomme un tracé importé/personnel. On mute l'objet en place : le tooltip du
// marqueur (généré à la volée depuis `trail`) et toute vue qui tient la référence
// reflètent le nouveau nom sans reconstruction. Persistance + re-rendu des listes.
export function renameImported(id, name) {
  const clean = name.trim();
  const t = state.imported.find((x) => x.id === id);
  if (!t || !clean || clean === t.name) return false;
  t.name = clean;
  t.updatedAt = Date.now();
  saveTraces(state.imported);
  renderAll();
  return true;
}

// Infos saisies à la main (nom, départ, niveau, description). `edited` les protège d'une
// réédition du tracé dans « Créer ».
export function updateImported(id, fields) {
  const t = state.imported.find((x) => x.id === id);
  if (!t) return false;
  Object.assign(t, fields, { edited: true, updatedAt: Date.now() });
  saveTraces(state.imported);
  renderAll();
  return true;
}

export function deleteImported(id) {
  state.imported = state.imported.filter((t) => t.id !== id);
  saveTraces(state.imported);
  tombstoneTrace(id);
  dropPlans(id).catch((err) => console.warn("Plans non supprimés :", err));
  markers.get(id)?.remove();
  markers.delete(id);
  state.favorites.delete(id);
  localStorage.setItem("sr-favorites", JSON.stringify([...state.favorites]));
  touchPrefs();
  closeDetail();
  renderAll();
  renderFavCount();
}

export function initTrails() {
  bindCardEvents(document.getElementById("trail-list"));

  const favBtnEl = document.getElementById("btn-favorites");
  favBtnEl.addEventListener("click", () => {
    state.favoritesOnly = !state.favoritesOnly;
    favBtnEl.classList.toggle("active", state.favoritesOnly);
    switchTab("carte");
    renderList();
  });

  const gpxInput = document.getElementById("gpx-file-input");
  document.getElementById("btn-import-gpx").addEventListener("click", () => gpxInput.click());

  gpxInput.addEventListener("change", async () => {
    const errors = [];
    let lastId = null;
    for (const file of gpxInput.files) {
      try {
        const { left, ...raw } = parseGPX(await file.text(), file.name);
        // Choix brut/recalé (S-V2-SORTIES, absorbe S-RECALAGE) — un clic « Annuler »
        // saute simplement ce fichier, sans erreur. Chargé à la demande (S11).
        const { openImportChoice } = await import("./importgpx.js");
        const choice = await openImportChoice(raw);
        if (!choice) continue;

        let trail = raw;
        let ways = null;
        if (choice.mode === "snapped" && choice.routed) {
          const r = choice.routed;
          // Les repères <wpt> (pois) gardent leurs coordonnées d'origine ; leur position
          // « km le long du tracé » peut légèrement dériver après recalage — acceptable,
          // ils restent localisés sur la carte.
          trail = {
            ...raw,
            track: r.track,
            eles: r.eles,
            distance: Math.round(r.distance * 10) / 10,
            center: r.track[Math.floor(r.track.length / 2)],
          };
          ways = r.ways;
        }
        trail = await enrichTrail(trail, ways);
        trail.updatedAt = Date.now();
        state.imported.unshift(trail);
        addMarker(trail);
        lastId = trail.id;
        if (left) toast(`« ${trail.name} » importé. ${left} autre${left > 1 ? "s" : ""} tracé${left > 1 ? "s" : ""} du fichier laissé${left > 1 ? "s" : ""} de côté.`, { type: "info" });
      } catch (err) {
        errors.push(`${file.name} : ${err.message}`);
      }
    }
    gpxInput.value = "";
    saveTraces(state.imported);
    renderAll();
    if (lastId) {
      switchTab("carte");
      selectTrail(lastId);
    }
    if (errors.length) toast("Import impossible — " + errors.join(" · "), { type: "error" });
  });
}
