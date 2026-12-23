// Sancho Rossi — le plan de marche envoyé aux proches : étapes, heures estimées, message.
// Fonctions PURES. Rien n'y promet un suivi : un message parti ne se met plus à jour.
import { hikeHours, computeGain, computeLoss, fmtDuration } from "./metrics.js";

// `profile` : [{ km, ele }] croissant, facultatif. `steps` : étapes choisies [{ label, kmEnd }].
export function timeline({ departMs, totalKm, hours, profile = null, steps = null }) {
  if (!departMs || !(totalKm > 0) || !(hours > 0)) return [];
  const usable = profile?.length > 1 ? profile : null;
  const effort = (km) => {
    const eles = usable.filter((p) => p.km <= km + 1e-6).map((p) => p.ele);
    return hikeHours(km, eles.length > 1 ? computeGain(eles) : 0, eles.length > 1 ? computeLoss(eles) : 0);
  };
  const whole = usable ? effort(totalKm) : 0;
  const at = (km) => departMs + Math.round((whole > 0 ? effort(km) / whole : km / totalKm) * hours * 3600000);

  let marks = (steps || []).filter((s) => s.kmEnd > 0 && s.kmEnd < totalKm).map((s) => ({ label: s.label || "Étape", km: s.kmEnd }));
  if (!marks.length) {
    marks = [{ label: "Mi-parcours", km: totalKm / 2 }];
    if (usable) {
      const top = usable.reduce((a, b) => (b.ele > a.ele ? b : a));
      const far = (km) => Math.abs(top.km - km) > totalKm * 0.1;
      if (far(0) && far(totalKm)) {
        const high = { label: `Point haut (${Math.round(top.ele)} m)`, km: top.km };
        marks = far(totalKm / 2) ? [...marks, high] : [high];
      }
    }
  }
  return [...marks.sort((a, b) => a.km - b.km), { label: "Arrivée", km: totalKm }].map((m) => ({ ...m, t: at(m.km) }));
}

const hm = (ms) => new Date(ms).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }).replace(":", " h ");
const day = (ms) => new Date(ms).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const link = (lat, lon) => `https://maps.google.com/?q=${lat.toFixed(5)},${lon.toFixed(5)}`;
const km = (v) => v.toLocaleString("fr-FR", { maximumFractionDigits: 1 });

export function age(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 1) return "moins d'une minute";
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
  return `${Math.floor(min / 1440)} jours`;
}

export function planText({ trail, gain, hours, departMs, retourMs, steps = [], start, lastPos, now = Date.now(), topic, alertH }) {
  const when = (ms) => (ms ? `${day(ms)} à ${hm(ms)}` : "(à préciser)");
  const place = [trail.location, trail.region].filter(Boolean).join(", ");
  const facts = [
    trail.distance ? `${km(trail.distance)} km` : "",
    gain ? `${Math.round(gain)} m D+` : "",
    hours ? `${fmtDuration(hours)} de marche` : "",
    trail.bivouac ? "nuit en bivouac" : "",
  ].filter(Boolean).join(" · ");
  return [
    "PLAN DE MARCHE — Sancho Rossi",
    `Itinéraire : ${trail.name}${place ? ` (${place})` : ""}`,
    facts,
    `Départ : ${when(departMs)}`,
    `Retour prévu : ${when(retourMs)}`,
    start ? `Point de départ : ${link(start[0], start[1])}` : "",
    steps.length ? "Étapes (heures estimées, sans les pauses) :" : "",
    ...steps.map((s) => `- ${hm(s.t)} : ${s.label}, km ${km(s.km)}`),
    lastPos
      ? `Ma dernière position connue : ${link(lastPos.lat, lastPos.lon)} (relevée le ${when(lastPos.ts)}, il y a ${age(now - lastPos.ts)} à l'envoi, ±${lastPos.acc} m)`
      : "Ma dernière position connue : non disponible",
    "Ce message ne se met pas à jour tout seul : aucune position ne part automatiquement, surtout téléphone éteint.",
    `Canal d'alerte : https://ntfy.sh/${topic} (application ou site ntfy). Une alerte y part si je n'ai pas confirmé mon retour, mais seulement si mon téléphone est allumé, connecté, et l'appli ouverte : ne compte pas uniquement dessus.`,
    `Sans nouvelles de moi ${alertH} h après l'heure de retour prévue, même sans aucune notification, appelle les secours : 112 (numéro d'urgence européen, secours en montagne inclus) en leur lisant ce message.`,
  ].filter(Boolean).join("\n");
}
