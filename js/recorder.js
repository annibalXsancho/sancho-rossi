// Sancho Rossi — enregistrement de la trace pendant la navigation, et son dessin sur la carte
// (noir liseré blanc : ce qui est fait ; le magenta, ce qui reste à faire). Le filtrage est dans rectrace.js, l'écriture dans recstore.js.
import { createFilter, segmentsOf, traceStats } from "./rectrace.js";
import { putPoint, loadPoints } from "./recstore.js";
import { map, whenMapReady, drawTrack } from "./map.js";
import { toast } from "./toast.js";

export const REC_COLOR = "#0a0a0a";

let oid = null;
let points = [];
let filter = null;
let paused = false;
let line = null;      // poignée drawTrack
let ready = null;     // chargement des points déjà enregistrés
let warned = false;

export const recPaused = () => paused;
export const recStats = () => traceStats(points);
export const toLatLngs = (pts) => segmentsOf(pts).filter((s) => s.length > 1).map((s) => s.map((p) => [p.lat, p.lon]));

function paint() {
  const segs = toLatLngs(points);
  if (!segs.length) return;
  if (!line) line = drawTrack(segs, { color: REC_COLOR, weight: 4 });
  else line.setData(segs);
  // Au-dessus du tracé prévu, qui peut avoir été redessiné entre-temps.
  whenMapReady(() => [line?.casingId, line?.coreId].forEach((id) => id && map.getLayer(id) && map.moveLayer(id)));
}

export function startRecording(outingId, { paused: p = false } = {}) {
  stopRecording();
  oid = outingId;
  paused = p;
  ready = loadPoints(outingId)
    .catch(() => [])
    .then((saved) => {
      if (oid !== outingId) return;
      points = saved;
      filter = createFilter(saved.at(-1) || null);
      paint();
    });
  return ready;
}

export function recordFix(pos, onPoint) {
  const id = oid;
  if (!id || paused) return;
  const t = Date.now();
  const c = pos.coords;
  ready.then(() => {
    if (oid !== id) return;
    const p = filter.push({
      t, lat: c.latitude, lon: c.longitude,
      ele: c.altitude != null ? Math.round(c.altitude) : null,
      acc: c.accuracy != null ? Math.round(c.accuracy) : null,
    });
    if (!p) return;
    const rec = { ...p, oid: id };
    points.push(rec);
    putPoint(rec).catch(() => {
      if (!warned) toast("Trace non enregistrée — stockage plein ou indisponible.", { type: "error", duration: 0 });
      warned = true;
    });
    paint();
    onPoint?.();
  });
}

// La reprise ouvre un nouveau tronçon : le chemin fait en pause n'est pas compté.
export function setRecPaused(on) {
  paused = on;
  if (!on) ready?.then(() => filter?.cut());
}

export function stopRecording() {
  oid = null;
  points = [];
  filter = null;
  paused = false;
  line?.remove();
  line = null;
}
