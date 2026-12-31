// Sancho Rossi — le plan de marche envoyé aux proches : étapes, heures estimées, message.
// Fonctions PURES. Rien n'y promet un suivi : un message parti ne se met plus à jour.
import { hikeHours, computeGain, computeLoss, fmtDuration } from "./metrics.js";

// Heures de marche écoulées à chaque kilomètre, au rythme du profil s'il est connu.
function paceOf({ totalKm, hours, profile }) {
  const usable = profile?.length > 1 ? profile : null;
  const effort = (km) => {
    const eles = usable.filter((p) => p.km <= km + 1e-6).map((p) => p.ele);
    return hikeHours(km, eles.length > 1 ? computeGain(eles) : 0, eles.length > 1 ? computeLoss(eles) : 0);
  };
  const whole = usable ? effort(totalKm) : 0;
  return (km) => (whole > 0 ? effort(km) / whole : km / totalKm) * hours;
}

export const NIGHT_RESUME = "08:00";

/** Où couper la marche en deux jours égaux en effort : le kilomètre proposé pour la nuit. */
export function halfwayKm({ totalKm, hours, profile = null }) {
  const pace = paceOf({ totalKm, hours, profile });
  let lo = 0, hi = totalKm;
  for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (pace(mid) < hours / 2) lo = mid; else hi = mid; }
  return Math.round(lo * 10) / 10;
}

/** Première occurrence de l'heure « HH:MM » après `ms`. */
export function nextTime(ms, time) {
  const [h, m] = (time || NIGHT_RESUME).split(":").map(Number);
  const d = new Date(ms);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= ms) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/**
 * La nuit sur le tracé : `night` = { km, time } (kilomètre du bivouac, heure de reprise).
 * Renvoie { km, h, arriveMs, resumeMs, endMs }, ou null sans nuit ni durée connue.
 */
export function splitNight({ departMs, totalKm, hours, profile = null, night }) {
  if (!night || !departMs || !(hours > 0) || !(night.km > 0) || !(night.km < totalKm)) return null;
  const h = paceOf({ totalKm, hours, profile: profile?.length > 1 ? profile : null })(night.km);
  const arriveMs = departMs + Math.round(h * 3600000), resumeMs = nextTime(arriveMs, night.time);
  return { km: night.km, h, arriveMs, resumeMs, endMs: resumeMs + Math.round((hours - h) * 3600000) };
}

// `profile` : [{ km, ele }] croissant, facultatif. `steps` : étapes choisies [{ label, kmEnd }].
export function timeline({ departMs, totalKm, hours, profile = null, steps = null, night = null }) {
  if (!departMs || !(totalKm > 0) || !(hours > 0)) return [];
  const usable = profile?.length > 1 ? profile : null;
  const pace = paceOf({ totalKm, hours, profile });
  const camp = splitNight({ departMs, totalKm, hours, profile, night });
  // Après le bivouac, l'horloge repart de l'heure de reprise.
  const at = (km) => {
    const h = pace(km), rest = camp && km > camp.km;
    return rest ? camp.resumeMs + Math.round((h - camp.h) * 3600000) : departMs + Math.round(h * 3600000);
  };

  let marks = (steps || []).filter((s) => s.kmEnd > 0 && s.kmEnd < totalKm).map((s) => ({ label: s.label || "Étape", km: s.kmEnd }));
  if (!marks.length) {
    marks = camp ? [] : [{ label: "Mi-parcours", km: totalKm / 2 }];
    if (usable) {
      const top = usable.reduce((a, b) => (b.ele > a.ele ? b : a));
      const far = (km) => Math.abs(top.km - km) > totalKm * 0.1;
      if (far(0) && far(totalKm)) {
        const high = { label: `Point haut (${Math.round(top.ele)} m)`, km: top.km };
        marks = camp || far(totalKm / 2) ? [...marks, high] : [high];
      }
    }
  }
  if (camp) marks.push({ label: "Bivouac", km: camp.km, camp: true });
  return [...marks.sort((a, b) => a.km - b.km), { label: "Arrivée", km: totalKm }].flatMap((m) => [
    { ...m, t: at(m.km) },
    ...(m.camp ? [{ label: "Reprise", km: m.km, t: camp.resumeMs, resume: true }] : []),
  ]);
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

export function planText({ trail, gain, hours, departMs, retourMs, steps = [], start, camp = null, lastPos, now = Date.now(), topic, alertH }) {
  const when = (ms) => (ms ? `${day(ms)} à ${hm(ms)}` : "(à préciser)");
  const place = [trail.location, trail.region].filter(Boolean).join(", ");
  const facts = [
    trail.distance ? `${km(trail.distance)} km` : "",
    gain ? `${Math.round(gain)} m D+` : "",
    hours ? `${fmtDuration(hours)} de marche` : "",
    camp || trail.bivouac ? "nuit en bivouac" : "",
  ].filter(Boolean).join(" · ");
  return [
    "PLAN DE MARCHE — Sancho Rossi",
    `Itinéraire : ${trail.name}${place ? ` (${place})` : ""}`,
    facts,
    `Départ : ${when(departMs)}`,
    `Retour prévu : ${when(retourMs)}`,
    start ? `Point de départ : ${link(start[0], start[1])}` : "",
    steps.length ? "Étapes (heures estimées, hors pauses) :" : "",
    ...steps.map((s) => `- ${camp ? `${new Date(s.t).toLocaleDateString("fr-FR", { weekday: "short" })} ` : ""}${hm(s.t)} : ${s.label}, km ${km(s.km)}`),
    camp ? `Lieu de la nuit : ${link(camp[0], camp[1])}` : "",
    lastPos
      ? `Ma dernière position connue : ${link(lastPos.lat, lastPos.lon)} (relevée le ${when(lastPos.ts)}, il y a ${age(now - lastPos.ts)} à l'envoi, ±${lastPos.acc} m)`
      : "Ma dernière position connue : non disponible",
    "Position non actualisée : aucun envoi automatique.",
    `Alerte si retour non confirmé : https://ntfy.sh/${topic} (seulement si mon téléphone est allumé, connecté, appli ouverte).`,
    `Sans nouvelles ${alertH} h après le retour prévu, même sans notification : appeler le 112 et lire ce message.`,
  ].filter(Boolean).join("\n");
}
