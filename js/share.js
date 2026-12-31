// Sancho Rossi — S-V2-PARTAGE : partager un itinéraire à quelqu'un qui n'a pas
// l'appli, sans aucun serveur applicatif (mono-utilisateur, décision actée).
//
// Le SEUL pont possible sans serveur est un lien qui encode l'itinéraire lui-même,
// dans le FRAGMENT de l'URL (`#s=…`) — jamais envoyé au serveur, donc aucun risque de
// 414. La vraie contrainte est la tolérance des messageries (~2000 caractères visés) :
// deux modes, choisis automatiquement selon la forme du tracé —
//   - "w" (waypoints) : un itinéraire PLANIFIÉ partage ses points de passage + repères
//     (quelques centaines d'octets). Le destinataire refait le calcul d'origine (sur
//     l'appareil, ou BRouter pour un itinéraire plus ancien) → tracé exact, pas approché.
//   - "t" (track) : un tracé quelconque (rando OSM, GPX importé, circuit sans
//     waypoints) partage une polyline encodée (algorithme Google, précision 5) d'une
//     version simplifiée (Douglas-Peucker) du tracé — seule solution sans base externe
//     pour un tracé qui n'a pas de points de passage à re-router.
// La pleine fidélité, dans tous les cas, passe par le GPX joint (Web Share) ou
// téléchargé. Ce partage sert aussi de pont entre mes propres appareils (tél ⇄ Mac).
import { state, trackDistanceKm } from "./state.js";
import { trailMarks } from "./fieldmarks.js";
import { ANNOT_KINDS, trackLocator, ANNOT_NEAR_M } from "./annotations.js";
import { brouterRoute } from "./brouter.js";
import { fullRoute } from "./routing.js";
import { highest, computeGain, computeLoss, hikeHours, fmtDuration, sacRating } from "./metrics.js";
import { trailToGPX, renderAll, selectTrail } from "./trails.js";
import { addMarker } from "./map.js";
import { switchTab } from "./ui.js";
import { saveTraces } from "./storage.js";
import { toast } from "./toast.js";
import { encodeShare, parseShareHash, decodePolyline } from "./sharecodec.js";
import { openOverlay, closeOverlay } from "./overlay.js";

// `trailLike` accepte un vrai trail (fiche) OU un objet léger construit à la volée
// depuis l'état live du planificateur (pas besoin d'enregistrer avant de partager).
export function buildShareUrl(trailLike) {
  const { encoded, approx } = encodeShare(trailLike, trailMarks(trailLike));
  return { url: `${location.origin}${location.pathname}#s=${encoded}`, approx };
}

