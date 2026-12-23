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
  return `<div class="row st-line st-${level}">
    <span class="row-ic">${icon(ic)}</span>
    <span class="row-main">${esc(title)}${sub ? `<span class="row-sub">${esc(sub)}</span>` : ""}</span>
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
  const night = nightWalk(at[0], at[1], depart, arrival); // lever suivant, si on marche de nuit
  return { hours, sunset, arrival, night, marginMin: Math.round((sunset - arrival) / 60000) };
}

export function lightLine(t, depart) {
  const { hours, sunset, arrival, night, marginMin } = lightInfo(t, depart);
  if (marginMin == null) {
    return statusLine({ ic: "sun", level: "unknown", title: "Lumière inconnue",
      sub: hours == null ? "Durée inconnue : dénivelé manquant" : "Coucher non calculable" });
  }
  if (t.bivouac || hours > 14) {
    return statusLine({ ic: "moon", level: "todo", title: "Nuit en route",
      sub: `${fmtDuration(hours)} de marche` });
  }
  if (night) {
    return statusLine({ ic: "moon", level: "todo", title: `Départ de nuit · arrivée ${hm(arrival)}`,
      sub: `Lever du soleil ${hm(night)}` });
  }
  return statusLine({ ic: marginMin < 0 ? "moon" : "sun", level: marginMin < 60 ? "todo" : "ok",
    title: `Nuit ${hm(sunset)} · arrivée ${hm(arrival)}`,
    sub: `${marginMin < 0 ? "Dépassement" : "Marge"} ${fmtDuration(Math.abs(marginMin) / 60)}, hors pauses` });
}

/** Ligne météo pour le départ choisi — asynchrone (réseau ou pack). */
export async function weatherLine(t, depart) {
  const f = await forecastFor(t, depart).catch(() => null);
  const day = depart.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  if (!f) return statusLine({ ic: "cloud", level: "unknown", title: "Météo inconnue", sub: "Hors réseau, aucune prévision enregistrée" });
  const age = `relevée ${fmtAgo(f.at)}${f.offline ? " (enregistrée)" : ""}`;
  if (f.outside) return statusLine({ ic: "cloud", level: "unknown", title: "Météo inconnue pour ce départ", sub: `${day} : hors prévision · ${age}` });
  const temps = f.tMin === f.tMax ? `${f.tMin}°` : `${f.tMin}° à ${f.tMax}°`;
  const rain = f.probaMax != null ? `pluie ${f.probaMax} %` : `pluie ${f.rain.toFixed(1).replace(".", ",")} mm`;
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
    return statusLine({ ic: "drop", title: "Points d'eau sur le tracé", sub: `${list} (OSM, débit non garanti)` });
  }
  return t.eau && t.eau !== "—" ? statusLine({ ic: "drop", title: "Eau", sub: t.eau }) : "";
}

/** Carte hors-ligne. `buttonId` : identifiant du bouton quand il reste quelque chose à faire. */
export function offlineLine(t, buttonId) {
  const btn = (label) => `<button type="button" class="btn btn-sm" id="${buttonId}">${label}</button>`;
  if (!hasPack(t.id)) return statusLine({ ic: "download", level: "todo", title: "Carte hors ligne", sub: "Non téléchargée", action: btn("Télécharger") });
  const p = packInfo(t.id);
  if (p.incomplete) return statusLine({ ic: "download", level: "todo", title: "Carte hors ligne incomplète", sub: packWarning(p), action: btn("Reprendre") });
  return statusLine({ ic: "check", title: "Carte hors ligne", sub: `Trajet complet · ${p.tileCount.toLocaleString("fr-FR")} tuiles` });
}
