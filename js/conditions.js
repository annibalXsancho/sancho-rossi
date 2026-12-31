// Sancho Rossi — Conditions du sentier & nuit (S-V2-VIGIE-A, absorbe S-CONDITIONS + S-NUIT)
//
// Même socle que la météo à l'heure de passage (hikeweather.js) : la timeline de
// marche Naismith et les échantillons {lat, lon, h, ele} sont réutilisés tels
// quels pour croiser altitude/heure de passage avec neige, orage, canicule…
// L'heure de départ reste le réglage UNIQUE partagé avec le bandeau météo — pas de
// second sélecteur de date, cf. évènement `sr:depart-changed` (hikeweather.js).
//
// Badges actifs seulement : une belle journée n'affiche rien (règle CLAUDE.md).
import { icon } from "./icons.js";
import { fetchRetry } from "./net.js";
import { getPackMeta } from "./storage.js";
import { buildTimeline, knownHours, buildSamples, defaultDepart, getDepartShared, fetchHourly, neededDays } from "./hikeweather.js";
import { hazards } from "./hazards.js";
import { sunTimes } from "./astro.js";

// Cache de session par (points, horizon) — même contrat que hikeweather.js.
const fetchCache = new Map();
const fmtHM = (d) => d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }).replace(":", " h ");

// Qualité de l'air + pollens : un seul point représentatif (départ du tracé) — ça
// ne varie pas assez sur la longueur d'une rando pour justifier un appel multi-points.
// Best-effort strict : son échec n'annule jamais les badges météo/neige/orage.
async function fetchAirQuality(sample) {
  const key = `aq:${sample.lat.toFixed(3)},${sample.lon.toFixed(3)}`;
  if (fetchCache.has(key)) return fetchCache.get(key);
  const url =
    `https://air-quality-api.open-meteo.com/v1/air-quality` +
    `?latitude=${sample.lat.toFixed(3)}&longitude=${sample.lon.toFixed(3)}` +
    `&hourly=european_aqi,birch_pollen,grass_pollen,ragweed_pollen&timezone=auto&forecast_days=1`;
  const p = (async () => {
    const res = await fetchRetry(url, { timeout: 12000, retries: 1 });
    if (!res.ok) throw new Error(`Air Quality ${res.status}`);
    return res.json();
  })();
  fetchCache.set(key, p);
  p.catch(() => fetchCache.delete(key));
  return p;
}

// ---------- Seuils badges ----------
const MUD_RAIN_MM = 15;      // cumul pluie 3 j déclenchant le badge boue
const HEAT_C = 30;
const FREEZE_C = 0;
const UV_HIGH = 6;
const AQI_POOR = 60;
const POLLEN_HIGH = 40; // grains/m³, seuil générique "élevé"

// Mêmes règles que l'écran « Sortie » (hazards.js).
function computeBadges({ wdata, aq, samples, tl, depart }) {
  const badges = [];
  const h = hazards(samples, wdata, depart, tl.totalH);
  const { stormAt: stormHour, uvMax: maxUv } = h;
  const maxTemp = h.tMax ?? -Infinity, minTemp = h.tMin ?? Infinity;
  // Pluie des 3 derniers jours : les 72 premières heures du relevé (past_days=3).
  const rainPast3d = (wdata[0]?.hourly?.precipitation || []).slice(0, 72).reduce((a, v) => a + (v || 0), 0);
  const above = (m) => `> ${Math.round(m / 50) * 50} m`;

  if (h.snowCm) {
    badges.push({ icon: "snow", text: `Neige ${h.snowCm} cm${h.snowFrom != null ? ` ${above(h.snowFrom)}` : ""}`, level: "warn" });
  } else if (h.snowGuess != null) {
    badges.push({ icon: "snow", text: `Neige possible ${above(h.snowGuess)}`, level: "warn" });
  }
  if (h.gusty) badges.push({ icon: "alert", text: `Rafales ${Math.round(h.gustMax)} km/h`, level: "danger" });
  if (h.wet) {
    badges.push({ icon: "rain", text: h.probaMax != null ? `Pluie ${h.probaMax} %` : `Pluie ${Math.round(h.rain)} mm`, level: "warn" });
  }
  if (rainPast3d >= MUD_RAIN_MM) {
    badges.push({ icon: "mud", text: "Boue probable", level: "warn" });
  }
  if (maxTemp >= HEAT_C) {
    badges.push({ icon: "thermometer", text: `Canicule ${Math.round(maxTemp)}°`, level: "danger" });
  }
  if (minTemp <= FREEZE_C) {
    badges.push({ icon: "thermometer", text: `Gel ${Math.round(minTemp)}°`, level: "warn" });
  }
  if (stormHour) {
    badges.push({ icon: "storm", text: `Orage dès ${fmtHM(stormHour)}`, level: "danger" });
  }
  if ((maxUv ?? 0) >= UV_HIGH) {
    badges.push({ icon: "sun", text: `UV ${Math.round(maxUv)}`, level: "warn" });
  }
  if (aq) {
    const aqi = aq.hourly?.european_aqi?.find((v) => v != null);
    if (aqi != null && aqi > AQI_POOR) {
      badges.push({ icon: "fog", text: `Air dégradé (${Math.round(aqi)})`, level: "warn" });
    }
    const pollenMax = Math.max(
      ...(["birch_pollen", "grass_pollen", "ragweed_pollen"]
        .map((k) => aq.hourly?.[k]?.find((v) => v != null) ?? 0))
    );
    if (pollenMax >= POLLEN_HIGH) {
      badges.push({ icon: "leaf", text: "Pollens élevés", level: "warn" });
    }
  }
  return badges;
}

