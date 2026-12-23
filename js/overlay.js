// Sancho Rossi — retour matériel et Échap : ce qui est ouvert se ferme, un écran à la fois.
//
// Chaque ouverture pose une entrée d'historique. Volets et plein écran passent par
// openOverlay/closeOverlay ; la fiche, « Avant de partir » et le bilan gèrent leur propre
// entrée (ui.js) mais avec les mêmes pushEntry/dropEntries, pour rester dans la file.
const stack = []; // { key, onClose }

// ---------- Historique : une opération à la fois ----------
// Un retour provoqué par l'appli aboutit PLUS TARD : une entrée poussée entre-temps serait
// dépilée à sa place, et l'écran qu'on vient d'ouvrir se refermerait aussitôt. Chaque étape
// attend donc la précédente, et lit l'état de l'historique au moment où elle s'exécute.
const queue = [];
let going = 0; // retour en cours : minuterie de secours si aucun popstate n'arrive

function run() {
  while (!going && queue.length) {
    const delta = queue.shift()();
    if (delta) { going = setTimeout(landed, 700); history.go(delta); }
  }
}
function landed() { clearTimeout(going); going = 0; run(); }

/** Ajoute une entrée. `entry` : l'état, ou une fonction de l'état courant (null = rien à faire). */
export function pushEntry(entry) {
  queue.push(() => {
    const next = typeof entry === "function" ? entry(history.state) : entry;
    if (next) history.pushState(next, "");
  });
  run();
}

/** Dépile ses propres entrées : `count(état)` dit combien. */
export function dropEntries(count) {
  queue.push(() => -count(history.state) || 0);
  run();
}

// Entrée d'un écran qui n'est plus ouvert (page rafraîchie) : sautée, sinon « retour » ne ferait rien.
export const dropOrphan = () =>
  dropEntries((s) => (s?.srOverlay && !overlayOpen(s.srOverlay) ? 1 : 0));

// ---------- Écrans ----------
export const overlayOpen = (key) => stack.some((o) => o.key === key);

export function openOverlay(key, onClose) {
  if (overlayOpen(key)) return;
  stack.push({ key, onClose });
  // Après un rafraîchissement, l'entrée existe déjà : ne pas l'empiler deux fois.
  pushEntry((s) => (overlayOpen(key) && s?.srOverlay !== key ? { ...s, srOverlay: key } : null));
}

export function closeOverlay(key) {
  const i = stack.findIndex((o) => o.key === key);
  if (i < 0) return;
  const [o] = stack.splice(i, 1);
  o.onClose();
  if (!overlayOpen(key)) dropEntries((s) => (s?.srOverlay === key ? 1 : 0)); // la fermeture a pu être refusée
}

/** Pendant la saisie, Échap quitte d'abord le champ. */
export const typing = (e) =>
  !!e.target.matches?.("input:not([type=range], [type=checkbox]), textarea, [contenteditable]");

// En capture : passe avant l'écoute de ui.js, pour qu'un « retour » ne ferme que l'écran du
// dessus, jamais la fiche dessous.
addEventListener("popstate", (e) => {
  setTimeout(dropOrphan);
  if (going) { e.stopImmediatePropagation(); landed(); return; } // retour provoqué par l'appli
  const top = stack[stack.length - 1];
  // On arrive sur l'entrée de l'écran du dessus : ce qui vient d'être dépilé était posé
  // par-dessus lui (fiche ouverte depuis un aperçu) — ui.js s'en charge.
  if (!top || e.state?.srOverlay === top.key) return;
  e.stopImmediatePropagation();
  stack.pop();
  top.onClose();
}, true);

addEventListener("keydown", (e) => {
  const top = stack[stack.length - 1];
  if (e.key !== "Escape" || !top || history.state?.srOverlay !== top.key || typing(e)) return;
  e.stopImmediatePropagation();
  closeOverlay(top.key);
}, true);
