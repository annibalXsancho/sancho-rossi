// Sancho Rossi — photos placées sur la carte et plans d'un itinéraire, réduits avant
// l'enregistrement (store IndexedDB « meta », clés `media:`). Coffre et sauvegarde : files.js.
import { idbGet, idbGetAllKeys, putMeta } from "./storage.js";
import { readExif, noGpsReason } from "./exif.js";
import { PHOTO, PLAN, pathOf, prepareImage } from "./files.js";
import { dropFile } from "./syncfiles.js";
import { scheduleSync } from "./sync.js";
import { openViewer, initViewer } from "./viewer.js";
import { openOverlay, closeOverlay } from "./overlay.js";
import { map, domMarker, makeIcon, markerGroup } from "./map.js";
import { switchTab } from "./ui.js";
import { planner } from "./planner.js";
import { esc } from "./escape.js";
import { icon, emptyState } from "./icons.js";
import { toast } from "./toast.js";

const PHOTO_PX = 1600;
const PLAN_PX = 3200; // un plan se lit zoomé

const $ = (id) => document.getElementById(id);
const markers = markerGroup();
const thumbs = new Map(); // clé → URL d'objet de la vignette

async function list(prefix) {
  const keys = (await idbGetAllKeys("meta")).filter((k) => String(k).startsWith(prefix));
  const rows = await Promise.all(keys.map(async (key) => ({ key, ...(await idbGet("meta", key)) })));
  return rows.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
}

function thumbUrl(row) {
  if (!thumbs.has(row.key)) thumbs.set(row.key, URL.createObjectURL(row.thumb));
  return thumbs.get(row.key);
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function save(key, record) {
  try {
    await putMeta(key, record);
    scheduleSync();
    return true;
  } catch {
    toast("Image non enregistrée : stockage plein ou indisponible.", { type: "error" });
    return false;
  }
}

function fmtDate(iso) {
  if (!iso) return "Date inconnue";
  return new Date(iso).toLocaleString("fr-FR", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

async function showPhoto(key) {
  const p = await idbGet("meta", key);
  if (!p) return;
  openViewer({
    key, url: URL.createObjectURL(p.blob), caption: fmtDate(p.date),
    onDelete: () => dropFile(pathOf(key)).then(renderPhotos),
  });
}

async function showPlan(key) {
  const p = await idbGet("meta", key);
  if (!p) return;
  openViewer({
    key, url: URL.createObjectURL(p.blob), caption: p.name,
    onDelete: () => dropFile(pathOf(key)).then(() => fillPlans()),
  });
}

/** Rouvre l'image affichée avant un rafraîchissement. */
export const openMedia = (key) => (String(key).startsWith(PLAN) ? showPlan(key) : showPhoto(key));

async function renderPhotos() {
  const photos = await list(PHOTO);
  markers.clear();
  for (const p of photos) {
    const el = makeIcon("photo-marker", `<img src="${thumbUrl(p)}" alt="Photo">`, 40);
    el.addEventListener("click", (e) => { e.stopPropagation(); showPhoto(p.key); });
    markers.add(domMarker(p.lat, p.lon, { element: el }));
  }
  markers.addTo();
  $("media-photos").innerHTML = photos.length
    ? `<div class="media-grid">${photos.map((p) =>
        `<button type="button" class="media-thumb" data-photo="${esc(p.key)}" aria-label="${esc(fmtDate(p.date))}"><img src="${thumbUrl(p)}" alt=""></button>`).join("")}</div>`
    : emptyState("camera", "Aucune photo géolocalisée.");
}

// ---------- Photo sans position : expliquer, puis placer à la main ----------
function askPlacement(info, record) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(record.thumb);
    $("nogps-img").src = url;
    $("nogps-reason").textContent = noGpsReason(info);
    $("nogps").classList.remove("hidden");
    let choice = false;
    openOverlay("nogps", () => {
      $("nogps").classList.add("hidden");
      URL.revokeObjectURL(url);
      $("nogps-place").onclick = $("nogps-skip").onclick = null;
      // Après le retour d'historique : le placement peut alors poser sa propre entrée.
      setTimeout(() => resolve(choice), 60);
    });
    $("nogps-place").onclick = () => { choice = true; closeOverlay("nogps"); };
    $("nogps-skip").onclick = () => closeOverlay("nogps");
  });
}

