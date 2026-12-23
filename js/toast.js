// Sancho Rossi — messages brefs, posés sous la barre du haut : ils ne couvrent jamais une
// action. Une vraie décision oui/non garde un confirm() natif.
import { icon } from "./icons.js";

const DEFAULT_MS = 4200;

function host() {
  let el = document.getElementById("toast-host");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast-host";
    el.className = "toast-host";
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }
  return el;
}

// Montage explicite au boot (idempotent) — appelé par main.js.
export function initToast() {
  host();
}

// toast(message, { type, duration, action }) → fonction de fermeture.
//   type: "info" | "error" | "success"
//   duration: ms avant auto-fermeture ; 0 = persistant (ex. « Mise à jour disponible »)
//   action: { label, onClick } → bouton tonal à gauche de la croix (le clic ferme puis exécute)
export function toast(message, { type = "info", duration = DEFAULT_MS, action = null } = {}) {
  const root = host();
  const el = document.createElement("div");
  el.className = `toast toast--${type}`;
  el.setAttribute("role", type === "error" ? "alert" : "status");

  const msg = document.createElement("span");
  msg.className = "toast__msg";
  msg.textContent = message;

  const close = document.createElement("button");
  close.className = "toast__close";
  close.type = "button";
  close.setAttribute("aria-label", "Fermer");
  close.innerHTML = icon("close");

  el.append(msg);
  if (action) {
    const act = document.createElement("button");
    act.className = "toast__action";
    act.type = "button";
    act.textContent = action.label;
    act.addEventListener("click", () => {
      dismiss();
      action.onClick?.();
    });
    el.append(act);
  }
  el.append(close);
  root.appendChild(el);

  let timer;
  let removed = false;
  const dismiss = () => {
    if (removed) return;
    removed = true;
    clearTimeout(timer);
    el.classList.remove("show");
    el.classList.add("leaving");
    // Retire après la transition ; filet de sécurité si transitionend ne se déclenche pas.
    const done = () => el.remove();
    el.addEventListener("transitionend", done, { once: true });
    setTimeout(done, 320);
  };

  close.addEventListener("click", dismiss);
  // Entrée à la frame suivante pour laisser la transition partir de l'état initial.
  requestAnimationFrame(() => el.classList.add("show"));
  if (duration > 0) timer = setTimeout(dismiss, duration);

  return dismiss;
}
