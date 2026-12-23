// Sancho Rossi — feuille glissante du bas d'écran. Deux crans, ouverte et réduite : le doigt
// colle, l'élan tranche, un appui sur la poignée bascule. Une seule mécanique pour l'accueil,
// le planificateur, les trains et la navigation.
//
// Le cran réduit est affaire de CSS (.sheet-collapsed) ; on lui donne seulement la hauteur à
// laisser visible, MESURÉE et tenue à jour — un nombre en dur coupait la dernière rangée.
export const isPhone = () => matchMedia("(max-width: 700px)").matches;

/**
 * panel    la feuille
 * grip     sa poignée
 * handle   autre zone qui la tire (en-tête)
 * peek     élément dont le bas marque la partie visible une fois réduite
 * enabled  la feuille glisse-t-elle sur cet écran ?
 */
export function createSheet({ panel, grip, handle, peek, enabled = isPhone }) {
  let dragging = false, moved = false, startY = 0, baseY = 0, curY = 0, maxY = 0;
  let lastY = 0, lastT = 0, vel = 0;

  const isLow = () => panel.classList.contains("sheet-collapsed");
  const peekPx = () => {
    const node = peek();
    return node?.offsetHeight ? node.offsetTop + node.offsetHeight + 12 : 0;
  };
  const measure = () => {
    const h = peekPx();
    if (h) panel.style.setProperty("--sheet-peek", `${h}px`);
  };
  const collapse = () => { measure(); panel.classList.add("sheet-collapsed"); };
  const expand = () => panel.classList.remove("sheet-collapsed");
  const toggle = () => (isLow() ? expand() : collapse());
  const setY = (y) => { curY = y; panel.style.setProperty("--sheet-y", `${y}px`); };

  // Le contenu pousse par à-coups (profil, repères, ligne d'état) : on suit la taille réelle.
  new ResizeObserver(measure).observe(panel);

  const onDown = (e) => {
    if (!enabled() || dragging) return;
    // Un appui sur un bouton ou un champ n'arme pas le glissement.
    if (e.target.closest("button, input, a") && !grip.contains(e.target)) return;
    dragging = true; moved = false;
    startY = lastY = e.clientY; lastT = performance.now(); vel = 0;
    maxY = Math.max(0, panel.offsetHeight - peekPx());
    baseY = isLow() ? maxY : 0;
    setY(baseY);
    panel.classList.add("sheet-dragging");
    grip.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e) => {
    if (!dragging) return;
    const dy = e.clientY - startY;
    if (Math.abs(dy) > 4) moved = true;
    setY(Math.min(maxY, Math.max(0, baseY + dy)));
    const now = performance.now();
    if (now > lastT) { vel = (e.clientY - lastY) / (now - lastT); lastY = e.clientY; lastT = now; }
    if (moved) e.preventDefault(); // pas de défilement de page pendant qu'on tire la feuille
  };
  const onUp = (e) => {
    if (!dragging) return;
    dragging = false;
    panel.classList.remove("sheet-dragging");
    if (!moved) { if (grip.contains(e.target)) toggle(); return; }
    // L'élan tranche ; sinon la distance parcourue décide.
    vel > 0.35 || (vel >= -0.35 && curY > maxY * 0.4) ? collapse() : expand();
  };

  // Pendant la saisie, la feuille monte : le champ et ses propositions passent au-dessus du
  // clavier. Elle redescend après coup, sinon le bouton qu'on touche se dérobe sous le doigt.
  let typed = 0;
  for (const field of panel.querySelectorAll(".search-field")) {
    field.addEventListener("focusin", () => { clearTimeout(typed); panel.classList.add("sheet-typing"); });
    field.addEventListener("focusout", () => { typed = setTimeout(() => panel.classList.remove("sheet-typing"), 300); });
  }

  grip.addEventListener("pointerdown", onDown);
  handle?.addEventListener("pointerdown", onDown);
  document.addEventListener("pointermove", onMove, { passive: false });
  document.addEventListener("pointerup", onUp);
  document.addEventListener("pointercancel", () => { dragging = false; panel.classList.remove("sheet-dragging"); });
  grip.addEventListener("keydown", (e) => {
    if (!enabled() || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    toggle();
  });

  return { collapse, expand, toggle, isLow, measure };
}
