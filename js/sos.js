// Sancho Rossi — relevé GPS et message d'urgence. Fonctions PURES (ni DOM ni stockage), testées.

const WALK_MS = 1.5; // un marcheur s'éloigne d'autant de son dernier point, chaque seconde

/**
 * Le meilleur des deux relevés { acc (m), ts (ms) } : un point vieillit, son incertitude
 * grandit avec la distance qu'on a pu parcourir depuis. Un ±2 000 m d'antenne ne remplace donc
 * pas le ±10 m d'il y a une minute, mais le remplacera au bout d'une demi-heure.
 */
export function betterFix(prev, next) {
  if (!prev || !(prev.ts <= next.ts)) return next;
  return next.acc <= prev.acc + (WALK_MS * (next.ts - prev.ts)) / 1000 ? next : prev;
}

const link = (p) => `https://maps.google.com/?q=${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
const when = (ms) => new Date(ms).toLocaleString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** `route` : { name, km, total } de la rando en cours. `urgent` faux : simple partage de position. */
export function sosText(p, { name = "", route = null, urgent = true } = {}) {
  const km = (v) => v.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
  const head = urgent ? `SOS${name ? ` de ${name}` : ""}. J'ai besoin d'aide.` : name ? `Position de ${name}.` : "";
  const place = p
    ? `Position : ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)} (±${p.acc} m${p.alt != null ? `, altitude ${p.alt} m` : ""}), relevée le ${when(p.ts)}. ${link(p)}`
    : "Position GPS inconnue pour l'instant.";
  const on = route?.name
    ? `Itinéraire : ${route.name}${route.km != null ? `, km ${km(route.km)}${route.total ? ` sur ${km(route.total)}` : ""}` : ""}.` : "";
  return [head, place, on].filter(Boolean).join("\n");
}

/**
 * Lien SMS. iOS sépare le texte par « & », Android par « ? » : l'inverse ouvre un message vide.
 * Le numéro perd ses espaces, qui feraient échouer l'ouverture.
 */
export function smsLink(addr, text, ua = "", touch = 0) {
  const ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1);
  return `sms:${(addr || "").replace(/[^\d+]/g, "")}${ios ? "&" : "?"}body=${encodeURIComponent(text)}`;
}
