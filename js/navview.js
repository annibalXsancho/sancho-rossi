// Sancho Rossi — onglet Navigation : session en cours, mes itinéraires, calques.
// Re-rendu complet à chaque affichage de l'onglet (switchTab) : c'est aussi ce qui
// resynchronise les calques si l'utilisateur les a changés depuis le panneau carte.
import { esc } from "./escape.js";
import { state, gainOf } from "./state.js";
import { initNav, startNavigation, endOuting, setPrimal, navSession } from "./nav.js";
import { switchTab } from "./ui.js";
import { layersConfig, applyLayer, LAYER_META } from "./map.js";
import { renderDetail } from "./detail.js";
import { hasPack, packInfo } from "./offline.js";
import { renameImported, deleteImported } from "./trails.js";
import { openPlannerForEdit } from "./planner.js";
import { toast } from "./toast.js";
import { renderPlacesList } from "./places.js";
import { emptyState, icon } from "./icons.js";
import { fmtKm } from "./metrics.js";

// Gestes sur « Mes itinéraires » :
//   glisser vers la gauche   révèle la corbeille
//   maintenir (appui long)   deux boutons : renommer, modifier le tracé
//   toucher                  ouvre la fiche
const DEL_W = 76;             // largeur de la corbeille révélée par le glissement
const LONG_PRESS_MS = 450;    // durée d'appui avant les boutons
const AXIS_THRESHOLD = 8;     // px avant de trancher entre glissement horizontal et défilement

// Un seul itinéraire « ouvert » à la fois (glissé OU boutons affichés).
let openItem = null;

function closeOpenItem() {
  if (!openItem) return;
  openItem.style.removeProperty("--x");
  openItem.querySelector(".itin-card")?.classList.remove("quick-open");
  openItem._open = false;
  openItem = null;
}

// Fermer l'itinéraire ouvert dès qu'on touche ailleurs (capture : avant les gestes de ligne).
document.addEventListener("pointerdown", (e) => {
  if (openItem && !openItem.contains(e.target)) closeOpenItem();
}, true);

let elapsedTimer = null;

function fmtElapsed(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
}

// ---------- Session en cours ----------
function renderSession() {
  const host = document.getElementById("nav-session");
  clearInterval(elapsedTimer);
  elapsedTimer = null;

  const s = navSession();
  if (!s) { host.innerHTML = ""; return; }

  host.innerHTML = `
    <div class="settings-group">
      <div class="section-head"><h3>En cours</h3><span class="muted" id="nav-session-elapsed"></span></div>
      <p>${esc(s.name)}</p>
      <div class="stats">
        <div><span>${fmtKm(s.lastM?.done)}<small> km</small></span><label>Parcourus</label></div>
        <div><span>${fmtKm(s.lastM?.remaining)}<small> km</small></span><label>Restants</label></div>
        <div><span>${fmtKm(s.total)}<small> km</small></span><label>Total</label></div>
      </div>
      <div class="actions">
        <button type="button" class="btn btn-round" id="navview-primal" title="Primal mode" aria-label="Primal mode">${icon("primal")}</button>
        <button type="button" class="btn" id="navview-stop">Terminer</button>
        <button type="button" class="btn btn-primary" id="navview-map">Voir la carte</button>
      </div>
    </div>`;

  const tick = () => {
    const cur = navSession();
    if (!cur || state.view !== "itineraires") { clearInterval(elapsedTimer); elapsedTimer = null; return; }
    const el = document.getElementById("nav-session-elapsed");
    if (el) el.textContent = fmtElapsed(Date.now() - cur.startedAt);
  };
  tick();
  elapsedTimer = setInterval(tick, 30000);

  document.getElementById("navview-map").addEventListener("click", () => switchTab("carte"));
  document.getElementById("navview-primal").addEventListener("click", () => {
    switchTab("carte");
    setPrimal(true);
  });
  document.getElementById("navview-stop").addEventListener("click", () => {
    if (!confirm("Terminer la navigation en cours ?")) return;
    endOuting();
    renderNavView();
  });
}

// Le bouton GPX du bandeau n'existe pas sur téléphone : même sélecteur de fichier.
const importGpx = () => document.getElementById("gpx-file-input").click();

