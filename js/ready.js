// Sancho Rossi — ce qu'on sait AVANT de partir : lumière, météo, eau, carte hors-ligne.
// Partagé par la fiche (detail.js) et l'écran « Avant de partir » (depart.js). Règle
// commune : sans donnée, la ligne dit « inconnu » — jamais quelque chose de rassurant.
import { icon } from "./icons.js";
import { esc } from "./escape.js";
import { gainOf, estDurationH, trackOf } from "./state.js";
import { sunTimes } from "./astro.js";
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

/** Lumière : arrivée, coucher du soleil et marge en minutes (null = inconnu). */
export function lightInfo(t, depart) {
  const hours = walkHours(t);
  const at = t.center || trackOf(t)[0];
  const sunset = at ? sunTimes(at[0], at[1], depart).sunset : null;
  if (hours == null || !sunset) return { hours, sunset, arrival: null, marginMin: null };
  const arrival = new Date(depart.getTime() + hours * 3600000);
  return { hours, sunset, arrival, marginMin: Math.round((sunset - arrival) / 60000) };
}

export function lightLine(t, depart) {
  const { hours, sunset, arrival, marginMin } = lightInfo(t, depart);
  if (marginMin == null) {
    return statusLine({ ic: "sun", level: "unknown", title: "Lumière du jour inconnue",
      sub: hours == null ? "Durée de marche inconnue (dénivelé manquant)" : "Coucher du soleil non calculable" });
  }
  if (t.bivouac || hours > 14) {
    return statusLine({ ic: "moon", level: "todo", title: "Nuit en cours de route",
      sub: `${fmtDuration(hours)} de marche, frontale à prévoir` });
  }
  const night = `nuit à ${hm(sunset)}`;
  if (marginMin < 0) {
    return statusLine({ ic: "moon", level: "todo", title: `Arrivée de nuit vers ${hm(arrival)}`,
      sub: `${night.replace("nuit", "Nuit")} : partir plus tôt ou prendre la frontale` });
  }
  return statusLine({ ic: "sun", level: marginMin < 60 ? "todo" : "ok",
    title: `${fmtDuration(marginMin / 60)} de marge avant la nuit`,
    sub: `Retour vers ${hm(arrival)} hors pauses, ${night}${marginMin < 60 ? ", prendre la frontale" : ""}` });
}

/** Ligne météo pour le départ choisi — asynchrone (réseau ou pack). */
export async function weatherLine(t, depart) {
  const f = await forecastFor(t, depart).catch(() => null);
  const day = depart.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  if (!f) return statusLine({ ic: "cloud", level: "unknown", title: "Météo inconnue", sub: "Pas de réseau ni de prévision enregistrée" });
  const age = `prévision relevée ${fmtAgo(f.at)}${f.offline ? " (enregistrée)" : ""}`;
  if (f.outside) return statusLine({ ic: "cloud", level: "unknown", title: "Météo inconnue pour ce départ", sub: `${day} : hors de la fenêtre de prévision, ${age}` });
  const temps = f.tMin === f.tMax ? `${f.tMin}°` : `${f.tMin}° à ${f.tMax}°`;
  const rain = f.probaMax != null ? `pluie ${f.probaMax} %` : `pluie ${f.rain.toFixed(1)} mm`;
  return statusLine({
    ic: f.stormAt ? "storm" : f.probaMax >= 50 ? "rain" : "cloudSun",
    level: f.stormAt || Date.now() - f.at > 12 * 3600000 ? "todo" : "ok",
    title: f.stormAt ? `Orages possibles dès ${hm(f.stormAt)}` : `${temps}, ${rain}`,
    sub: `${day} à ${hm(depart)}${f.stormAt ? `, ${temps}` : `, vent ${f.windMax} km/h`} · ${age}`,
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
    return statusLine({ ic: "drop", title: "Points d'eau sur le tracé", sub: `${list} (OpenStreetMap, débit non garanti)` });
  }
  return t.eau && t.eau !== "—" ? statusLine({ ic: "drop", title: "Eau", sub: t.eau }) : "";
}

/** Carte hors-ligne. `buttonId` : identifiant du bouton quand il reste quelque chose à faire. */
export function offlineLine(t, buttonId) {
  const btn = (label) => `<button type="button" class="btn st-btn" id="${buttonId}">${label}</button>`;
  if (!hasPack(t.id)) return statusLine({ ic: "download", level: "todo", title: "Carte hors ligne", sub: "Pas encore téléchargée", action: btn("Télécharger") });
  const p = packInfo(t.id);
  if (p.incomplete) return statusLine({ ic: "download", level: "todo", title: "Carte hors ligne incomplète", sub: packWarning(p), action: btn("Reprendre") });
  return statusLine({ ic: "check", title: "Carte hors ligne", sub: `Trajet complet, ${p.tileCount.toLocaleString("fr-FR")} tuiles` });
}
