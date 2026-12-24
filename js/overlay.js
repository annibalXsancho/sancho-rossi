// Sancho Rossi — retour du téléphone et Échap : ce qui est ouvert se ferme, un écran à la fois.
//
// Une pile des écrans ouverts, et l'historique du navigateur tenu à son image : une entrée par
// écran. Chrome saute TOUTES les entrées d'une page qui en ajoute sans geste depuis le dernier
// retour — le suivant quitterait l'appli. On réécrit donc celles qui existent déjà, et on n'en
// ajoute que s'il en manque.
const stack = []; // { key, onClose }, du dessous vers le dessus

// ---------- L'historique, à l'image de la pile ----------
let path = history.state?.srPath || []; // écrans inscrits, de la première entrée à la dernière connue
let at = path.length; // entrée courante ; 0 : la page seule
let last = at;        // dernière entrée existante
let moving = 0;       // déplacement en cours : il n'aboutit qu'au popstate
let held = true;      // démarrage : les écrans se rouvrent d'abord, on compare ensuite
let due = false;

// En différé d'un cran : fermer un volet pour en ouvrir un autre ne touche à rien.
function mirror() {
  if (due) return;
  due = true;
  queueMicrotask(() => { due = false; step(); });
}

function step() {
  const want = stack.map((o) => o.key);
  while (!held && !moving) {
    let n = 0; // entrées déjà justes
    while (n < want.length && want[n] === path[n]) n++;
    const full = n === want.length;
    const to = full || n === last ? n : n + 1;
    if (to !== at) {
      moving = setTimeout(lost, 1500);
      history.go(to - at);
    } else if (full) return;
    else {
      path = want.slice(0, n + 1);
      if (n < last) history.replaceState({ srPath: path }, "");
      else { history.pushState({ srPath: path }, ""); at = last = n + 1; }
    }
  }
}

// Déplacement sans suite : on repart de ce que dit l'entrée courante.
function lost() {
  moving = 0;
  path = history.state?.srPath || [];
  at = last = path.length;
  mirror();
}

/** Fin du démarrage : ce qui est rouvert est comparé à ce que l'historique contenait. */
export function releaseHistory() {
  held = false;
  mirror();
}

// ---------- Écrans ----------
export const overlayOpen = (key) => stack.some((o) => o.key === key);

/**
 * Déclare un écran ouvert. `onClose` le ferme ; s'il rend `false` (question restée sans
 * accord), l'écran garde sa place. `under` : l'écran sous lequel il se glisse.
 */
export function openOverlay(key, onClose, under) {
  if (overlayOpen(key)) return;
  const i = stack.findIndex((o) => o.key === under);
  stack.splice(i < 0 ? stack.length : i, 0, { key, onClose });
  mirror();
}

export function closeOverlay(key) {
  const i = stack.findIndex((o) => o.key === key);
  if (i >= 0) close(i);
  mirror();
}

function close(i) {
  const [o] = stack.splice(i, 1);
  if (o.onClose() !== false) return true;
  stack.splice(i, 0, o);
  return false;
}

addEventListener("popstate", (e) => {
  if (!e.state && location.hash) { // lien reçu : une entrée neuve, les écrans restent
    path = [];
    at = last = 0;
    return;
  }
  at = e.state?.srPath?.length || 0;
  if (moving) { clearTimeout(moving); moving = 0; }
  else for (let n = stack.length - at; n > 0 && close(stack.length - 1); n--); // retour pressé
  mirror();
});

const typing = (e) =>
  !!e.target.matches?.("input:not([type=range], [type=checkbox]), textarea, [contenteditable]");

addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  if (typing(e)) e.target.blur(); // pendant la saisie, Échap quitte d'abord le champ
  else if (stack.length) closeOverlay(stack[stack.length - 1].key);
});