function pickOnMap() {
  return new Promise((resolve) => {
    switchTab("carte");
    let point = null;
    const onClick = (e) => { point = e.lngLat; closeOverlay("place"); };
    $("place-banner").classList.remove("hidden");
    openOverlay("place", () => {
      $("place-banner").classList.add("hidden");
      map.off("click", onClick);
      setTimeout(() => resolve(point), 60);
    });
    map.on("click", onClick);
    $("place-cancel").onclick = () => closeOverlay("place");
  });
}

async function importPhotos(files) {
  let added = 0, unreadable = 0;
  const lost = [];
  for (const file of files) {
    try {
      const info = readExif(await file.slice(0, 256 * 1024).arrayBuffer());
      const record = { ...(await prepareImage(file, PHOTO_PX)), date: info.date };
      if (info.gps) added += await save(PHOTO + newId(), { ...record, ...info.gps });
      else lost.push({ info, record });
    } catch {
      unreadable++;
    }
  }
  if (added) await renderPhotos();
  if (unreadable) toast(`${unreadable} fichier${unreadable > 1 ? "s" : ""} illisible${unreadable > 1 ? "s" : ""} par ce navigateur.`, { type: "error" });
  for (const { info, record } of lost) {
    if (!(await askPlacement(info, record))) continue;
    if (planner.active) { toast("Import impossible : planificateur ouvert.", { type: "info" }); return; }
    const at = await pickOnMap();
    if (at && (await save(PHOTO + newId(), { ...record, lat: at.lat, lon: at.lng, alt: null }))) {
      added++;
      await renderPhotos();
    }
  }
  // À la fin seulement : un message pendant les questions couvrirait leurs boutons.
  if (added) toast(`${added} photo${added > 1 ? "s" : ""} placée${added > 1 ? "s" : ""} sur la carte.`, { type: "success" });
}

// ---------- Plans d'un itinéraire ----------
export const planSectionHtml = (t) => `
  <h3 class="section-title">Plans et cartes</h3>
  <div class="media-grid" id="detail-plans" data-trail="${esc(t.id)}"></div>
  <input type="file" id="plan-image-input" accept="image/*" multiple hidden />`;

async function fillPlans() {
  const box = $("detail-plans");
  if (!box) return;
  const trailId = box.dataset.trail;
  const plans = await list(`${PLAN}${trailId}:`);
  if ($("detail-plans") !== box) return; // une autre fiche s'est ouverte entre-temps
  box.innerHTML = plans.map((p) =>
    `<button type="button" class="media-thumb" data-plan="${esc(p.key)}" aria-label="${esc(p.name)}"><img src="${thumbUrl(p)}" alt=""></button>`).join("") +
    `<button type="button" class="media-thumb media-add" id="plan-image-add">${icon("upload")}<span>Ajouter</span></button>`;
}

export function bindPlanSection() {
  const input = $("plan-image-input");
  const box = $("detail-plans");
  if (!box) return;
  box.addEventListener("click", (e) => {
    if (e.target.closest("#plan-image-add")) input.click();
    const plan = e.target.closest("[data-plan]");
    if (plan) showPlan(plan.dataset.plan);
  });
  input.addEventListener("change", async () => {
    for (const file of input.files) {
      try {
        await save(`${PLAN}${box.dataset.trail}:${newId()}`,
          { ...(await prepareImage(file, PLAN_PX)), name: file.name, date: new Date().toISOString() });
      } catch {
        toast(`${file.name} : image illisible par ce navigateur.`, { type: "error" });
      }
    }
    input.value = "";
    fillPlans();
  });
  fillPlans().catch(() => {});
}

export function initMedia() {
  initViewer();
  const input = $("photo-input");
  $("btn-import-photos").addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const files = [...input.files];
    input.value = "";
    await importPhotos(files);
  });
  $("media-photos").addEventListener("click", (e) => {
    const thumb = e.target.closest("[data-photo]");
    if (thumb) showPhoto(thumb.dataset.photo);
  });
  renderPhotos().catch((err) => console.warn("Photos :", err));
  // Images reçues du coffre ou d'une sauvegarde, ou supprimées depuis un autre appareil.
  window.addEventListener("sr-files-changed", ({ detail }) => {
    if (detail.some((path) => path.startsWith("photos/"))) renderPhotos();
    if (detail.some((path) => path.startsWith("plans/"))) fillPlans();
  });
}

/** Plans d'un itinéraire supprimé : ils partent avec lui. */
export async function dropPlans(trailId) {
  for (const { key } of await list(`${PLAN}${trailId}:`)) await dropFile(pathOf(key));
}
