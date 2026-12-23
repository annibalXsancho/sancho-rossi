// Sancho Rossi — choix avant de télécharger une carte hors ligne : niveau de détail, fonds
// détaillés, poids estimé et place restante. Sert aux randos comme aux zones (nom en plus).
import { DEEP_LAYERS, DEEP_MAX_LAYERS, DEEP_ZOOMS, estimatePack, estimateZonePack, freeSpaceMB } from "./offline.js";
import { toast } from "./toast.js";
import { askModal } from "./modal.js";

const LAYER_LABEL = {
  plan: "Plan", topo: "Topo", satellite: "Satellite", sombre: "Sombre", trails: "Sentiers balisés",
};

// Choix par défaut : topo (courbes de niveau) + satellite (repères visuels réels) au zoom
// maximal — c'est la combinaison qui répond au retour terrain « navigation aveugle ».
const DEFAULTS = { deepLayers: ["topo", "satellite"], deepMax: 17 };

let lastChoice = null;

// Pack d'une rando (corridor) : résout { deepLayers, deepMax } ou null.
export const askPackOptions = (trail) =>
  ask({ title: "Carte hors ligne", estimate: (depth) => estimatePack(trail, depth) });

// Pack d'une zone (bbox) : résout { name, deepLayers, deepMax } ou null.
export const askZonePackOptions = (bbox) =>
  ask({ title: "Zone hors ligne", name: "Ma zone", estimate: (depth) => estimateZonePack(bbox, depth) });

// « Standard » = deepMax 0 : aucun fond approfondi, zooms 12 à 15.
const LEVELS = [{ z: 0, label: "Standard" }, { z: 16, label: "Détaillé" }, { z: 17, label: "Maximum" }]
  .filter((o) => o.z === 0 || DEEP_ZOOMS.includes(o.z));
const chip = (attr, value, label) => `<button type="button" class="chip" data-${attr}="${value}">${label}</button>`;

function ask({ title, name = null, estimate }) {
  const choice = {
    deepLayers: [...(lastChoice?.deepLayers ?? DEFAULTS.deepLayers)],
    deepMax: lastChoice?.deepMax ?? DEFAULTS.deepMax,
  };
  return askModal({
    title,
    body: `
      ${name != null ? `<div class="modal-section"><label class="field">Nom
        <input type="text" id="pack-name" maxlength="60" value="${name}" /></label></div>` : ""}
      <div class="modal-section">
        <h3>Niveau de détail</h3>
        <div class="filter-group" id="pack-zooms">${LEVELS.map((o) => chip("z", o.z, o.label)).join("")}</div>
      </div>
      <div class="modal-section" id="pack-layers-section">
        <h3>Fonds détaillés <span class="row-sub">${DEEP_MAX_LAYERS} maximum</span></h3>
        <div class="filter-group" id="pack-layers">${DEEP_LAYERS.map((n) => chip("layer", n, LAYER_LABEL[n] || n)).join("")}</div>
      </div>
      <div class="modal-section">
        <div class="stats">
          <div><span id="pack-mb">—</span><label>Poids estimé</label></div>
          <div><span id="pack-tiles">—</span><label>Tuiles</label></div>
          <div><span id="pack-free">—</span><label>Place libre</label></div>
        </div>
        <p class="muted hidden" id="pack-problem"></p>
      </div>`,
    foot: `
      <button type="button" class="btn" data-close>Annuler</button>
      <button type="button" class="btn btn-primary" id="pack-go">Télécharger</button>`,
    wire(el, done) {
      const $ = (sel) => el.querySelector(sel);
      // Reste null si le navigateur ne donne pas de lecture : aucun chiffre plutôt qu'un faux.
      let freeMB = null;
      freeSpaceMB().then((mb) => { freeMB = mb; render(); });

      function render() {
        const deep = choice.deepMax > 0 && choice.deepLayers.length > 0;
        el.querySelectorAll("[data-z]").forEach((b) => b.classList.toggle("active", +b.dataset.z === choice.deepMax));
        el.querySelectorAll("[data-layer]").forEach((b) => b.classList.toggle("active", choice.deepLayers.includes(b.dataset.layer)));
        $("#pack-layers-section").classList.toggle("is-off", choice.deepMax === 0);

        const est = estimate(deep ? choice : {});
        $("#pack-mb").textContent = `${est.mbLabel} Mo`;
        $("#pack-tiles").textContent = est.tiles.toLocaleString("fr-FR");
        $("#pack-free").textContent = freeMB == null ? "—"
          : freeMB > 1024 ? `${(freeMB / 1024).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Go` : `${Math.round(freeMB)} Mo`;

        const problem = est.overCap ? "Zone trop vaste à ce niveau de détail."
          : choice.deepMax > 0 && !choice.deepLayers.length ? "Aucun fond détaillé choisi."
          : freeMB != null && est.mb > freeMB * 0.9 ? "Place insuffisante sur cet appareil."
          : "";
        $("#pack-problem").textContent = problem;
        $("#pack-problem").classList.toggle("hidden", !problem);
        $("#pack-go").disabled = !!problem;
      }

      el.addEventListener("click", (e) => {
        const level = e.target.closest("[data-z]");
        const layer = e.target.closest("[data-layer]")?.dataset.layer;
        if (level) choice.deepMax = +level.dataset.z;
        else if (layer) {
          const i = choice.deepLayers.indexOf(layer);
          if (i >= 0) choice.deepLayers.splice(i, 1);
          else if (choice.deepLayers.length >= DEEP_MAX_LAYERS) { toast(`${DEEP_MAX_LAYERS} fonds détaillés maximum.`); return; }
          else choice.deepLayers.push(layer);
        } else return;
        render();
      });
      $("#pack-go").addEventListener("click", () => {
        lastChoice = { deepLayers: [...choice.deepLayers], deepMax: choice.deepMax };
        const depth = { deepLayers: choice.deepMax > 0 ? choice.deepLayers : [], deepMax: choice.deepMax };
        done(name != null ? { name: $("#pack-name").value.trim() || name, ...depth } : depth);
      });
      render();
    },
  });
}
