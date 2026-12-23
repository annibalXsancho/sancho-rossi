// Sancho Rossi — accueil de la carte : quatre actions, les idées du week-end (recommend.js) et
// les itinéraires de la zone (trails.js). Feuille glissante sur téléphone, volet flottant
// repliable sur ordinateur.
import { openFilters } from "./filters.js";
import { buildZonePack, packWarning } from "./offline.js";
import { toast } from "./toast.js";
import { createSheet, isPhone } from "./sheet.js";

const el = (id) => document.getElementById(id);

// Télécharger une ZONE hors-ligne (S-V2-PACKS-ZONE) : cadrage rectangle → choix
// calques/zoom → build avec chip de progression. Lancé depuis la feuille Explorer.
async function startZoneDownload() {
  // zoneselect.js + packdialog.js (~20 ko) chargés à la demande (S11) : cet écran n'est
  // atteint qu'après un tap explicite sur « Télécharger une zone ».
  const [{ selectZone, runZonePackJob }, { askZonePackOptions }] = await Promise.all([
    import("./zoneselect.js"),
    import("./packdialog.js"),
  ]);
  const bbox = await selectZone();
  if (!bbox) return;
  const opts = await askZonePackOptions(bbox);
  if (!opts) return;
  const { name, deepLayers, deepMax } = opts;
  const { result, err } = await runZonePackJob({
    label: name,
    job: (onProgress, shouldStop) =>
      buildZonePack(name, bbox, { deepLayers, deepMax }, onProgress, { shouldStop }),
  });
  if (err) toast(`Téléchargement incomplet : ${err.message}`, { type: "error" });
  else if (result === null) toast("Téléchargement interrompu (Mes randos).");
  else if (result.incomplete) toast(packWarning(result), { type: "error" });
  else toast(`Zone « ${name} » prête hors-ligne.`, { type: "success" });
}

export function initExplorer() {
  const panel = el("results-panel");
  const edgeToggle = el("panel-edge-toggle");

  // « Créer », « Boucle » et « Randos de la zone » sont câblés par leurs modules (planner.js,
  // loops.js, catalog.js).
  el("sheet-filters").addEventListener("click", openFilters);
  // transit.js + trains.js chargés à la demande : rien à faire dans le démarrage.
  el("sheet-trains").addEventListener("click", async () => {
    const m = await import("./trains.js");
    m.initTrains();
    m.openTrains();
  });
  el("btn-pack-zone")?.addEventListener("click", startZoneDownload);

  const actions = panel.querySelector(".sheet-actions");
  const sheet = createSheet({ panel, grip: el("sheet-grip"), handle: actions, peek: () => actions });

  edgeToggle.addEventListener("click", () =>
    edgeToggle.classList.toggle("collapsed", panel.classList.toggle("collapsed")));

  // Au démarrage la carte domine : feuille réduite, sans glissement. session.js rétablit
  // ensuite l'état d'avant le rafraîchissement.
  if (isPhone()) {
    panel.classList.add("sheet-noanim");
    sheet.collapse();
    requestAnimationFrame(() => panel.classList.remove("sheet-noanim"));
  }
}
