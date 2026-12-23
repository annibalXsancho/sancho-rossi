// Sancho Rossi — premier aperçu des transports depuis une gare ou un arrêt de la carte.
// Le point vient d'OpenStreetMap, les horaires de Transitous : on prend l'arrêt le plus proche.
import { stopsInBounds, departures, isRailStop, hhmm, modeLabel, ATTRIBUTION, ATTRIBUTION_URL } from "./transit.js";
import { haversineKm } from "./state.js";
import { esc } from "./escape.js";

async function boardHtml(kind, lat, lon) {
  const stops = await stopsInBounds([[lat - 0.003, lon - 0.0045], [lat + 0.003, lon + 0.0045]], { limit: 40 });
  const wanted = stops.filter((s) => isRailStop(s) === (kind === "train"));
  const dist = (s) => haversineKm([lat, lon], [s.lat, s.lon]);
  const stop = (wanted.length ? wanted : stops).sort((a, b) => dist(a) - dist(b))[0];
  if (!stop) return `<p class="popup-meta">Pas d'horaires connus pour cet arrêt.</p>`;
  const { rows } = await departures(stop.id, { filter: kind === "train" ? "train" : "bus", n: 6 });
  if (!rows.length) return `<p class="popup-meta">Aucun départ annoncé prochainement.</p>`;
  const day = (iso) => new Date(iso).toLocaleDateString("fr-FR", { weekday: "short" });
  const today = day(new Date().toISOString());
  return `<ul class="stop-rows">${rows.slice(0, 5).map((r) => `
      <li><strong>${day(r.time) === today ? "" : `${esc(day(r.time))} `}${hhmm(r.time, r.tz || stop.tz)}</strong>
      <span>${esc(r.line || modeLabel(r.mode))} → ${esc(r.to)}${r.cancelled ? " · supprimé" : ""}</span></li>`).join("")}</ul>
    <p class="popup-meta">Depuis « ${esc(stop.name)} » · <a href="${ATTRIBUTION_URL}" target="_blank" rel="noopener">${ATTRIBUTION}</a></p>`;
}

// Délégation : les bulles de la carte sont créées et détruites par MapLibre.
export function initStopBoard() {
  document.addEventListener("click", async (e) => {
    const btn = e.target.closest?.(".stop-board-btn");
    if (!btn) return;
    const box = btn.closest(".stop-board");
    const { stop: kind, lat, lon } = btn.dataset;
    btn.disabled = true;
    btn.textContent = "Recherche…";
    try {
      box.innerHTML = await boardHtml(kind, Number(lat), Number(lon));
    } catch {
      btn.disabled = false;
      btn.textContent = navigator.onLine ? "Horaires indisponibles · réessayer" : "Hors connexion · réessayer";
    }
  }, true);
}
