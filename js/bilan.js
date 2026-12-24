// Sancho Rossi — bilan d'une sortie terminée (carte prévu / parcouru, chiffres, notes, photos)
// et liste des sorties passées de « Mes randos ».
import { icon, emptyState } from "./icons.js";
import { esc } from "./escape.js";
import { state } from "./state.js";
import { getOuting, saveOuting, deleteOuting, finishOuting } from "./outings.js";
import { isDone, stateOf, durations, fitSize } from "./sortie.js";
import { segmentsOf, traceStats } from "./rectrace.js";
import { loadPoints, loadPhotos, putPhoto, delPhoto } from "./recstore.js";
import { toLatLngs, REC_COLOR } from "./recorder.js";
import { buildRecordedGPX } from "./gpx.js";
import { createFicheMap, trackView, drawTrackOn, TRACK_COLOR } from "./map.js";
import { fmtDuration, fmtKm, fmtM } from "./metrics.js";
import { isPhone } from "./sheet.js";
import { openOverlay, closeOverlay } from "./overlay.js";
import { openViewer } from "./viewer.js";
import { toast } from "./toast.js";

const PHOTO_MAX = 1600;
const FEELINGS = ["Très dur", "Dur", "Correct", "Bien", "Excellent"];

let panel = null;
let oid = null;
let miniMap = null;
let urls = [];
let noteTimer = null;

const $ = (s) => panel.querySelector(s);
const dur = (ms) => (ms == null ? "—" : fmtDuration(ms / 3600000));
const nameOf = (o) => o.plan?.name || state.imported.find((t) => t.id === o.trailId)?.name || "Sortie";
const dayLabel = (o) => {
  const d = o.depart ? new Date(o.depart) : new Date(`${o.date}T00:00`);
  return isNaN(d) ? "" : d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
};

export const isBilanOpen = () => !!panel && !panel.classList.contains("hidden");
export const getBilanId = () => (isBilanOpen() ? oid : null);

export function closeBilan() {
  if (!isBilanOpen()) return;
  commitNote();
  panel.classList.add("hidden");
  freeResources();
  oid = null;
  closeOverlay("bilan");
  renderPastOutings();
}

function freeResources() {
  miniMap?.remove();
  miniMap = null;
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls = [];
}

