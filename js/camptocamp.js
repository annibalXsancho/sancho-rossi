// Sancho Rossi — randos de Camptocamp.org (topos communautaires, licence CC BY-SA)
// La liste ne donne qu'un point par topo : le tracé se lit topo par topo, et seuls ceux
// qui en ont un sont gardés.
import { fetchRetry } from "./net.js";
import { chainedDistanceKm, normalizeOsmTrail } from "./state.js";

const API = "https://api.camptocamp.org/routes";
const MAX_PER_CELL = 30;
const R = 6378137;

// L'API parle en Web Mercator (mètres).
const toMerc = (lat, lon) => [
  Math.round((R * lon * Math.PI) / 180),
  Math.round(R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))),
];
export const fromMerc = ([x, y]) => [
  ((2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180) / Math.PI,
  ((x / R) * 180) / Math.PI,
];

export function parseRoute(doc) {
  let geom = null;
  try { geom = JSON.parse(doc.geometry?.geom_detail || "null"); } catch { return null; }
  if (!geom) return null;
  const lines = geom.type === "MultiLineString" ? geom.coordinates : geom.type === "LineString" ? [geom.coordinates] : [];
  const segments = lines.filter((l) => l.length > 1).map((l) => l.map(fromMerc));
  if (!segments.length) return null;
  const locale = doc.locales?.find((l) => l.lang === "fr") || doc.locales?.[0];
  if (!locale?.title) return null;
  const name = [locale.title_prefix, locale.title].filter(Boolean).join(" : ");
  const track = segments.flat();
  const trail = normalizeOsmTrail({
    id: `c2c-${doc.document_id}`,
    osm: true, // même traitement que les autres tracés chargés à la demande
    name,
    location: "Topo Camptocamp",
    region: "Camptocamp",
    difficulty: doc.hiking_rating || "non renseignée",
    type: "topo",
    days: null,
    bivouac: false,
    distance: 0,
    elevationGain: doc.height_diff_up ?? null,
    altMax: doc.elevation_max ?? null,
    duration: "—",
    center: track[Math.floor(track.length / 2)],
    gradient: "linear-gradient(135deg, #222224, #6a6a70)",
    description: `Topo Camptocamp.org, licence CC BY-SA : https://www.camptocamp.org/routes/${doc.document_id}`,
    eau: "—",
    bivouacSpot: "—",
    periode: "—",
    track,
    segments,
  });
  trail.distance = Math.round(chainedDistanceKm(trail.segments) * 10) / 10;
  return trail.distance >= 2 && trail.distance <= 80 ? trail : null;
}

const getJson = async (url) => {
  const res = await fetchRetry(url, { timeout: 15000, retries: 1 });
  if (!res.ok) throw new Error(`Camptocamp ${res.status}`);
  return res.json();
};

/** Passe à `add` chaque topo de randonnée tracé dans la cellule {i, j} de 0,25°. */
export async function camptocampRoutes({ i, j }, add, size = 0.25) {
  const [x0, y0] = toMerc(i * size, j * size), [x1, y1] = toMerc((i + 1) * size, (j + 1) * size);
  const list = await getJson(`${API}?act=hiking&bbox=${x0},${y0},${x1},${y1}&limit=${MAX_PER_CELL}`);
  const queue = [...(list.documents || [])];
  const worker = async () => {
    while (queue.length) {
      const doc = await getJson(`${API}/${queue.shift().document_id}?l=fr`).catch(() => null);
      const trail = doc && parseRoute(doc);
      if (trail) add(trail);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}
