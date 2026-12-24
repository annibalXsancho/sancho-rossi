// Sancho Rossi — générateur de boucles à la demande (rando clef en main)
// Départ = ancre de l'utilisateur (village / route / là où est laissée la moto) et
// point SUR la boucle, jamais le centre : la boucle S'OUVRE dans une direction puis
// revient au départ (pas d'encerclement ni d'aller-retour radial). Le tour suit les sentiers
// (routing.js, calcul sur l'appareil) : on essaie plusieurs DIRECTIONS et on garde celle qui
// repasse le moins sur ses pas en visant la distance.
import { haversineKm, trackDistanceKm, state } from "./state.js";
import { map, addMarker, drawTrack, domMarker, makeIcon, fitBoundsL, circlePolygon } from "./map.js";
import { renderAll, selectTrail } from "./trails.js";
import { closeDetail } from "./detail.js";
import { saveTraces } from "./storage.js";
import { trailRoute, preload } from "./routing.js";
import { elevationsAlong } from "./dem.js";
import { computeGain, computeLoss, hikeHours, fmtDuration } from "./metrics.js";
import { toast } from "./toast.js";
import { openOverlay, closeOverlay } from "./overlay.js";

const DIRECTIONS = 8;  // sorties essayées autour du départ
const ADJUSTMENTS = 3; // reprises pour tomber sur la distance demandée

const loops = {
  active: false,
  start: null,        // { lat, lon } — l'ancre exacte, jamais déplacée
  targetKm: 12,
  baseAngle: 0,       // orientation de l'anneau (tournée par « Autre proposition »)
  busy: false,
  run: 0,             // numéro du calcul en cours : fermé entre-temps, son résultat est ignoré
  routed: null,       // dernière boucle retenue { track, eles, distance, retrace }
  trackLine: null,    // poignée du tracé de la boucle (map.js)
  startMarker: null,
};

// ---------- Géométrie de la boucle ----------
function offsetKm(lat, lon, rKm, angleRad) {
  const dLat = (rKm / 111.32) * Math.cos(angleRad);
  const dLon = (rKm / (111.32 * Math.cos((lat * Math.PI) / 180))) * Math.sin(angleRad);
  return [lat + dLat, lon + dLon];
}

// Le départ est un point SUR la boucle, pas le centre. On place le centre de l'anneau à
// une distance rKm dans la direction `heading` : le départ tombe alors sur le bord proche
// du cercle. On répartit n waypoints sur le RESTE du cercle (créneau du départ laissé
// libre) → la route départ→w1→…→wn→départ trace le tour en s'éloignant dans `heading`
// puis revient, sans rayon aller-retour. Changer `heading` = boucle dans une autre direction.
function loopWaypoints(start, rKm, n, heading) {
  const [cLat, cLon] = offsetKm(start.lat, start.lon, rKm, heading);
  const back = heading + Math.PI; // relèvement centre → départ
  const step = (2 * Math.PI) / (n + 1); // n waypoints + le créneau libre du départ
  const pts = [];
  for (let i = 1; i <= n; i++) {
    const ang = back + i * step;
    const jitter = 0.9 + 0.2 * (0.5 + 0.5 * Math.sin(i * 2.4 + heading));
    pts.push(offsetKm(cLat, cLon, rKm * jitter, ang));
  }
  return pts;
}

// ---------- Le tour, par les sentiers ----------
// Un point de l'anneau tombe souvent au fond d'une impasse : l'aller-retour pour l'atteindre
// n'apporte rien, on le coupe.
function withoutSpurs(track) {
  const out = [];
  for (const p of track) {
    const back = out[out.length - 2];
    if (back && Math.abs(back[0] - p[0]) + Math.abs(back[1] - p[1]) < 5e-6) out.pop();
    else out.push(p);
  }
  return out;
}

async function loopThrough(points) {
  const { track: raw, distance, offKm } = await trailRoute(points, { local: true });
  if (offKm > 0.05 * distance) return null; // un bout sans sentier : pas une boucle à proposer
  const track = withoutSpurs(raw);
  return track.length < 4 ? null : { track, distance: trackDistanceKm(track), retrace: retraceFraction(track) };
}

