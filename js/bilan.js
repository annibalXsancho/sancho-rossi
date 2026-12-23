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
import { createFicheMap, drawTrackOn, TRACK_COLOR } from "./map.js";
import { fmtDuration } from "./metrics.js";
import { selfBack } from "./detail.js";
import { toast } from "./toast.js";

const PHOTO_MAX = 1600;
const FEELINGS = ["Très dur", "Dur", "Correct", "Bien", "Excellent"];

let panel = null;
let oid = null;
let miniMap = null;
let urls = [];
let noteTimer = null;

const $ = (s) => panel.querySelector(s);
const fr = (v, digits = 0) => v.toLocaleString("fr-FR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const dur = (ms) => (ms == null ? "—" : fmtDuration(ms / 3600000));
const nameOf = (o) => o.plan?.name || state.imported.find((t) => t.id === o.trailId)?.name || "Sortie";
const dayLabel = (o) => {
  const d = o.depart ? new Date(o.depart) : new Date(`${o.date}T00:00`);
  return isNaN(d) ? "" : d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
};

export const isBilanOpen = () => !!panel && !panel.classList.contains("hidden");
export const getBilanId = () => (isBilanOpen() ? oid : null);

export function closeBilan(fromPopstate = false) {
  if (!isBilanOpen()) return;
  commitNote();
  panel.classList.add("hidden");
  freeResources();
  oid = null;
  if (!fromPopstate && history.state?.srBilan) selfBack();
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
    toast("Sortie en cours, peut-être sur un autre appareil : terminez-la là-bas.", { type: "info" });
    return;
  }
  if (!isDone(o)) o = finishOuting(id, traceStats(points), points.at(-1)?.t || o.depart);
  const stats = points.length ? traceStats(points) : o.stats;

  freeResources();
  oid = id;
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "bilan-panel";
    panel.className = "detail-panel";
    document.body.appendChild(panel);
  }
  const d = durations(o);
  const km = stats?.km;
  const delta = d.deltaMs == null ? "—" : `${d.deltaMs < 0 ? "−" : "+"}${dur(Math.abs(d.deltaMs))}`;
  const stat = (value, label, sub = "") =>
    `<div class="fiche-stat"><span>${value}</span><label>${label}</label>${sub ? `<small>${sub}</small>` : ""}</div>`;
  const note = !points.length
    ? (stats?.points ? "La trace est restée sur l'appareil qui a enregistré la sortie." : "Aucune trace enregistrée pour cette sortie.")
    : stats.gaps
      ? `${stats.gaps} interruption${stats.gaps > 1 ? "s" : ""} (écran éteint ou pause) : ces passages ne sont ni dessinés ni comptés.`
      : "";

  panel.innerHTML = `
    <div class="detail-page">
      <div class="detail-topbar">
        <button type="button" class="icon-btn" id="bl-back" aria-label="Retour">${icon("back")}</button>
        <span class="dp-name">${esc(dayLabel(o))}</span>
      </div>
      <h1 class="dp-title">Bilan</h1>
      <p class="fiche-sub">${esc(nameOf(o))}</p>
      <div class="bl-map" id="bl-map"></div>
      <div class="bl-legend">
        <span><i style="background:${TRACK_COLOR}"></i>Prévu</span>
        <span><i style="background:${REC_COLOR}"></i>Parcouru</span>
      </div>
      <div class="bl-stats">
        ${stat(km != null ? `${fr(km, 1)} km` : "—", "parcourus", o.plan?.distance ? `prévu ${fr(o.plan.distance, 1)} km` : "")}
        ${stat(dur(d.totalMs), "durée totale", d.plannedMs ? `prévu ${dur(d.plannedMs)}` : "")}
        ${stat(dur(stats?.movingMs), "en mouvement")}
        ${stat(stats?.gain != null ? `${fr(stats.gain)} m` : "—", "D+ (GPS)", o.plan?.gain != null ? `prévu ${fr(Math.round(o.plan.gain))} m` : "")}
        ${stat(stats?.loss != null ? `${fr(stats.loss)} m` : "—", "D− (GPS)")}
        ${stat(delta, "écart à la durée prévue")}
      </div>
      ${note ? `<p class="bl-hint">${note}</p>` : ""}

      <h2 class="bl-head">Ressenti</h2>
      <div class="bl-feel" role="group" aria-label="Ressenti">
        ${FEELINGS.map((f, i) => `<button type="button" class="chip${o.ressenti === i + 1 ? " active" : ""}" data-feel="${i + 1}" aria-pressed="${o.ressenti === i + 1}">${f}</button>`).join("")}
      </div>

      <h2 class="bl-head">Notes</h2>
      <textarea id="bl-note" class="notes-area" rows="4" placeholder="Conditions, eau, passages délicats…">${esc(o.bilanNote || "")}</textarea>

      <h2 class="bl-head">Photos</h2>
      <div class="bl-photos" id="bl-photos"></div>
      <label class="btn bl-add">${icon("camera")}<span>Ajouter des photos</span>
        <input type="file" id="bl-file" accept="image/*" multiple hidden />
      </label>
      <p class="bl-hint">La trace et les photos restent sur cet appareil.</p>

      <div class="bl-actions">
        <button type="button" class="btn" id="bl-gpx" ${points.length ? "" : "disabled"}>${icon("download")}<span>Exporter la trace (GPX)</span></button>
        <button type="button" class="btn btn-ghost" id="bl-delete">Supprimer la sortie</button>
      </div>
      <div class="fiche-cta"><button type="button" class="btn btn-primary" id="bl-done">Terminé</button></div>
    </div>`;
  panel.classList.remove("hidden");
  if (!restore) panel.scrollTop = 0;
  if (!(restore && history.state?.srBilan)) history.pushState({ srBilan: true }, "");

  $("#bl-back").addEventListener("click", () => closeBilan());
  $("#bl-done").addEventListener("click", () => closeBilan());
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
  const m = (miniMap = createFicheMap("bl-map", { attribution: true, layer: "topo" }));
  m.on("load", () => {
    if (miniMap !== m) return;
    const lines = [];
    if (planned.length) lines.push(drawTrackOn(m, planned));
    if (walked.length) lines.push(drawTrackOn(m, walked, { color: REC_COLOR, weight: 4 }));
    const bounds = lines[0].getBounds();
    if (lines[1]) bounds.extend(lines[1].getBounds());
    m.fitBounds(bounds, { padding: 32, animate: false });
  });
}