// ---------- Partage (fiche + planificateur) ----------
export async function shareTrail(trailLike) {
  const { url, approx } = buildShareUrl(trailLike);
  let gpxFile = null;
  try {
    gpxFile = new File(
      [trailToGPX(trailLike)],
      `${(trailLike.name || "itineraire").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w-]+/g, "_")}.gpx`,
      { type: "application/gpx+xml" }
    );
  } catch { /* File indisponible : on se rabat sur le lien seul */ }

  const shareData = { title: trailLike.name || "Itinéraire Sancho Rossi", text: `Itinéraire « ${trailLike.name} » — Sancho Rossi`, url };
  if (navigator.share) {
    try {
      if (gpxFile && navigator.canShare?.({ files: [gpxFile] })) await navigator.share({ ...shareData, files: [gpxFile] });
      else await navigator.share(shareData);
      if (approx) toast("Lien simplifié pour tenir dans un message.", { type: "info" });
      return;
    } catch (err) {
      if (err?.name === "AbortError") return; // annulation utilisateur : silence, pas d'erreur
      // autre échec (ex. pas de permission) : on retombe sur le copier-coller ci-dessous
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast(approx ? "Lien copié (simplifié pour tenir dans un message)." : "Lien copié.", { type: "success" });
  } catch {
    toast("Impossible de copier le lien de partage.", { type: "error" });
  }
}

// ---------- Réception d'un lien ----------
function decodePois(tuples, track, distanceKm) {
  if (!tuples?.length) return [];
  const locate = trackLocator(track, distanceKm);
  return tuples.map(([kind, lat, lon, note]) => {
    const p = locate?.(lat, lon);
    return {
      kind: ANNOT_KINDS[kind] ? kind : "note",
      note: note || "",
      lat, lon,
      km: p && p.offM <= ANNOT_NEAR_M ? Math.round(p.km * 10) / 10 : null,
    };
  });
}

function newSharedId() {
  return `shared-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

// Mode "w" : le même calcul que `savePlan()` (planner.js), donc le même tracé.
async function buildFromWaypoints(payload) {
  const waypoints = payload.w.map(([lat, lon, name]) => ({ lat, lon, name: name || null }));
  const r = await (payload.own ? fullRoute : brouterRoute)(waypoints.map((w) => [w.lat, w.lon]));
  const track = r.track;
  const gain = r.eles ? computeGain(r.eles) : null;
  const loss = r.eles ? computeLoss(r.eles) : null;
  const altMax = r.eles ? Math.round(highest(r.eles)) : null;
  const dist = Math.round(r.distance * 10) / 10;
  const hours = hikeHours(dist, gain, loss);
  const sac = sacRating({ ways: r.ways, eles: r.eles, track });
  const pois = decodePois(payload.pois, track, dist);
  return {
    id: newSharedId(), imported: true, custom: true,
    eles: r.eles && r.eles.length === track.length ? r.eles.map((e) => Math.round(e)) : undefined,
    name: payload.n || "Itinéraire partagé",
    waypoints, own: r.own,
    location: "Itinéraire reçu par lien", region: "Mes itinéraires",
    difficulty: "personnalisé", type: "itinéraire", days: null, bivouac: false,
    distance: dist, elevationGain: gain, elevationLoss: loss, altMax,
    duration: fmtDuration(hours), sac, ways: r.ways, pois,
    center: track[Math.floor(track.length / 2)],
    gradient: "linear-gradient(135deg, #3a3a40, #6a6a72)",
    description: `Itinéraire reçu par lien de partage — ${dist} km` +
      (gain != null ? ` · ${gain} m D+` : "") +
      (pois.length ? ` · ${pois.length} repère${pois.length > 1 ? "s" : ""}` : "") + ".",
    eau: "—", bivouacSpot: "—", periode: "—",
    track, segments: [track],
  };
}

// Mode "t" : géométrie déjà simplifiée pour tenir dans le lien — pas d'altitudes
// (relevées paresseusement par `ensureElevation` à l'affichage, comme un GPX/OSM).
function buildFromTrack(payload) {
  const track = decodePolyline(payload.p);
  if (track.length < 2) throw new Error("tracé vide ou corrompu");
  const dist = Math.round(trackDistanceKm(track) * 10) / 10;
  const pois = decodePois(payload.pois, track, dist);
  return {
    id: newSharedId(), imported: true,
    name: payload.n || "Itinéraire partagé",
    location: "Itinéraire reçu par lien", region: "Mes itinéraires",
    difficulty: "importé", type: "importé", days: null, bivouac: false,
    distance: dist, elevationGain: null, altMax: null, duration: "—",
    center: track[Math.floor(track.length / 2)],
    gradient: "linear-gradient(135deg, #1c1c1e, #55555a)",
    description: `Itinéraire reçu par lien de partage — ${dist} km (tracé simplifié pour le partage)` +
      (pois.length ? ` · ${pois.length} repère${pois.length > 1 ? "s" : ""}` : "") + ".",
    eau: "—", bivouacSpot: "—", periode: "—",
    track, pois,
  };
}

async function doImport(payload) {
  try {
    const trail = payload.mo === "w" ? await buildFromWaypoints(payload) : buildFromTrack(payload);
    trail.updatedAt = Date.now(); // S-V2-SYNC : réconciliation « dernier écrit gagne » par tracé
    state.imported.unshift(trail);
    await saveTraces(state.imported);
    addMarker(trail);
    renderAll();
    switchTab("carte");
    selectTrail(trail.id);
    toast(`« ${trail.name} » importé dans Mes itinéraires.`, { type: "success" });
  } catch (err) {
    toast(`Import impossible : ${err.message || err}.`, { type: "error" });
  }
}

// Lit le fragment `#s=…` au boot, le retire IMMÉDIATEMENT de l'URL (un rechargement
// ne redéclenche pas l'import) et renvoie le payload décodé, ou null (rien à importer,
// ou lien corrompu — signalé par un toast plutôt que de planter).
export function decodeShareFromLocation() {
  if (!/^#s=./.test(location.hash)) return null;
  const hash = location.hash;
  history.replaceState(history.state, "", location.pathname + location.search);
  try {
    return parseShareHash(hash);
  } catch {
    toast("Lien de partage invalide ou corrompu.", { type: "error" });
    return null;
  }
}

function showImportModal(payload) {
  const modal = document.getElementById("share-import-modal");
  if (!modal) return;
  const poiCount = payload.pois?.length || 0;
  const distLabel = payload.mo === "w"
    ? "Distance calculée après import (re-routage sur les sentiers)."
    : `${trackDistanceKm(decodePolyline(payload.p)).toFixed(1)} km (tracé simplifié pour le partage).`;
  modal.querySelector("#share-import-name").textContent = payload.n || "Itinéraire partagé";
  modal.querySelector("#share-import-meta").textContent =
    distLabel + (poiCount ? ` ${poiCount} repère${poiCount > 1 ? "s" : ""}.` : "");
  modal.classList.remove("hidden");
  openOverlay("partage", () => modal.classList.add("hidden"));

  // `onclick` et non des écouteurs « une fois » : un second lien reçu remplace le premier.
  const close = () => closeOverlay("partage");
  modal.querySelector("#share-import-cancel").onclick = close;
  modal.querySelector("#share-import-cancel-2").onclick = close;
  modal.onclick = (e) => { if (e.target === modal) close(); };
  modal.querySelector("#share-import-confirm").onclick = () => { close(); doImport(payload); };
}

// Au démarrage et quand un lien arrive dans l'app déjà ouverte (main.js) : modale de confirmation.
export function checkIncomingShare() {
  const payload = decodeShareFromLocation();
  if (payload) showImportModal(payload);
}
