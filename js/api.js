// Sancho Rossi — appels API partagés (Overpass, Open-Meteo Elevation)
import { state, trackOf, sampleTrack } from "./state.js";
import { putMeta } from "./storage.js";
import { fetchRetry } from "./net.js";
import { computeGain, computeLoss } from "./metrics.js";

// Interrogation Overpass avec miroir de secours en cas de saturation (429).
// Chaque miroir est retenté une fois (backoff sur 429/5xx) avant de basculer sur le suivant.
export async function overpassFetch(query) {
  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
  ];
  let lastErr;
  for (const url of endpoints) {
    try {
      const res = await fetchRetry(url, {
        method: "POST",
        body: "data=" + encodeURIComponent(query),
        timeout: 25000,
        retries: 1,
      });
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      // Overpass répond 200 avec un résultat tronqué quand il expire ou manque de mémoire.
      if (/runtime error/i.test(data.remark || "")) throw new Error(data.remark);
      return data;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

// ---------- Altitudes réelles (API Open-Meteo Elevation) ----------
const ELEV_V = 2;
export async function ensureElevation(trail) {
  if (trail.eles?.length > 1) return trail.eles;
  // `v: 2` = relevé à intervalles réguliers en distance. Un relevé plus ancien est refait
  // quand le réseau le permet, et sert tel quel sinon.
  const old = state.elev[trail.id];
  if (old?.v === ELEV_V) return old.eles;
  // Profil calculé sur le fil principal du tracé (chaîné), pas sur les segments épars
  const pts = sampleTrack(trail.mainline || trackOf(trail));
  const url =
    `https://api.open-meteo.com/v1/elevation` +
    `?latitude=${pts.map((p) => p[0].toFixed(5)).join(",")}` +
    `&longitude=${pts.map((p) => p[1].toFixed(5)).join(",")}`;
  let eles;
  try {
    const res = await fetchRetry(url);
    if (!res.ok) throw new Error(`Elevation ${res.status}`);
    eles = (await res.json()).elevation;
  } catch (err) {
    if (old) return old.eles;
    throw err;
  }

  // Sur un très long tracé, 100 points sautent des cols entiers : mieux vaut « inconnu »
  // qu'un dénivelé très sous-estimé.
  const coarse = trail.distance > 80;
  state.elev[trail.id] = {
    v: ELEV_V, eles, gain: coarse ? null : computeGain(eles), loss: coarse ? null : computeLoss(eles),
    max: Math.round(Math.max(...eles)),
  };
  putMeta("elev", state.elev);
  return eles;
}