async function paintPhotos(id) {
  const photos = await loadPhotos(id).catch(() => []);
  if (oid !== id) return;
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls = [];
  const host = $("#bl-photos");
  host.innerHTML = photos.sort((a, b) => a.ts - b.ts).map((p) => {
    const url = URL.createObjectURL(p.blob);
    urls.push(url);
    return `<figure><a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="Photo de la sortie" /></a>
      <button type="button" data-photo="${esc(p.id)}" aria-label="Supprimer la photo">${icon("trash")}</button></figure>`;
  }).join("");
  host.querySelectorAll("[data-photo]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Supprimer cette photo ?")) return;
    await delPhoto(id, b.dataset.photo);
    paintPhotos(id);
  }));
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
  if (!past.length) { host.innerHTML = emptyState("route", "Vos sorties terminées apparaîtront ici."); return; }
  host.innerHTML = past.map((o) => {
    const meta = [
      isDone(o) ? "" : "Non terminée",
      o.stats?.points ? `${fr(o.stats.km, 1)} km` : "sans trace",
      o.retour && o.depart ? dur(o.retour - o.depart) : "",
    ].filter(Boolean).join(" · ");
    return `<button type="button" class="past-item" data-outing="${esc(o.id)}">
      <span class="past-main"><span class="past-date">${esc(dayLabel(o))}</span><span class="past-name">${esc(nameOf(o))}</span><span class="past-meta">${esc(meta)}</span></span>
    </button>`;
  }).join("");
  host.querySelectorAll("[data-outing]").forEach((b) => b.addEventListener("click", () => openBilan(b.dataset.outing)));
}