// Fraction du tracé retracée : on ré-échantillonne à ~50 m (sinon la densité des
// points fausse la mesure), puis on compte les cellules ~55 m visitées deux fois.
// 0 = boucle propre, élevé = aller-retour.
function retraceFraction(track) {
  const kept = [];
  let acc = 0;
  for (let i = 0; i < track.length; i++) {
    if (i > 0) acc += haversineKm(track[i - 1], track[i]) * 1000;
    if (i === 0 || acc >= 50) { kept.push(track[i]); acc = 0; }
  }
  const cells = new Map();
  for (const p of kept) {
    const k = Math.round(p[0] / 0.0005) + "_" + Math.round(p[1] / 0.0007);
    cells.set(k, (cells.get(k) || 0) + 1);
  }
  let dup = 0;
  cells.forEach((v) => { if (v > 1) dup += v - 1; });
  return kept.length ? dup / kept.length : 0;
}

// Score d'une boucle : pénalise l'écart de distance ET le retour sur ses pas.
function score(routed, target) {
  return Math.abs(routed.distance - target) / target + routed.retrace * 1.6;
}

// Génère une boucle qui part du départ (l'ancre), fait ~la distance demandée et y revient :
// dans chaque direction, l'anneau est agrandi ou réduit jusqu'à la bonne longueur (en montagne
// les sentiers serpentent, le rapport varie d'un versant à l'autre), puis on garde le tour qui
// repasse le moins sur ses pas.
async function generateLoop() {
  const { start, targetKm: target } = loops;
  const n = target < 10 ? 4 : 5;
  const anchor = [start.lat, start.lon];
  const found = [];
  let failure = null;
  for (let d = 0; d < DIRECTIONS; d++) {
    const heading = loops.baseAngle + (d * 2 * Math.PI) / DIRECTIONS;
    let r = target / 8;
    for (let i = 0; i < ADJUSTMENTS; i++) {
      const loop = await loopThrough([anchor, ...loopWaypoints(start, r, n, heading), anchor])
        .catch((err) => { failure = err; return null; });
      if (!loop) break;
      found.push(loop);
      if (Math.abs(loop.distance - target) < 0.08 * target) break;
      r = Math.max(0.2, Math.min(r * (target / loop.distance), target / 2.5));
    }
    if (failure && !found.length) throw Object.assign(failure, { network: true });
  }
  if (!found.length) throw new Error("aucune boucle");

  const inTol = found.filter((c) => Math.abs(c.distance - target) / target <= 0.2);
  const best = (inTol.length ? inTol : found).sort((a, b) => score(a, target) - score(b, target))[0];
  return { ...best, eles: await elevationsAlong(best.track).catch(() => null) };
}

// ---------- Rendu carte ----------
const GHOST_SRC = "src-loopghost";
const GHOST_LYR = "lyr-loopghost";

function clearGhost() {
  if (map.getLayer(GHOST_LYR)) map.removeLayer(GHOST_LYR);
  if (map.getSource(GHOST_SRC)) map.removeSource(GHOST_SRC);
}

function drawStart() {
  loops.startMarker?.remove();
  if (!loops.start) return;
  const element = makeIcon("loop-start");
  element.title = "Départ";
  loops.startMarker = domMarker(loops.start.lat, loops.start.lon, { element }).addTo(map);
}

function drawGhost(on) {
  clearGhost();
  if (!on || !loops.start) return;
  // Anneau fantôme DÉCALÉ dans la direction de sortie : il effleure le départ et bombe
  // dans le sens où partira la boucle (aperçu de la forme réelle, plus un cercle centré).
  // `L.circle` (rayon en mètres) devient un polygone géodésique — `circle-radius` de
  // MapLibre serait en pixels et ne suivrait pas le zoom.
  const rKm = loops.targetKm / 6.28;
  const [cLat, cLon] = offsetKm(loops.start.lat, loops.start.lon, rKm, loops.baseAngle);
  map.addSource(GHOST_SRC, { type: "geojson", data: circlePolygon(cLat, cLon, rKm * 1000) });
  map.addLayer({
    id: GHOST_LYR, type: "line", source: GHOST_SRC,
    paint: { "line-color": "#1a1a1a", "line-width": 1.5, "line-opacity": 0.7, "line-dasharray": [4, 5] },
  });
}