// ---------- Mes itinéraires (créés au planificateur ou importés en GPX) ----------
function renderTrails() {
  const host = document.getElementById("navview-trails");
  const trails = state.imported;
  openItem = null; // le DOM va être remplacé : aucun élément « ouvert » ne survit

  if (!trails.length) {
    host.innerHTML = emptyState("signpost", "Aucune randonnée.") + `
      <div class="actions">
        <button type="button" class="btn" id="navview-gpx">Importer un GPX</button>
        <button type="button" class="btn btn-primary" id="navview-plan">Créer</button>
      </div>`;
    document.getElementById("navview-plan").addEventListener("click", () => {
      switchTab("carte");
      document.getElementById("sheet-planner").click();
    });
    document.getElementById("navview-gpx").addEventListener("click", importGpx);
    return;
  }

  host.innerHTML = trails.map((t) => {
    const g = gainOf(t);
    const stats = [
      `${fmtKm(t.distance)} km`,
      g != null ? `${Math.round(g).toLocaleString("fr-FR")} m D+` : null,
      t.duration && t.duration !== "—" ? esc(t.duration) : null,
      hasPack(t.id) ? (packInfo(t.id).incomplete ? "carte incomplète" : "hors ligne") : null,
    ].filter(Boolean).join(" · ");
    return `
      <div class="itin-item" data-id="${esc(t.id)}">
        <button type="button" class="itin-del" data-del="${esc(t.id)}" aria-label="Supprimer l'itinéraire" title="Supprimer">${icon("trash")}</button>
        <div class="row itin-card">
          <span class="row-main"><span class="itin-name">${esc(t.name)}</span><span class="row-sub">${stats}</span></span>
          <button type="button" class="btn btn-sm navview-go" data-go="${esc(t.id)}">Suivre</button>
          <span class="itin-quick">
            <button type="button" class="icon-btn" data-act="rename" aria-label="Renommer" title="Renommer">${icon("pencil")}</button>
            <button type="button" class="icon-btn" data-act="edit" aria-label="Modifier le tracé" title="Modifier le tracé">${icon("trail")}</button>
          </span>
        </div>
      </div>`;
  }).join("") + `<button type="button" class="btn btn-block" id="navview-gpx">Importer un GPX</button>`;

  document.getElementById("navview-gpx").addEventListener("click", importGpx);
  host.querySelectorAll(".navview-go").forEach((b) =>
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      // nav.js est chargé (import statique de ce module), mais son câblage HUD (S11,
      // lazy-load) ne l'est peut-être pas encore si on n'est jamais passé par le boot
      // resume / « Suivre ce tracé » de la fiche.
      initNav();
      startNavigation(b.dataset.go);
    })
  );
  host.querySelectorAll(".itin-item").forEach((item) =>
    bindItemGestures(item, trails.find((t) => t.id === item.dataset.id))
  );
}

// Trois gestes sur une même ligne, sans se marcher dessus :
//   tap → fiche ; appui long → bulles renommer/modifier ; glissé gauche → poubelle.
// On tranche l'axe (horizontal = glissement, vertical = scroll) au premier mouvement franc.
function bindItemGestures(item, trail) {
  if (!trail) return;
  const card = item.querySelector(".itin-card");
  let startX = 0, startY = 0, axis = null, longFired = false, moved = false, baseX = 0, curX = 0;
  let timer = null;

  const clearTimer = () => { clearTimeout(timer); timer = null; };
  // La ligne et la corbeille glissent ensemble (`--x`, lu par le CSS).
  const setX = (x) => { curX = x; item.style.setProperty("--x", `${x}px`); };

  const openQuick = () => {
    longFired = true;
    clearTimer();
    if (openItem && openItem !== item) closeOpenItem();
    if (navigator.vibrate) navigator.vibrate(12);
    card.classList.add("quick-open");
    openItem = item; item._open = true;
  };

  card.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".navview-go") || e.target.closest(".itin-quick") || e.target.isContentEditable) return;
    startX = e.clientX; startY = e.clientY;
    axis = null; moved = false; longFired = false;
    // Reprend depuis l'état glissé si la ligne est déjà ouverte en mode poubelle.
    baseX = (item._open && !card.classList.contains("quick-open")) ? -DEL_W : 0;
    clearTimer();
    timer = setTimeout(openQuick, LONG_PRESS_MS);
    card.setPointerCapture?.(e.pointerId);
  });

  card.addEventListener("pointermove", (e) => {
    const dx = e.clientX - startX, dy = e.clientY - startY;
    if (axis === null) {
      if (Math.abs(dx) < AXIS_THRESHOLD && Math.abs(dy) < AXIS_THRESHOLD) return;
      axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      clearTimer(); // dès qu'on bouge, plus d'appui long
      if (axis === "x") {
        card.classList.remove("quick-open");
        if (openItem && openItem !== item) closeOpenItem();
        item.classList.add("dragging");
      } else return; // scroll vertical : on laisse la page défiler
    }
    if (axis !== "x") return;
    moved = true;
    e.preventDefault();
    setX(Math.max(-DEL_W, Math.min(0, baseX + dx))); // glissement borné, uniquement vers la gauche
  });

  const finish = (e) => {
    clearTimer();
    card.releasePointerCapture?.(e.pointerId);
    if (axis === "x") {
      item.classList.remove("dragging");
      const open = curX < -DEL_W / 2;
      setX(open ? -DEL_W : 0);
      item._open = open;
      if (open) { if (openItem && openItem !== item) closeOpenItem(); openItem = item; }
      else if (openItem === item) openItem = null;
    }
    axis = null;
  };
  card.addEventListener("pointerup", finish);
  card.addEventListener("pointercancel", finish);

  // Clic droit (desktop) : équivalent de l'appui long, sans menu natif.
  card.addEventListener("contextmenu", (e) => { e.preventDefault(); openQuick(); });

  card.addEventListener("click", (e) => {
    if (e.target.closest(".navview-go") || e.target.closest(".itin-quick") || e.target.isContentEditable) return;
    if (longFired) { longFired = false; return; } // l'appui long a déjà agi
    if (moved) { moved = false; return; }         // c'était un glissement
    if (item._open) { closeOpenItem(); return; }  // referme la ligne ouverte
    renderDetail(trail.id);
  });

  // Bulles d'action (appui long)
  item.querySelector('[data-act="rename"]').addEventListener("click", (e) => {
    e.stopPropagation();
    startInlineRename(item, trail);
  });
  item.querySelector('[data-act="edit"]').addEventListener("click", (e) => {
    e.stopPropagation();
    closeOpenItem();
    openPlannerForEdit(trail);
  });

  // Poubelle révélée par le glissement. On agit sur `pointerup` (et non `click`) :
  // après un glissement, le navigateur annule souvent le premier `click` synthétisé —
  // c'est ce qui obligeait à taper deux fois. `pointerup` se déclenche dès le premier
  // relâchement ; un garde empêche la double-suppression (pointerup + click éventuel).
  const delBtn = item.querySelector("[data-del]");
  let deleting = false;
  const doDelete = (e) => {
    e.stopPropagation();
    if (deleting) return;
    deleting = true;
    setX(-item.offsetWidth); // la ligne sort par la gauche, puis on supprime
    setTimeout(() => {
      openItem = null;
      deleteImported(trail.id);
      renderNavView();
      toast("Itinéraire supprimé.");
    }, 170);
  };
  delBtn.addEventListener("pointerup", doDelete);
  delBtn.addEventListener("click", doDelete); // repli desktop (souris) ; dédupliqué par le garde
}