export async function openBilan(id, { restore = false } = {}) {
  let o = getOuting(id);
  if (!o) return;
  const points = await loadPoints(id).catch(() => []);
  // Jamais terminée (appli tuée, session périmée) : elle finit à son dernier point connu.
  // Sans trace ici et partie récemment : elle se déroule peut-être sur un autre appareil (synchro).
  if (!isDone(o) && !points.length && Date.now() - o.depart < 48 * 3600000) {
    toast("Sortie en cours sur un autre appareil : à terminer là-bas.", { type: "info" });
    return;
  }
  if (!isDone(o)) o = finishOuting(id, traceStats(points), points.at(-1)?.t || o.depart);
  const stats = points.length ? traceStats(points) : o.stats;

  freeResources();
  oid = id;
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "bilan-panel";
    panel.className = "screen detail-panel";
    document.body.appendChild(panel);
  }
  const d = durations(o);
  // Prévu et parcouru côte à côte : l'écart se lit sans calcul.
  const line = (label, planned, walked) => (planned || walked
    ? `<tr><th scope="row">${label}</th><td>${planned || "—"}</td><td>${walked || "—"}</td></tr>` : "");
  const km = (v) => (v != null ? `${fmtKm(v)} km` : "");
  const m = (v) => (v != null ? fmtM(v) : "");
  const note = !points.length
    ? (stats?.points ? "Trace sur l'autre appareil." : "Aucune trace.")
    : stats.gaps ? `${stats.gaps} interruption${stats.gaps > 1 ? "s" : ""} non comptée${stats.gaps > 1 ? "s" : ""}` : "";

  panel.innerHTML = `
    <div class="detail-page">
      <div class="detail-topbar">
        <button type="button" class="icon-btn glass" id="bl-back" aria-label="Retour">${icon("back")}</button>
      </div>
      <div class="bl-map" id="bl-map"></div>
      <h1 class="detail-title">${esc(nameOf(o))}</h1>
      <p class="fiche-sub">${esc(dayLabel(o))}</p>
      <table class="compare">
        <thead><tr><td></td>
          <th scope="col"><i style="background:${TRACK_COLOR}"></i>Prévu</th>
          <th scope="col"><i class="is-walked" style="background:${REC_COLOR}"></i>Parcouru</th></tr></thead>
        <tbody>
          ${line("Distance", km(o.plan?.distance), km(stats?.km))}
          ${line("Durée", d.plannedMs ? dur(d.plannedMs) : "", d.totalMs != null ? dur(d.totalMs) : "")}
          ${line("En marche", "", stats?.movingMs != null ? dur(stats.movingMs) : "")}
          ${line("Montée", m(o.plan?.gain), m(stats?.gain))}
          ${line("Descente", "", m(stats?.loss))}
        </tbody>
      </table>
      ${note ? `<p class="muted">${note}</p>` : ""}

      <h2 class="section-title">Ressenti</h2>
      <div class="segment bl-feel" role="group" aria-label="Ressenti">
        ${FEELINGS.map((f, i) => `<button type="button" class="${o.ressenti === i + 1 ? "active" : ""}" data-feel="${i + 1}" aria-pressed="${o.ressenti === i + 1}">${f}</button>`).join("")}
      </div>

      <h2 class="section-title">Notes</h2>
      <textarea id="bl-note" rows="4" placeholder="Notes…" aria-label="Notes">${esc(o.bilanNote || "")}</textarea>

      <h2 class="section-title">Photos</h2>
      <div class="media-grid" id="bl-photos"></div>
      <input type="file" id="bl-file" accept="image/*" multiple hidden />

      <div class="actions">
        <button type="button" class="btn" id="bl-delete">Supprimer</button>
        <button type="button" class="btn" id="bl-gpx" ${points.length ? "" : "disabled"}>Exporter GPX</button>
      </div>
      <div class="fiche-cta"><button type="button" class="btn btn-primary" id="bl-done">Terminé</button></div>
    </div>`;
  panel.classList.remove("hidden");
  if (!restore) panel.scrollTop = 0;
  openOverlay("bilan", closeBilan);

  $("#bl-back").addEventListener("click", closeBilan);
  $("#bl-done").addEventListener("click", closeBilan);
  $(".bl-feel").addEventListener("click", (e) => {
    const b = e.target.closest("[data-feel]");
    if (!b) return;
    const value = b.classList.contains("active") ? null : +b.dataset.feel;
    panel.querySelectorAll("[data-feel]").forEach((c) => {
      const on = +c.dataset.feel === value;
      c.classList.toggle("active", on);
      c.setAttribute("aria-pressed", String(on));
    });
    saveOuting({ id: oid, ressenti: value });
  });
  $("#bl-note").addEventListener("input", () => {
    clearTimeout(noteTimer);
    noteTimer = setTimeout(commitNote, 600);
  });
  $("#bl-file").addEventListener("change", (e) => addPhotos(id, [...e.target.files]).then(() => (e.target.value = "")));
  $("#bl-gpx").addEventListener("click", () => exportGpx(o, points));
  $("#bl-delete").addEventListener("click", () => {
    if (!confirm("Supprimer cette sortie, sa trace et ses photos ?")) return;
    deleteOuting(id);
    closeBilan();
  });
  drawMap(o, points);
  paintPhotos(id);
}

function commitNote() {
  clearTimeout(noteTimer);
  const input = panel?.querySelector("#bl-note");
  const o = getOuting(oid);
  if (input && o && input.value.trim() !== (o.bilanNote || "")) saveOuting({ id: oid, bilanNote: input.value.trim() });
}

