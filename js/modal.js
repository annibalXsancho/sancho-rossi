// Sancho Rossi — boîte de dialogue : une seule carcasse (titre, croix, contenu, actions). Elle
// se ferme par la croix, « Annuler », un appui à côté, Échap ou le retour du téléphone.
import { icon } from "./icons.js";
import { esc } from "./escape.js";
import { openOverlay, closeOverlay, overlayOpen } from "./overlay.js";

/** Affiche une boîte présente dans la page. `[data-close]` et l'appui à côté la ferment. */
export function showModal(el, key, onClose) {
  el.classList.remove("hidden");
  el.onclick = (e) => { if (e.target === el || e.target.closest("[data-close]")) closeOverlay(key); };
  openOverlay(key, () => { el.classList.add("hidden"); onClose?.(); });
}

export const hideModal = closeOverlay;

/**
 * Construit une boîte, la montre et rend la réponse (null si on renonce).
 * body, foot : HTML ; l'action principale est la dernière de `foot`.
 * wire(el, done) câble le contenu ; `done(réponse)` ferme.
 */
export function askModal({ title, body, foot, wire }) {
  if (overlayOpen("dialogue")) return Promise.resolve(null); // double appui
  return new Promise((resolve) => {
    let answer = null;
    const el = document.createElement("section");
    el.className = "modal";
    el.innerHTML = `
      <div class="sheet modal-card" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="panel-head">
          <h2>${esc(title)}</h2>
          <button type="button" class="icon-btn" data-close title="Fermer" aria-label="Fermer">${icon("close")}</button>
        </div>
        <div class="sheet-scroll">${body}</div>
        <div class="actions modal-foot">${foot}</div>
      </div>`;
    document.body.append(el);
    showModal(el, "dialogue", () => { el.remove(); resolve(answer); });
    wire(el, (value) => { answer = value; closeOverlay("dialogue"); });
  });
}