function drawLoop(routed) {
  loops.trackLine?.remove();
  loops.trackLine = drawTrack(routed.track);
  drawStart();
  // Cadre la boucle à l'écart de la barre (à gauche sur desktop, en bas sur mobile),
  // pour qu'elle reste toujours visible. Padding Leaflet → {top,left,bottom,right}.
  const bar = document.getElementById("loops-bar");
  const mobile = window.innerWidth < 700;
  const padding = mobile
    ? { top: 60, left: 30, bottom: (bar?.offsetHeight || 0) + 30, right: 72 } // à droite, les boutons
    : { top: 40, left: (bar?.offsetWidth || 360) + 40, bottom: 50, right: 50 };
  fitBoundsL(loops.trackLine.getBounds(), { padding, maxZoom: 15 });
}

// ---------- UI ----------
function el(id) { return document.getElementById(id); }

function renderStartLabel() {
  const s = el("loops-start");
  s.textContent = loops.start
    ? `Départ : ${loops.start.lat.toFixed(4)}, ${loops.start.lon.toFixed(4)}`
    : "Départ : non défini";
  s.classList.toggle("muted", !loops.start);
}

function renderResult() {
  const box = el("loops-result");
  const r = loops.routed;
  if (!r) { box.classList.add("hidden"); return; }
  const gain = r.eles ? computeGain(r.eles) : null;
  const altMax = r.eles ? Math.round(Math.max(...r.eles)) : null;
  const dist = Math.round(r.distance * 10) / 10;
  const hours = hikeHours(dist, gain, r.eles ? computeLoss(r.eles) : null);
  const fr = (v) => v.toLocaleString("fr-FR");
  el("loops-metrics").innerHTML =
    `<div class="loops-metric big"><span>${fr(dist)}</span><label>km de marche</label></div>` +
    `<div class="loops-metric big"><span>${altMax != null ? fr(altMax) : "—"}</span><label>altitude max</label></div>` +
    `<div class="loops-metric"><span>${gain != null ? fr(gain) : "—"}</span><label>m D+ (indic.)</label></div>` +
    `<div class="loops-metric"><span>${fmtDuration(hours)}</span><label>durée estimée</label></div>`;
  box.classList.remove("hidden");
}

function setBusy(on, msg) {
  loops.busy = on;
  el("loops-generate").disabled = on;
  el("loops-generate").textContent = on ? "Calcul…" : "Générer";
  ["loops-another", "loops-save"].forEach((id) => { const b = el(id); if (b) b.disabled = on; });
  const status = el("loops-status");
  status.textContent = msg || "";
  status.classList.toggle("hidden", !msg);
}

async function runGeneration() {
  if (loops.busy) return;
  if (!loops.start) { toast("Départ non défini.", { type: "error" }); return; }
  const target = Number(el("loops-target").value);
  if (!(target >= 2)) { toast("Distance minimale : 2 km.", { type: "error" }); return; }
  loops.targetKm = target;
  const run = ++loops.run;
  setBusy(true);
  drawGhost(true);
  try {
    const routed = await generateLoop();
    if (run !== loops.run) return; // volet fermé pendant le calcul
    loops.routed = routed;
    drawGhost(false);
    drawLoop(routed);
    renderResult();
    const ratio = routed.distance / target;
    const notes = [];
    if (ratio < 0.8 || ratio > 1.2) notes.push(`distance ${routed.distance.toFixed(1)} km`);
    if (routed.retrace > 0.3) notes.push("allers-retours");
    setBusy(false, notes.length ? "Attention : " + notes.join(" · ") : "");
  } catch (e) {
    if (run !== loops.run) return;
    drawGhost(false);
    loops.routed = null;
    renderResult();
    setBusy(false, e.network ? "Sans réseau : boucle non calculée." : "Aucune boucle trouvée ici.");
  }
}

