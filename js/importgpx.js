// Sancho Rossi — S-V2-SORTIES : choix brut/recalé à l'import GPX (absorbe S-RECALAGE)
// Un GPX tiers peut être une trace fidèle hors-sentier (jamais à écraser) ou un tracé
// grossier (points espacés, dessiné à main levée) qu'un recalage BRouter rend fidèle.
// On propose toujours les deux, on ne force jamais — le brut reste le défaut.
import { haversineKm } from "./state.js";
import { brouterRoute } from "./brouter.js";
import { createFicheMap, trackView, drawTrackOn, TRACK_COLOR } from "./map.js";
import { toast } from "./toast.js";
import { askModal } from "./modal.js";
import { fmtKm, fmtM } from "./metrics.js";

const MIN_SEP_KM = 0.03; // même contrainte que brouter.js — deux points confondus refusés

// Heuristique de géométrie suspecte, sans appel réseau — deux signaux :
//  1. espacement moyen entre points > 150 m (export basse fréquence / tracé grossier) ;
//  2. rectitude excessive sur des fenêtres glissantes ~1 km (dessiné à main levée sur
//     une carte plutôt qu'un vrai sentier qui serpente).
// Seuils conservateurs : ne PAS déclencher sur un GPX dense normal (Strava/Komoot,
// 5-15 m d'espacement), déclencher sur les cas typiques signalés.
export function looksOffTrail(track, distanceKm) {
  if (!track || track.length < 3 || !(distanceKm > 0)) return null;

  const avgSepM = (distanceKm * 1000) / (track.length - 1);
  if (avgSepM > 150) return { reason: `points espacés de ${Math.round(avgSepM)} m en moyenne` };

  const cumKm = [0];
  for (let i = 1; i < track.length; i++) cumKm.push(cumKm[i - 1] + haversineKm(track[i - 1], track[i]));

  let straightWindows = 0, totalWindows = 0, j = 0;
  for (let i = 0; i < track.length; i++) {
    while (cumKm[i] - cumKm[j] > 1) j++;
    const along = cumKm[i] - cumKm[j];
    if (along < 0.5) continue;
    totalWindows++;
    const straight = haversineKm(track[j], track[i]);
    if (straight / along > 0.97) straightWindows++;
  }
  if (totalWindows > 0 && straightWindows / totalWindows > 0.6) {
    return { reason: "tracé anormalement rectiligne" };
  }
  return null;
}

// Sous-échantillonne le tracé pour BRouter : espacés d'au moins `targetSepKm`, sinon
// chaque point du GPX deviendrait un point de passage forcé — ça annulerait tout
// recalage (BRouter router serait contraint de repasser exactement par chaque point).
export function sampleForBrouter(track, targetSepKm = 0.25) {
  const out = [track[0]];
  for (let i = 1; i < track.length; i++) {
    if (haversineKm(out[out.length - 1], track[i]) >= targetSepKm) out.push(track[i]);
  }
  const last = track[track.length - 1];
  if (haversineKm(out[out.length - 1], last) > 0) out.push(last);
  // Filet : garantit MIN_SEP_KM même si `targetSepKm` est trop bas pour un tracé très dense.
  return out.filter((p, i) => i === 0 || haversineKm(p, out[i - 1]) > MIN_SEP_KM);
}

// { before: rawTrail, after: résultat brouterRoute } — avant/après pour l'aperçu.
export async function previewSnap(rawTrail) {
  const waypoints = sampleForBrouter(rawTrail.track);
  if (waypoints.length < 2) throw new Error("tracé trop court pour un recalage");
  const after = await brouterRoute(waypoints, { profile: "hiking-mountain" });
  return { before: rawTrail, after };
}

// Résout { mode: "raw" } | { mode: "snapped", routed } | null (annulé). Deux temps dans la même
// boîte : le choix, puis l'aperçu du tracé recalé.
export function openImportChoice(rawTrail) {
  const suspect = looksOffTrail(rawTrail.track, rawTrail.distance);
  let previewMap = null;
  return askModal({
    title: rawTrail.name,
    body: `
      <div class="modal-section" id="import-step1">
        <button type="button" class="row import-option active" data-mode="raw" aria-pressed="true">
          <span class="row-main">Garder le tracé du fichier</span>
        </button>
        <button type="button" class="row import-option" data-mode="snap" aria-pressed="false">
          <span class="row-main">Recaler sur les sentiers${suspect ? `<span class="row-sub">Tracé douteux : ${suspect.reason}</span>` : ""}</span>
        </button>
      </div>
      <div class="modal-section hidden" id="import-step2">
        <div class="import-map" id="import-preview-map"></div>
        <p class="muted" id="import-delta">Calcul du recalage…</p>
      </div>`,
    foot: `
      <button type="button" class="btn" id="import-back">Annuler</button>
      <button type="button" class="btn btn-primary" id="import-go">Importer</button>`,
    wire(el, done) {
      const $ = (sel) => el.querySelector(sel);
      let mode = "raw", step = 1, routed = null;
      let asked = 0; // « Retour » pendant un recalage : la réponse en retard est ignorée

      function showStep(n) {
        step = n;
        $("#import-step1").classList.toggle("hidden", n !== 1);
        $("#import-step2").classList.toggle("hidden", n !== 2);
        $("#import-back").textContent = n === 1 ? "Annuler" : "Retour";
        $("#import-go").disabled = n === 2 && !routed;
        if (n === 1) { previewMap?.remove(); previewMap = null; }
      }

      el.querySelectorAll(".import-option").forEach((b) => b.addEventListener("click", () => {
        mode = b.dataset.mode;
        el.querySelectorAll(".import-option").forEach((x) => {
          x.classList.toggle("active", x === b);
          x.setAttribute("aria-pressed", String(x === b));
        });
      }));

      $("#import-back").addEventListener("click", () => (step === 1 ? done(null) : showStep(1)));
      $("#import-go").addEventListener("click", async () => {
        if (step === 2) { done({ mode: "snapped", routed }); return; }
        if (mode === "raw") { done({ mode: "raw" }); return; }
        routed = null;
        showStep(2);
        const mine = ++asked;
        const late = () => mine !== asked || step !== 2 || !el.isConnected;
        try {
          const { before, after } = await previewSnap(rawTrail);
          if (late()) return;
          routed = after;
          const m = (previewMap = createFicheMap("import-preview-map", { inert: true, view: trackView(before.track, 24) }));
          m.once("style.load", () => {
            drawTrackOn(m, before.track, { color: "#7a7a82", weight: 3.5 });
            drawTrackOn(m, after.track, { color: TRACK_COLOR, weight: 3.5 });
          });
          $("#import-delta").textContent = `${fmtKm(before.distance)} km → ${fmtKm(after.distance)} km` +
            (after.ascend != null ? ` · ${fmtM(after.ascend)} D+` : "");
          $("#import-go").disabled = false;
        } catch (err) {
          if (late()) return;
          toast(`Recalage impossible : ${err.message}`, { type: "error" });
          showStep(1);
        }
      });
    },
  }).finally(() => { previewMap?.remove(); });
}
