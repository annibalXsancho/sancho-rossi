// Sancho Rossi — photos réelles des lieux. Graine : articles Wikipédia dédiés
// (it.wikipedia pour les tracés italiens embarqués). Catalogue Europe : géosearch
// Wikimedia Commons (geoPhoto), indépendant de la langue du pays.
import { state, BASE_TRAILS as TRAILS, trackOf } from "./state.js";
import { renderAll } from "./trails.js";
import { putMeta } from "./storage.js";
import { fetchRetry } from "./net.js";

const WIKI = {
  "tre-cime-bivouac": "Tre_Cime_di_Lavaredo",
  "braies-fanes": "Lago_di_Braies",
  "gran-paradiso-vittorio": "Gran_Paradiso",
  "sentiero-roma-sud": "Sentiero_Roma",
  "val-grande-traversata": "Parco_nazionale_della_Val_Grande",
  "laghi-gemelli": "Rifugio_Laghi_Gemelli",
  "puez-odle": "Gruppo_delle_Odle",
  "catinaccio-antermoia": "Catinaccio",
  "monviso-tour": "Monviso",
  "devero-veglia": "Alpe_Devero",
  "rosa-ayas-lacs": "Val_d'Ayas",
  "sassolungo-tour": "Sassolungo",
  "sorapis-lago": "Lago_di_Sorapiss",
  "grigna-settentrionale": "Grigna_settentrionale",
  "baldo-crete": "Monte_Baldo",
  "val-genova-cascades": "Val_Genova",
  "marmolada-viel-del-pan": "Marmolada",
};

export function photoOf(trail) {
  return state.photos[trail.id] || trail.image || null;
}

export function photoStyle(trail) {
  const url = photoOf(trail);
  return url
    ? `background-image: url('${url}'), ${trail.gradient};`
    : `background-image: ${trail.gradient};`;
}

/** Sans photo, la vignette porte la forme du tracé : boucle, traversée, aller-retour. */
export function trackShape(trail) {
  const pts = trackOf(trail);
  if (!pts || pts.length < 2) return "";
  const step = Math.ceil(pts.length / 60);
  const flat = Math.cos((pts[0][0] * Math.PI) / 180); // un degré de longitude, vu à cette latitude
  const xy = pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map((p) => [p[1] * flat, -p[0]]);
  const span = (k) => { const v = xy.map((p) => p[k]); return [Math.min(...v), Math.max(...v)]; };
  const [x0, x1] = span(0), [y0, y1] = span(1);
  const s = 44 / Math.max(x1 - x0, y1 - y0, 1e-6);
  const d = xy.map(([x, y]) => `${(36 + (x - (x0 + x1) / 2) * s).toFixed(1)} ${(36 + (y - (y0 + y1) / 2) * s).toFixed(1)}`);
  return `<svg class="card-shape" viewBox="0 0 72 72" aria-hidden="true"><path d="M${d.join("L")}"/></svg>`;
}

export async function loadWikiPhotos() {
  const missing = TRAILS.filter((t) => WIKI[t.id] && !state.photos[t.id]);
  if (!missing.length) return;
  await Promise.allSettled(
    missing.map(async (t) => {
      const res = await fetchRetry(
        `https://it.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(WIKI[t.id])}`,
        { timeout: 10000, retries: 1 }
      );
      if (!res.ok) return;
      const data = await res.json();
      const url = data.thumbnail?.source?.split("?")[0];
      if (url) state.photos[t.id] = url;
    })
  );
  putMeta("photos", state.photos);
  renderAll();
}

// Photos des itinéraires du catalogue : image géolocalisée la plus proche du tracé.
// Wikimedia Commons (et non une Wikipédia nationale) → couverture Europe entière,
// indépendante de la langue du pays. On prend la vignette `thumbnail.source` telle
// quelle (pas d'upscale, cf. CLAUDE.md → ERR_BLOCKED_BY_ORB).
export async function geoPhoto(trail) {
  const [lat, lon] = trail.center;
  const url =
    `https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*` +
    `&generator=geosearch&ggsnamespace=6&ggscoord=${lat}%7C${lon}&ggsradius=9000&ggslimit=1` +
    `&prop=imageinfo&iiprop=url&iiurlwidth=480`;
  const res = await fetchRetry(url, { timeout: 10000, retries: 1 });
  if (!res.ok) throw new Error(res.status);
  const pages = (await res.json()).query?.pages || {};
  return Object.values(pages)[0]?.imageinfo?.[0]?.thumburl || null;
}

export function updateCardPhotos(trail) {
  document
    .querySelectorAll(`.trail-card[data-id="${trail.id}"] .card-photo`)
    .forEach((el) => {
      el.style.cssText = photoStyle(trail);
      if (photoOf(trail)) el.replaceChildren();
    });
}