export function setStart(latlng) {
  loops.start = { lat: latlng.lat, lon: latlng.lng };
  loops.baseAngle = Math.random() * Math.PI * 2;
  loops.routed = null;
  loops.trackLine?.remove();
  loops.trackLine = null;
  drawStart();
  drawGhost(true);
  renderStartLabel();
  renderResult();
  preload([loops.start.lat, loops.start.lon]);
}

function saveLoop() {
  const r = loops.routed;
  if (!r) return;
  const gain = r.eles ? computeGain(r.eles) : null;
  const altMax = r.eles ? Math.round(Math.max(...r.eles)) : null;
  const dist = Math.round(r.distance * 10) / 10;
  const loss = r.eles ? computeLoss(r.eles) : null;
  const hours = hikeHours(dist, gain, loss);
  const track = r.track;
  const trail = {
    id: `boucle-${Date.now()}`,
    imported: true,
    custom: true,
    updatedAt: Date.now(), // S-V2-SYNC : réconciliation « dernier écrit gagne » par tracé
    eles: r.eles && r.eles.length === track.length ? r.eles.map((e) => Math.round(e)) : undefined,
    name: `Boucle ${dist} km — ${new Date().toLocaleDateString("fr-FR")}`,
    location: "Boucle générée",
    region: "Mes boucles",
    difficulty: "personnalisé",
    type: "boucle",
    days: null,
    bivouac: false,
    distance: dist,
    elevationGain: gain,
    elevationLoss: loss,
    altMax,
    duration: fmtDuration(hours),
    center: track[Math.floor(track.length / 2)],
    gradient: "linear-gradient(135deg, #3a3a40, #6a6a72)",
    description:
      `Boucle générée le ${new Date().toLocaleDateString("fr-FR")}, ${dist} km` +
      (gain != null ? ` · ${gain} m D+` : "") +
      `, suivant les sentiers.`,
    eau: "—",
    bivouacSpot: "—",
    periode: "—",
    track,
    segments: [track],
  };
  state.imported.unshift(trail);
  saveTraces(state.imported);
  addMarker(trail);
  exitLoops();
  renderAll();
  selectTrail(trail.id);
}

function enterLoops() {
  closeDetail();
  loops.active = true;
  document.body.classList.add("loops-active"); // masque les résultats : la carte reste visible
  el("loops-bar").classList.remove("hidden");
  el("sheet-loops").classList.add("active");
  openOverlay("boucle", exitLoops);
  renderStartLabel();
  renderResult();
  setBusy(false, "");
}

// Rester où l'on était (session.js) : même départ, même distance, même boucle.
export function loopsState() {
  const { active, start, targetKm, baseAngle, routed } = loops;
  return active ? { start, targetKm, baseAngle, routed } : null;
}

export function resumeLoops(kept) {
  Object.assign(loops, kept);
  el("loops-target").value = loops.targetKm;
  enterLoops();
  if (!loops.start) return;
  if (loops.routed) drawLoop(loops.routed);
  else { drawStart(); drawGhost(true); }
}

function exitLoops() {
  if (!loops.active) return;
  loops.active = false;
  loops.run++;
  loops.start = null;
  loops.routed = null;
  loops.busy = false;
  loops.trackLine?.remove();
  loops.trackLine = null;
  loops.startMarker?.remove();
  loops.startMarker = null;
  clearGhost();
  document.body.classList.remove("loops-active");
  el("loops-bar").classList.add("hidden");
  el("sheet-loops").classList.remove("active");
  closeOverlay("boucle");
}

export function initLoops() {
  el("sheet-loops").addEventListener("click", () => (loops.active ? exitLoops() : enterLoops()));

  el("loops-target").addEventListener("input", (e) => {
    loops.targetKm = e.target.value ? Number(e.target.value) : loops.targetKm;
    if (loops.active && !loops.busy && !loops.routed) drawGhost(true);
  });

  el("loops-generate").addEventListener("click", runGeneration);

  el("loops-another").addEventListener("click", () => {
    loops.baseAngle += (2 * Math.PI) / 5; // rotation de l'anneau : autre variante
    runGeneration();
  });

  el("loops-save").addEventListener("click", saveLoop);
  el("loops-cancel").addEventListener("click", exitLoops);
}

export { loops };