function drawMap(o, points) {
  const walked = toLatLngs(points);
  const planned = o.track || [];
  if (!planned.length && !walked.length) { $("#bl-map").remove(); return; }
  // Au téléphone, la carte passe sous la barre du haut et s'efface vers le bas : le tracé reste entre les deux.
  const pad = isPhone() ? { top: 76, bottom: 84, left: 32, right: 32 } : 32;
  const m = (miniMap = createFicheMap("bl-map", { attribution: true, view: trackView([...planned, ...walked], pad) }));
  m.once("style.load", () => {
    if (miniMap !== m) return;
    if (planned.length) drawTrackOn(m, planned);
    if (walked.length) drawTrackOn(m, walked, { color: REC_COLOR, weight: 4 });
  });
}

async function paintPhotos(id) {
  const photos = await loadPhotos(id).catch(() => []);
  if (oid !== id) return;
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls = [];
  const host = $("#bl-photos");
  host.innerHTML = photos.sort((a, b) => a.ts - b.ts).map((p, i) => {
    urls.push(URL.createObjectURL(p.blob));
    return `<button type="button" class="media-thumb" data-photo="${esc(p.id)}" aria-label="Photo ${i + 1}"><img src="${urls[i]}" alt=""></button>`;
  }).join("") + `<button type="button" class="media-thumb media-add" id="bl-add">${icon("camera")}<span>Ajouter</span></button>`;
  $("#bl-add").addEventListener("click", () => $("#bl-file").click());
  host.querySelectorAll("[data-photo]").forEach((b, i) => b.addEventListener("click", () => openViewer({
    url: URL.createObjectURL(photos[i].blob), // la visionneuse libère son adresse en se fermant
    onDelete: () => delPhoto(id, b.dataset.photo).then(() => paintPhotos(id)),
  })));
}

async function shrink(file) {
  const img = await createImageBitmap(file, { imageOrientation: "from-image" });
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = fitSize(img.width, img.height, PHOTO_MAX);
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("conversion impossible"))), "image/jpeg", 0.82));
}

async function addPhotos(id, files) {
  for (const [i, file] of files.entries()) {
    try {
      const ts = Date.now() + i;
      await putPhoto({ oid: id, id: `p-${ts.toString(36)}`, ts, blob: await shrink(file) });
    } catch (err) {
      console.warn("Photo non ajoutée :", err);
      toast("Photo non ajoutée : format illisible ou stockage plein.", { type: "error" });
    }
  }
  paintPhotos(id);
}

function exportGpx(o, points) {
  const blob = new Blob([buildRecordedGPX(nameOf(o), segmentsOf(points))], { type: "application/gpx+xml" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `trace-${o.date || "sortie"}-${nameOf(o).replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 40)}.gpx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- « Mes randos » : sorties passées ----------
export function renderPastOutings() {
  const host = document.getElementById("past-outings");
  if (!host) return;
  let active = null;
  try { active = JSON.parse(localStorage.getItem("sr-nav") || "null")?.outingId; } catch {}
  const past = state.outings
    .filter((o) => isDone(o) || (stateOf(o) === "en-cours" && o.id !== active))
    .sort((a, b) => (b.depart || 0) - (a.depart || 0));
  if (!past.length) { host.innerHTML = emptyState("route", "Aucune sortie terminée."); return; }
  host.innerHTML = past.map((o) => {
    const meta = [
      isDone(o) ? "" : "Non terminée",
      dayLabel(o),
      o.stats?.points ? `${fmtKm(o.stats.km)} km` : "sans trace",
      o.retour && o.depart ? dur(o.retour - o.depart) : "",
    ].filter(Boolean).join(" · ");
    return `<button type="button" class="row past-item" data-outing="${esc(o.id)}">
      <span class="row-main">${esc(nameOf(o))}<span class="row-sub">${esc(meta)}</span></span>
    </button>`;
  }).join("");
  host.querySelectorAll("[data-outing]").forEach((b) => b.addEventListener("click", () => openBilan(b.dataset.outing)));
}