// ---------- Nuit ----------
// La nuit à comparer est celle du JOUR DU DÉPART : avec celle du jour d'arrivée, une
// arrivée après minuit passait pour être « avant la nuit » du soir suivant.
export function computeNightLine(depart, totalH, lat, lon) {
  const arrive = new Date(depart.getTime() + totalH * 3600000);
  const noon = new Date(depart);
  noon.setHours(12, 0, 0, 0);
  const { sunset, civilDusk } = sunTimes(lat, lon, noon);
  const nextDay = arrive.toDateString() !== depart.toDateString() ? " (un autre jour)" : "";
  if (!sunset) return { text: `Arrivée ${fmtHM(arrive)}${nextDay}`, late: false };
  return {
    text: `Nuit ${fmtHM(sunset)} · arrivée ${fmtHM(arrive)}${nextDay}`,
    late: arrive > (civilDusk || sunset),
  };
}

const LEVEL_CLASS = { warn: "pill-warn", danger: "pill-difficile" };

function renderBadges(badges) {
  if (!badges.length) return "";
  return `<div class="cond-badges">${badges
    .map((b) => `<span class="pill ${LEVEL_CLASS[b.level] || ""}" title="${b.text}">${icon(b.icon)} ${b.text}</span>`)
    .join("")}</div>`;
}

/**
 * Bandeau « Conditions & nuit » — même moule `.info-block` que createRouteWeather,
 * sans sélecteur de date propre (raccroché à l'heure de départ partagée).
 * @param {HTMLElement} container
 * @param {object} trail   — sert de clé de snapshot offline (`hw:<id>`)
 * @param {object} opts    { eles, track, totalKm, cells }
 */
export function createRouteConditions(container, trail, { eles = null, track = null, totalKm = null, cells = 6 } = {}) {
  if (!container || !track || track.length < 2) return { destroy() {} };

  let destroyed = false;
  const tl = buildTimeline(track, eles, totalKm, knownHours(trail));
  const samples = buildSamples(tl, cells);

  container.innerHTML = `
    <div class="info-block cond hidden">
      <div class="info-block-head"><span class="eyebrow">Conditions &amp; nuit</span></div>
      <div class="cond-body"></div>
      <p class="info-block-foot cond-foot muted"></p>
    </div>`;
  const blockEl = container.querySelector(".cond");
  const bodyEl = container.querySelector(".cond-body");
  const footEl = container.querySelector(".cond-foot");

  const departDate = () => {
    const d = new Date(getDepartShared());
    return isNaN(d) ? new Date(defaultDepart()) : d;
  };

  function paint(st) {
    const depart = departDate();
    const badges = computeBadges({ ...st, tl, depart });
    const night = computeNightLine(depart, tl.totalH, samples[0].lat, samples[0].lon);
    // Départ au-delà de la prévision : ne pas laisser croire à une journée sans risque.
    const { covered } = hazards(st.samples, st.wdata, depart, tl.totalH);
    bodyEl.innerHTML = renderBadges(badges) + (covered ? "" : `<p class="muted">Prévision indisponible pour cette date.</p>`);
    footEl.textContent = [
      st.at ? `prévisions du ${new Date(st.at).toLocaleDateString("fr-FR", { day: "numeric", month: "short" })} (hors-ligne)` : "",
      night.late ? night.text : "",
    ].filter(Boolean).join(" · ");
    footEl.classList.toggle("warn", night.late);
    blockEl.classList.toggle("hidden", covered && !badges.length && !night.late);
  }

  // Ni réseau ni snapshot : le dire. La nuit, calculée sur l'appareil, reste affichée.
  function paintUnavailable() {
    const night = computeNightLine(departDate(), tl.totalH, samples[0].lat, samples[0].lon);
    bodyEl.innerHTML = `<p class="muted">Conditions indisponibles.</p>`;
    footEl.innerHTML = night.late ? night.text : "";
    footEl.classList.toggle("warn", night.late);
    blockEl.classList.remove("hidden");
  }

  async function load() {
    const depart = departDate();
    try {
      const wdata = await fetchHourly(samples, neededDays(depart, tl.totalH));
      const aq = await fetchAirQuality(samples[0]).catch(() => null);
      if (destroyed) return;
      paint({ samples, wdata, aq });
    } catch {
      // Hors-ligne : la prévision du pack, relue pour l'heure de départ choisie.
      const snap = await getPackMeta(`hw:${trail.id}`).catch(() => null);
      if (destroyed) return;
      if (!snap) { paintUnavailable(); return; }
      paint({ samples: snap.samples, wdata: snap.wdata, aq: null, at: snap.at });
    }
  }

  load();
  document.addEventListener("sr:depart-changed", load);

  return {
    destroy() {
      destroyed = true;
      document.removeEventListener("sr:depart-changed", load);
      container.innerHTML = "";
    },
  };
}
