// Sancho Rossi — ce qu'on sait AVANT de partir : lumière, météo, eau, carte hors-ligne.
// Partagé par la fiche (detail.js) et l'écran « Avant de partir » (depart.js). Règle
// commune : sans donnée, la ligne dit « inconnu » — jamais quelque chose de rassurant.
import { icon } from "./icons.js";
import { esc } from "./escape.js";
import { gainOf, estDurationH, trackOf } from "./state.js";
import { sunTimes, nightWalk } from "./astro.js";
import { hasPack, packInfo, packWarning, packPois } from "./offline.js";
import { trackLocator, ANNOT_NEAR_M } from "./annotations.js";
import { fmtDuration } from "./metrics.js";
import { forecastFor } from "./hikeweather.js";

export const hm = (d) =>
  new Date(d).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }).replace(":", " h ");

/** Une ligne d'état. `level` : "ok" | "todo" (à régler) | "unknown". */
export function statusLine({ ic, title, sub = "", level = "ok", action = "" }) {
  return `<div class="st-line st-${level}">
    <span class="st-ic">${icon(ic)}</span>
    <div class="st-text"><span class="st-title">${esc(title)}</span>${sub ? `<span class="st-sub">${esc(sub)}</span>` : ""}</div>
    ${action}
  </div>`;
}

export const fmtAgo = (ms) => {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 48 * 60) return `il y a ${Math.floor(min / 60)} h`;
  return `il y a ${Math.floor(min / 1440)} j`;
};

/** Durée de marche estimée (h), ou null si la distance ou le dénivelé manquent. */
export const walkHours = (t) => (t.distance > 0 && gainOf(t) != null ? estDurationH(t) : null);

/**
 * Lumière : arrivée, coucher du soleil et marge en minutes (null = inconnu). `arrival` : fin de
 * l'étape si ce n'est pas celle du parcours entier (sortie avec une nuit).
 */
export function lightInfo(t, depart, arrival = null) {
  const hours = walkHours(t);
  const at = t.center || trackOf(t)[0];
  const sunset = at ? sunTimes(at[0], at[1], depart).sunset : null;
  if (hours == null || !sunset) return { hours, sunset, arrival: null, marginMin: null };
  arrival ||= new Date(depart.getTime() + hours * 3600000);
  const night = nightWalk(at[0], at[1], depart, arrival); // lever suivant, si on marche de nuit
  return { hours, sunset, arrival, night, marginMin: Math.round((sunset - arrival) / 60000) };
}

/**
 * Lignes météo pour le départ choisi — asynchrone (réseau ou pack). Une ligne pour la journée,
 * trois avec une nuit (`split`, splitNight) : jour 1, nuit au bivouac, jour 2.
 */
export async function weatherLines(t, depart, split = null) {
  const f = await forecastFor(t, depart, split).catch(() => null);
  if (!split) return [weatherRow(f, depart)];
  return [depart, new Date(split.arriveMs), new Date(split.resumeMs)]
    .map((from, i) => weatherRow(f && { at: f.at, offline: f.offline, ...f.parts[i] }, from, i === 1));
}

function weatherRow(f, depart, night = false) {
  const day = depart.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  if (!f) return statusLine({ ic: "cloud", level: "unknown", title: "Météo inconnue", sub: "Hors réseau, aucune prévision enregistrée" });
  const age = `relevée ${fmtAgo(f.at)}${f.offline ? " (enregistrée)" : ""}`;
  if (f.outside) return statusLine({ ic: "cloud", level: "unknown", title: night ? "Météo inconnue pour cette nuit" : "Météo inconnue pour ce départ", sub: `${day} : hors prévision · ${age}` });
  const [lo, hi] = [Math.round(f.tMin), Math.round(f.tMax)], temps = lo === hi ? `${lo}°` : `${lo}° à ${hi}°`;
  const mm = `${f.rain.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} mm`;
  const rain = f.probaMax != null ? `pluie ${f.probaMax} %${f.rain >= 1 ? ` (${mm})` : ""}` : `pluie ${mm}`;
  const snow = f.snowCm ? `neige au sol ${f.snowCm} cm${f.snowFrom != null ? ` dès ${Math.round(f.snowFrom / 50) * 50} m` : ""}` : "";
  // Tout ce qui compte passe dans le titre, le plus grave d'abord ; le reste en dessous.
  const alerts = [
    f.stormAt ? `orages possibles dès ${hm(f.stormAt)}` : "",
    f.gusty ? `rafales ${Math.round(f.gustMax)} km/h` : "",
    snow,
    night && f.tMin <= 0 ? `gel, ${lo}°` : "",
    f.wet ? rain : "",
  ].filter(Boolean);
  const calm = [f.wet ? "" : rain, f.gusty ? "" : `vent ${Math.round(f.windMax ?? 0)} km/h`].filter(Boolean);
  const title = alerts.join(", ") || `${temps}, ${rain}`;
  return statusLine({
    ic: f.stormAt ? "storm" : !alerts.length ? (night ? "moon" : "cloudSun") : f.wet ? "rain" : (snow || (night && lo <= 0)) && !f.gusty ? "snow" : "alert",
    level: alerts.length || Date.now() - f.at > 12 * 3600000 ? "todo" : "ok",
    title: title[0].toUpperCase() + title.slice(1),
    sub: [night ? "" : `${day} à ${hm(depart)}`, ...(alerts.length ? [temps, ...calm] : calm.slice(-1)), age].filter(Boolean).join(" · "),
  });
}

/** Points d'eau du pack à moins de 250 m du tracé : km croissants. [] si rien de connu. */
export async function waterKm(t) {
  const pois = await packPois(t.id);
  const track = t.mainline || trackOf(t);
  const locate = trackLocator(track, t.distance);
  if (!locate) return [];
  return pois.filter((p) => p.kind === "water")
    .map((p) => locate(p.lat, p.lon))
    .filter((l) => l.offM <= ANNOT_NEAR_M)
    .map((l) => l.km)
    .sort((a, b) => a - b);
}

// Ligne eau : seulement quand elle est connue (fiche curée ou pack), sinon rien.
export async function waterLine(t) {
  const kms = await waterKm(t);
  if (kms.length) {
    const list = kms.slice(0, 4).map((k) => `km ${k.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}`).join(", ");
    return statusLine({ ic: "drop", title: "Points d'eau sur le tracé", sub: `${list} (OSM, débit non garanti)` });
  }
  return t.eau && t.eau !== "—" ? statusLine({ ic: "drop", title: "Eau", sub: t.eau }) : "";
}

/** Carte hors-ligne. `buttonId` : identifiant du bouton quand il reste quelque chose à faire. */
export function offlineLine(t, buttonId) {
  const btn = (label) => `<button type="button" class="btn st-btn" id="${buttonId}">${label}</button>`;
  if (!hasPack(t.id)) return statusLine({ ic: "download", level: "todo", title: "Carte hors ligne", sub: "Non téléchargée", action: btn("Télécharger") });
  const p = packInfo(t.id);
  if (p.incomplete) return statusLine({ ic: "download", level: "todo", title: "Carte hors ligne incomplète", sub: packWarning(p), action: btn("Reprendre") });
  return statusLine({ ic: "check", title: "Carte hors ligne", sub: `Trajet complet · ${p.tileCount.toLocaleString("fr-FR")} tuiles` });
}