// Renommage en place : le titre de la ligne devient éditable (Entrée/clic-ailleurs valide,
// Échap annule). Même geste que la fiche — un seul champ, pas de boîte de dialogue.
function startInlineRename(item, trail) {
  const card = item.querySelector(".itin-card");
  card.classList.remove("quick-open");
  if (openItem === item) openItem = null;

  const strong = card.querySelector(".itin-name");
  if (!strong || strong.isContentEditable) return;
  const original = trail.name;
  strong.setAttribute("contenteditable", "plaintext-only");
  strong.classList.add("editing");
  strong.focus();
  const range = document.createRange();
  range.selectNodeContents(strong);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    strong.removeEventListener("keydown", onKey);
    strong.removeEventListener("blur", onBlur);
    strong.removeAttribute("contenteditable");
    strong.classList.remove("editing");
    const next = strong.textContent.trim();
    if (commit && next && next !== original && renameImported(trail.id, next)) {
      toast("Itinéraire renommé.", { type: "success" });
      renderNavView();
    } else {
      strong.textContent = original; // annulation ou nom vide/inchangé
    }
  };
  const onKey = (e) => {
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  };
  const onBlur = () => finish(true);
  strong.addEventListener("keydown", onKey);
  strong.addEventListener("blur", onBlur);
}

// ---------- Calques ----------
// Rangées générées depuis layersConfig ; libellés et bornes d'opacité repris du panneau
// carte (source unique dans index.html). applyLayer resynchronise les deux interfaces.
export function renderLayers() {
  const host = document.getElementById("navview-layers");
  host.innerHTML = Object.keys(layersConfig).map((name) => {
    const cfg = layersConfig[name];
    const label = LAYER_META[name]?.label || name;
    const min = LAYER_META[name]?.min || 15;
    return `
      <div class="row layer-row${cfg.on ? " active" : ""}" data-layer="${name}">
        <span class="row-main">${label}</span>
        <label class="switch"><input type="checkbox" aria-label="${label}" ${cfg.on ? "checked" : ""} /><span class="slider-sw"></span></label>
        <input type="range" class="layer-op" min="${min}" max="100" value="${cfg.op}" aria-label="Opacité ${label}" />
      </div>`;
  }).join("");

  host.querySelectorAll(".layer-row").forEach((row) => {
    const name = row.dataset.layer;
    row.querySelector("input[type=checkbox]").addEventListener("change", (e) => {
      layersConfig[name].on = e.target.checked;
      applyLayer(name);
    });
    row.querySelector(".layer-op").addEventListener("input", (e) => {
      layersConfig[name].op = Number(e.target.value);
      applyLayer(name);
    });
  });
}

export function renderNavView() {
  renderSession();
  renderTrails();
  renderPlacesList(); // lieux épinglés (S-V3-LIEUX) — rendu par places.js, qui les détient
}
