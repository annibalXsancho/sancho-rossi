// Sancho Rossi — écrans plein cadre fermables par Échap et par le retour matériel.
// Chaque ouverture pose une entrée d'historique ; l'écoute en capture passe avant celle de
// ui.js, pour qu'un « retour » ne ferme que l'écran du dessus, jamais la fiche dessous.
const stack = []; // { key, onClose }
let selfBacks = 0;

const swallow = (e) => e.stopImmediatePropagation();

export function openOverlay(key, onClose) {
  if (stack.some((o) => o.key === key)) return;
  stack.push({ key, onClose });
  // Après un rafraîchissement, l'entrée existe déjà : ne pas l'empiler deux fois.
  if (history.state?.srOverlay !== key) history.pushState({ ...history.state, srOverlay: key }, "");
}

export function closeOverlay(key) {
  const i = stack.findIndex((o) => o.key === key);
  if (i < 0) return;
  const [o] = stack.splice(i, 1);
  o.onClose();
  if (history.state?.srOverlay === key) { selfBacks++; history.back(); }
}

export const overlayOpen = (key) => stack.some((o) => o.key === key);

addEventListener("popstate", (e) => {
  if (selfBacks > 0) { selfBacks--; swallow(e); return; }
  const o = stack.pop();
  if (o) { o.onClose(); swallow(e); }
}, true);

addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !stack.length) return;
  swallow(e);
  closeOverlay(stack[stack.length - 1].key);
}, true);
