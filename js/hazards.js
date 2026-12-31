// Sancho Rossi — ce que la prévision annonce à l'heure de passage : orage, pluie, rafales,
// neige. Fonctions PURES, une seule règle partagée par la fiche et l'écran « Sortie » : les
// deux ne peuvent plus se contredire.

export const GUST_KMH = 60;      // rafales : marche gênée sur une crête
export const RAIN_MM = 5;        // cumul sur la marche
export const RAIN_PROBA = 60;    // %
export const SNOW_M = 0.05;      // neige au sol
const STORM_CODES = [95, 96, 99];
const STORM_CAPE = 800;          // J/kg : instable, mais il faut aussi qu'une averse soit annoncée
const SNOW_MARGIN_M = 150;

/** Rang horaire d'une date, ou null hors de la fenêtre. */
export function hourIndex(hourly, date) {
  if (!hourly?.time?.length) return null;
  const i = Math.round((date - new Date(hourly.time[0])) / 3600000);
  return i < 0 || i >= hourly.time.length ? null : i;
}

/**
 * Relève heure par heure, du départ à l'arrivée, au point du tracé où l'on est alors.
 * `samples` : [{ h, ele }] (heures de marche) ; `wdata` : une réponse Open-Meteo par échantillon ;
 * `covered` est faux dès qu'une heure sort de la prévision : jamais de « tout va bien » partiel.
 */
export function hazards(samples, wdata, depart, totalH) {
  const out = {
    covered: samples.length > 0, tMin: null, tMax: null, rain: 0, probaMax: null, windMax: null,
    gustMax: null, uvMax: null, stormAt: null, snowFrom: null, snowCm: 0, snowGuess: null,
  };
  const max = (a, b) => (b == null ? a : a == null ? b : Math.max(a, b));
  const min = (a, b) => (b == null ? a : a == null ? b : Math.min(a, b));
  let depthKnown = false;
  for (let h = 0; ; h = Math.min(h + 1, totalH)) {
    let k = 0;
    samples.forEach((s, j) => { if (Math.abs(s.h - h) < Math.abs(samples[k].h - h)) k = j; });
    const eta = new Date(depart.getTime() + h * 3600000), hourly = wdata[k]?.hourly;
    const i = hourIndex(hourly, eta), ele = samples[k]?.ele;
    const at = (name) => (i == null ? null : hourly[name]?.[i] ?? null);
    if (at("temperature_2m") == null) out.covered = false;
    else {
      out.tMin = min(out.tMin, at("temperature_2m"));
      out.tMax = max(out.tMax, at("temperature_2m"));
      const rain = at("precipitation") ?? 0, proba = at("precipitation_probability");
      out.rain += rain;
      out.probaMax = max(out.probaMax, proba);
      out.windMax = max(out.windMax, at("wind_speed_10m"));
      out.gustMax = max(out.gustMax, at("wind_gusts_10m"));
      out.uvMax = max(out.uvMax, at("uv_index"));
      const unstable = (at("cape") ?? 0) > STORM_CAPE && (rain >= 0.1 || (proba ?? 0) >= 30);
      if (!out.stormAt && (STORM_CODES.includes(at("weather_code")) || unstable)) out.stormAt = eta;
      const depth = at("snow_depth");
      if (depth != null) depthKnown = true;
      if (depth >= SNOW_M) {
        out.snowCm = Math.max(out.snowCm, Math.round(depth * 100));
        out.snowFrom = min(out.snowFrom, ele);
      }
      const fz = at("freezing_level_height");
      if (fz != null && ele != null && ele > fz - SNOW_MARGIN_M) out.snowGuess = min(out.snowGuess, ele);
    }
    if (h >= totalH) break;
  }
  if (depthKnown) out.snowGuess = null; // l'isotherme ne sert que si la neige au sol est inconnue
  out.wet = out.rain >= RAIN_MM || (out.probaMax ?? 0) >= RAIN_PROBA;
  out.gusty = (out.gustMax ?? 0) >= GUST_KMH;
  return out;
}

/** Relevé d'une sortie coupée par une nuit : [jour 1, nuit sur place, jour 2]. */
export function nightParts(samples, wdata, depart, split, camp, totalH) {
  // Le bivouac borne les deux jours ; sans relevé à son altitude (prévision enregistrée), on
  // prend l'échantillon le plus proche, ramené à son altitude (0,65 °C pour 100 m).
  let k = samples.length - 1;
  if (samples[k].h !== camp.h) samples.forEach((s, i) => { if (Math.abs(s.h - camp.h) < Math.abs(samples[k].h - camp.h)) k = i; });
  const pick = (keep, from) => {
    const ids = samples.map((_, i) => i).filter((i) => keep(samples[i].h) || i === k);
    return [ids.map((i) => ({ ...samples[i], h: Math.max(0, samples[i].h - from) })), ids.map((i) => wdata[i])];
  };
  const night = hazards([{ ...samples[k], h: 0 }], [wdata[k]], new Date(split.arriveMs), (split.resumeMs - split.arriveMs) / 3600000);
  if (samples[k].ele != null && camp.ele != null && night.tMin != null) {
    const dt = (samples[k].ele - camp.ele) * 0.0065;
    night.tMin += dt; night.tMax += dt;
  }
  return [
    hazards(...pick((h) => h <= camp.h, 0), depart, camp.h),
    night,
    hazards(...pick((h) => h >= camp.h, camp.h), new Date(split.resumeMs), totalH - camp.h),
  ];
}
