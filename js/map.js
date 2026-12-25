// Sancho Rossi — carte MapLibre GL : fonds, calques, POI Overpass, marqueurs, prévisualisation
// Migré de Leaflet à MapLibre GL JS aux sprints S-V2-CARTE-A/B : rotation/boussole, échelle
// et rendu GPU sont le socle d'Explorer (vague 2), de la vue de navigation et du terrain 3D.
// Édition (planificateur, boucles) et cartes de fiche sont passées sous MapLibre au sprint B
// (Leaflet retiré). Le sprint C ajoute le relief 3D togglable (raster-dem Terrarium).
import { icon } from "./icons.js";
import { esc } from "./escape.js";
import { state, trackOf } from "./state.js";
import { overpassFetch } from "./api.js";
import { fetchRetry } from "./net.js";
import { toast } from "./toast.js";
import { photoOf, photoStyle } from "./photos.js";
import { planner, plannerMapClick, plannerCanvasClick } from "./planner.js";
import { loops, setStart as setLoopStart } from "./loops.js";
import { renderList } from "./trails.js";
import { renderDetail } from "./detail.js";
import { startCompass, stopCompass, shortestRotate } from "./compass.js";
import { savePos } from "./security.js";
import { openCompassView, initCompassView } from "./compassview.js";
import { openOverlay, closeOverlay, overlayOpen } from "./overlay.js";
import { RANDO_TILEJSON, randoSources, randoLayers, paintRando } from "./basemap.js";

// ---------- Description des calques (source unique) ----------
// Une entrée décrit tout ce qu'un calque a besoin d'exposer : URL modèle, sous-domaines,
// zoom NATIF du fournisseur, attribution, opacité par défaut. C'est l'« architecture de
// sources extensible » du ROADMAP : ajouter swisstopo ou l'IGN = ajouter une ligne ici.
//
// `url` garde le placeholder `{s}` : js/offline.js le substitue lui-même pour construire
// les URL de pack (et sw.js normalise la clé en retirant le sous-domaine). Ne pas y toucher
// sans mettre les trois à jour ensemble.
//
// `maxZoom` est le dernier niveau où de VRAIES tuiles existent : il devient le `maxzoom` de
// la source MapLibre (qui sur-échantillonne au-delà, comme le faisait `maxNativeZoom`) et
// le plafond de téléchargement des packs.
//
// CORS : audité calque par calque le 20/07/2026 (WebGL refuse une tuile sans en-tête
// `Access-Control-Allow-Origin`). Les 9 calques répondent `*` — aucun n'est écarté.
export const TILE_TEMPLATES = {
  // Fond par défaut : ni tuile raster ni étiquettes, un style vectoriel (basemap.js).
  rando: {
    style: true,
    tilejson: RANDO_TILEJSON,
    maxZoom: 22,
    op: 100,
    attribution: '&copy; OSM, <a href="https://openfreemap.org">OpenFreeMap</a>',
  },
  plan: {
    url: "https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png",
    // openstreetmap.fr ne répond PAS sans préfixe de sous-domaine (vérifié : 000 sans, 200
    // avec) — MapLibre n'ayant pas de placeholder {s}, on énumère les hôtes dans `tiles`.
    subdomains: ["a", "b", "c"],
    maxZoom: 19,
    op: 100,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  },
  topo: {
    url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    subdomains: ["a", "b", "c"],
    maxZoom: 17,
    op: 100,
    attribution: '&copy; OSM, <a href="https://opentopomap.org">OpenTopoMap</a>',
  },
  satellite: {
    // L'ordre {y}/{x} d'ArcGIS est déjà encodé dans l'URL.
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    maxZoom: 19,
    op: 100,
    attribution: "Tiles &copy; Esri — Maxar, Earthstar Geographics",
  },
  sombre: {
    // Pas de `{r}` (retina) : sous Leaflet la carte demandait `{y}{r}.png` → `@2x.png` sur
    // écran retina alors que le pack téléchargeait `.png`, si bien que la tuile embarquée
    // n'était jamais servie sur ces appareils. MapLibre n'a pas ce placeholder : bug clos.
    url: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png",
    subdomains: ["a", "b", "c"],
    maxZoom: 19,
    op: 100,
    attribution: '&copy; OSM, &copy; <a href="https://carto.com/">CARTO</a>',
  },
  terrainhd: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Terrain_Base/MapServer/tile/{z}/{y}/{x}",
    maxZoom: 13,
    op: 100,
    attribution: "Esri World Terrain",
  },
  hillshade: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}",
    maxZoom: 16,
    op: 45,
    attribution: "Esri World Hillshade",
  },
  // Exclus des packs offline (js/offline.js PACK_LAYERS) : hors-sujet sur le terrain
  // (mtb/ski) ou périssable en quelques minutes (rain).
  mtb: {
    url: "https://tile.waymarkedtrails.org/mtb/{z}/{x}/{y}.png",
    maxZoom: 18,
    op: 85,
    attribution: '<a href="https://mtb.waymarkedtrails.org">Waymarked Trails</a>',
  },
  ski: {
    url: "https://tile.waymarkedtrails.org/slopes/{z}/{x}/{y}.png",
    maxZoom: 18,
    op: 85,
    attribution: '<a href="https://slopes.waymarkedtrails.org">Waymarked Trails</a>',
  },
  rain: {
    // URL vraie fixée à l'activation (dernière image radar RainViewer, cf. refreshRainLayer)
    url: "",
    maxZoom: 18,
    op: 70,
    dynamic: true,
    attribution: '<a href="https://rainviewer.com">RainViewer</a>',
  },
  // ---- Champs météo (S-V3-METEO) : ni tuiles raster, ni vecteur, mais un CANEVAS peint
  // par meteomap.js depuis une grille Open-Meteo, posé sur la carte en source `canvas`.
  // Le canevas est créé ici (buildStyle doit le référencer dès la construction du style) ;
  // `field` porte le nom de la variable Open-Meteo. MapLibre consomme une source `canvas`
  // avec une couche de type `raster` : opacité, visibilité et assombrissement nocturne
  // passent donc par le chemin raster existant, sans une ligne de plus.
  temp:    { field: "temperature_2m", maxZoom: 22, op: 82 },
  pluie:   { field: "precipitation",  maxZoom: 22, op: 92 },
  rafales: { field: "wind_gusts_10m", maxZoom: 22, op: 88 },
  nuages:  { field: "cloud_cover",    maxZoom: 22, op: 88 },
  // Seule entrée VECTORIELLE de la table (S-V3-NOMS). Le satellite et le Terrain HD sont
  // MUETS : leurs tuiles ne portent aucune étiquette. Une surcouche raster de noms (Esri
  // « World Boundaries & Places », auditée : CORS `*`, 2 étiquettes par tuile à z13 sur
  // Chamonix) reste floue au sur-agrandissement et ne descend pas au hameau. Les étiquettes
  // VECTORIELLES sont nettes à tous les zooms, se déconflictent entre elles, se stylent aux
  // tokens du projet et donnent `name:fr` — la seule façon d'obtenir un rendu de niveau
  // Google Maps sans clé. Source OpenFreeMap (schéma OpenMapTiles, CORS `*`, sans clé).
  // `vector: true` est le drapeau lu partout ailleurs : ce calque n'a ni tuile raster, ni
  // `raster-opacity`, ni plafond de zoom natif.
  noms: {
    vector: true,
    tilejson: "https://tiles.openfreemap.org/planet",
    // Le vecteur ne s'agrandit pas, il se redessine : ce `maxZoom` ne sert donc PAS de
    // plafond (updateZoomCap l'exclut), il dit juste que la couche suit la carte partout.
    maxZoom: 22,
    op: 100,
    attribution: '&copy; OSM, <a href="https://openfreemap.org">OpenFreeMap</a>',
  },
};

// Fonte des étiquettes vectorielles. OpenFreeMap ne sert que trois graisses de Noto Sans —
// Regular, Bold, Italic ; « Noto Sans Medium » répond 404, ne pas l'appeler.
const NAMES_GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";

// Ordre d'empilement, du fond vers le dessus. Sous MapLibre l'ordre des couches du style
// EST le z-index : tous les calques sont déclarés une fois pour toutes à l'initialisation
// (cachés par défaut), si bien qu'allumer/éteindre ne réordonne jamais rien.
// « noms » ferme la marche : des étiquettes passant SOUS le radar de pluie ou sous
// l'ombrage seraient illisibles — elles doivent coiffer toute la pile de fonds.
// Les champs météo passent AU-DESSUS de l'ombrage (qu'ils délaveraient sinon) mais SOUS
// les sentiers, le radar et les noms : un tracé ou une étiquette ne doit jamais disparaître
// sous un aplat de couleur.
const LAYER_ORDER = [
  "rando", "plan", "topo", "satellite", "sombre", "terrainhd",
  "hillshade", "temp", "pluie", "rafales", "nuages",
  "mtb", "ski", "rain", "noms",
];

// Un calque « à tuiles » est un calque raster classique. Le vecteur et les champs météo
// n'en sont pas : ni plafond de zoom natif, ni pack offline, ni `raster-opacity` pour le
// vecteur. Une seule question à poser partout plutôt que deux drapeaux à tester.
const isTiled = (def) => !def.vector && !def.field && !def.style;

// Fonds qui portent DÉJÀ leurs propres étiquettes, gravées dans la tuile (plan = OSM
// France, topo = OpenTopoMap, sombre = CARTO dark_all). Superposer les nôtres par-dessus
// doublerait chaque nom au même endroit — bouillie garantie. Le calque « Noms » reste donc
// allumé en permanence mais s'EFFACE tant qu'un de ces fonds est visible : la carte porte
// toujours ses noms, sans jamais les écrire deux fois, et sans un geste de l'utilisateur.
const LABELLED_BASES = ["plan", "topo", "sombre"];
const namesRedundant = () => LABELLED_BASES.some((n) => layersConfig[n]?.on);
// Même règle pour la carte plein écran de fiche (detail.js), qui n'a qu'un fond à la fois.
export const baseHasOwnLabels = (name) => LABELLED_BASES.includes(name);

// Libellés + opacité minimale par calque — source unique consommée par le sélecteur de
// carte ET la liste de calques de la bibliothèque (navview.js), qui ne scrape plus le DOM.
//
// `short` = nom court sous la vignette d'un fond ; `thumb` = aperçu en tuiles réelles ;
// `icon` = clé dans LAYER_ICONS pour les surcouches. Le sélecteur (S-V3-CALQUES-UI) se
// GÉNÈRE depuis cette table : ajouter un calque = une ligne ici + une ligne dans
// LAYER_GROUPS, plus une seule ligne de HTML à écrire.
export const LAYER_META = {
  rando: { label: "Rando", min: 15, short: "Rando", thumb: "assets/layer-previews/rando.png" },
  plan: { label: "Plan (OpenStreetMap)", min: 15, short: "Plan", thumb: "assets/layer-previews/plan.png" },
  topo: { label: "Topographique", min: 15, short: "Topo", thumb: "assets/layer-previews/topo.png" },
  satellite: { label: "Satellite", min: 15, short: "Satellite", thumb: "assets/layer-previews/satellite.jpg" },
  sombre: { label: "Sombre", min: 15, short: "Sombre", thumb: "assets/layer-previews/sombre.png" },
  terrainhd: { label: "Terrain HD", min: 15, short: "Terrain", thumb: "assets/layer-previews/terrainhd.jpg" },
  noms: {
    label: "Noms des lieux", min: 40, short: "Noms", icon: "names",
    // Affiché sous le nom quand un fond déjà étiqueté rend la surcouche inutile : le
    // sélecteur DIT pourquoi rien ne change, plutôt que de laisser un interrupteur menteur.
    hint: "Déjà fournis par ce fond de carte",
  },
  temp:    { label: "Température", min: 20, short: "Température", icon: "temp" },
  pluie:   { label: "Pluie prévue", min: 20, short: "Pluie prévue", icon: "rain" },
  rafales: { label: "Rafales de vent", min: 20, short: "Rafales", icon: "wind" },
  nuages:  { label: "Nuages", min: 20, short: "Nuages", icon: "cloud" },
  hillshade: { label: "Relief (ombrage)", min: 10, short: "Relief", icon: "relief" },
  mtb: { label: "VTT balisé", min: 15, short: "VTT", icon: "mtb" },
  ski: { label: "Ski — pistes et itinéraires", min: 15, short: "Ski", icon: "ski" },
  rain: { label: "Précipitations (radar direct)", min: 15, short: "Pluie", icon: "rain" },
};

// ---------- Sélecteur de calques : icônes et regroupement par intention ----------
// Icônes dessinées au trait (24×24, stroke hérité) — elles remplacent les emojis du
// sélecteur v2, seule chose qui « sentait le prototype » dans ce panneau.
export const LAYER_ICONS = {
  relief: '<path d="m2.5 18.5 6-9 4 5.5 2.5-3.5 6.5 7z"/><path d="m8.5 9.5 2.2 3.3"/>',
  // Poteau de balisage à deux flèches : une sinuosité de sentier devient illisible à 17 px.
  trail: '<path d="M12 21.5V3"/><path d="M12 5.4h6.2l2 2.6-2 2.6H12z"/><path d="M12 13h-6.2l-2 2.6 2 2.6H12z"/>',
  mtb: '<circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M5.5 17.5 10 8.5h5l3.5 9M10 8.5l4 9M14 6h3"/>',
  // Fanion de piste planté dans la pente — deux skis parallèles se brouillent en miniature.
  ski: '<path d="M3.5 20.5h17"/><path d="M8 20.5 13.5 4"/><path d="M13.5 4.4c3.2 1 3.8 3.4 7 2.4-.9 2.6-4 3.4-6 2.6"/>',
  // Un « A » posé sur le sol : le sens « du texte sur la carte » se lit à 17 px, là où un
  // panneau ou une étiquette-bulle se referment en tache.
  names: '<path d="M5.6 17.2 12 4.8l6.4 12.4"/><path d="M8.2 13h7.6"/><path d="M3.5 20.4h17"/>',
  rain: '<path d="M7.5 15.5a3.8 3.8 0 0 1 .6-7.6 5.4 5.4 0 0 1 10.2 1.3 3.2 3.2 0 0 1-.3 6.3"/><path d="M9 18.5v2.2M13 18v2.7M17 18.5v2.2"/>',
  // Thermomètre, girouette et nuage : trois silhouettes franches, lisibles à 17 px.
  temp: '<path d="M14.2 13.6V5.4a2.2 2.2 0 0 0-4.4 0v8.2a4 4 0 1 0 4.4 0Z"/><path d="M12 17.6v-6"/>',
  wind: '<path d="M3.5 9h10.2a2.9 2.9 0 1 0-2.9-2.9"/><path d="M3.5 14h13.6a2.9 2.9 0 1 1-2.9 2.9"/>',
  cloud: '<path d="M7.4 18.4a4.2 4.2 0 0 1 .5-8.4 5.9 5.9 0 0 1 11.2 1.4 3.6 3.6 0 0 1-.4 7h-11Z"/>',
  water: '<path d="M12 3.2c3.6 4 5.6 6.8 5.6 9.4a5.6 5.6 0 0 1-11.2 0C6.4 10 8.4 7.2 12 3.2Z"/>',
  hut: '<path d="m3.2 11.2 8.8-7 8.8 7"/><path d="M6 10v9.5h12V10"/><path d="M10.2 19.5V14h3.6v5.5"/>',
  rescue: '<circle cx="12" cy="12" r="8.8"/><path d="M12 7.6v8.8M7.6 12h8.8"/>',
  train: '<rect x="6" y="3" width="12" height="13" rx="3.500"/><path d="M6 10h12M9 13h.01M15 13h.01M8.500 16 6 21M15.500 16l2.500 5M8 19h8"/>',
  bus: '<rect x="5" y="3.500" width="14" height="14" rx="3"/><path d="M5 11h14M8 17.500V20M16 17.500V20M8.500 14.200h.01M15.500 14.200h.01"/>',
  view: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="3"/>',
  peak: '<path d="M3 19.500 10 6l4 7.500 2.200-3.500L21 19.500z"/>',
};

// Groupes du sélecteur, ordonnés, nommés par INTENTION (ce que l'utilisateur cherche) et
// non par technique — « Surcouches » ne veut rien dire pour qui cherche la pluie.
// `kind` : base = vignettes empilables · overlay = calque raster · poi = points Overpass.
// Un groupe vide n'est pas rendu : « Transports » attend les calques de S-V3-CALQUES-LISIBLE.
export const LAYER_GROUPS = [
  { id: "fond", label: "Fond de carte", kind: "base", items: ["rando", "satellite", "topo", "plan", "sombre", "terrainhd"] },
  { id: "lisibilite", label: "Lisibilité", kind: "overlay", items: ["noms"] },
  { id: "relief", label: "Relief", kind: "overlay", items: ["hillshade"] },
  { id: "activites", label: "Activités", kind: "overlay", items: ["mtb", "ski"] },
  // Groupe EXCLUSIF : deux aplats de couleur superposés ne veulent rien dire, et le radar
  // observé contredirait la pluie prévue. Un seul calque météo à la fois, allumer l'un
  // éteint l'autre — la règle est portée par `applyLayer`, pas par chaque écouteur.
  { id: "meteo", label: "Météo", kind: "overlay", exclusive: true,
    items: ["temp", "pluie", "rafales", "nuages", "rain"] },
  { id: "transports", label: "Transports", kind: "overlay", items: [] },
  { id: "lieux", label: "Lieux", kind: "poi", items: ["water", "huts", "rescue", "train", "bus", "view", "peak"] },
];

// Libellés des couches de points d'intérêt DANS LE PANNEAU. Séparé de POI_DEFS, dont
// l'`icon` emoji sert aux marqueurs posés sur la carte et n'a pas à changer ici.
export const POI_META = {
  water: { label: "Eau potable et sources", icon: "water" },
  huts: { label: "Refuges et abris", icon: "hut" },
  rescue: { label: "Secours et bornes SOS", icon: "rescue" },
  train: { label: "Gares", icon: "train" },
  bus: { label: "Arrêts de bus", icon: "bus" },
  view: { label: "Panoramas", icon: "view" },
  peak: { label: "Sommets et cols", icon: "peak" },
};

// ---------- Zooms ----------
// MapLibre compte les zooms pour des tuiles de 512 px ; le projet — et tous les
// fournisseurs de tuiles utilisés — raisonne en tuiles de 256 px, comme Leaflet.
// D'où un décalage constant de 1 : zoomProjet = zoomMapLibre + 1. Tout ce qui sort d'ici
// (mapZoom, fitBoundsL, flyToL) parle en zoom PROJET, pour que catalog/geosearch/offline
// gardent leurs seuils historiques sans conversion dispersée dans le code.
const ZOOM_OFFSET = 1;

// Sur-agrandissement (S-V2-ZOOM) : au-delà du zoom natif, MapLibre ré-échelonne les tuiles
// du dernier niveau réel au lieu d'afficher du gris. Plafonné à +2 niveaux — à +3 le flou
// efface les micro-détails (intersections, courbes de niveau) et donne une fausse confiance.
export const OVERZOOM = 2;

// Zoom natif de chaque calque, y compris mtb/ski/rain qui ne sont pas embarquables mais
// comptent pour le plafond de zoom en ligne.
const NATIVE_MAX = Object.fromEntries(
  Object.entries(TILE_TEMPLATES).map(([k, v]) => [k, v.maxZoom])
);

// Calques allumés à la première ouverture. « noms » en fait partie : la carte doit porter
// ses noms sans qu'on aille les chercher dans un panneau — c'était la demande d'origine.
// Il reste sans effet visible sous le fond Plan (qui grave déjà ses étiquettes) et
// apparaît de lui-même dès qu'on passe sur le satellite ou le relief.
const DEFAULT_ON = ["rando", "noms"];

const BASES = ["rando", "plan", "topo", "satellite", "sombre", "terrainhd"];

export const layersConfig = Object.fromEntries(
  LAYER_ORDER.map((n) => [n, { on: DEFAULT_ON.includes(n), op: TILE_TEMPLATES[n].op }])
);
{
  const saved = JSON.parse(localStorage.getItem("sr-layers") || "{}");
  // Un calque retiré de la table (anciens « Sentiers ») reste dans la préférence : ignoré.
  for (const n of LAYER_ORDER) if (saved[n]) Object.assign(layersConfig[n], saved[n]);
  // Passage au fond Rando, une seule fois : l'ancien choix de fond masquerait le nouveau.
  if (!localStorage.getItem("sr-carte-rando")) {
    for (const n of BASES) layersConfig[n].on = n === "rando";
    localStorage.removeItem("sr-fiche-base");
    localStorage.setItem("sr-layers", JSON.stringify(layersConfig));
    localStorage.setItem("sr-carte-rando", "1");
  }
}
// Le fond Rando est-il ce qu'on voit ? (les fonds raster sont posés au-dessus de lui)
const randoOnTop = () => layersConfig.rando.on && !BASES.some((n) => n !== "rando" && layersConfig[n].on);

// Un modèle d'URL → le tableau `tiles` de MapLibre (un hôte par sous-domaine, à défaut
// l'URL telle quelle). C'est l'équivalent de la rotation {s} de Leaflet.
function tileUrls(def) {
  if (!def.url) return [];
  if (!def.subdomains) return [def.url];
  return def.subdomains.map((s) => def.url.replace("{s}", s));
}

// URLs d'un calque par son nom — pour changer de fond à chaud sur une carte de fiche
// (`source.setTiles`) sans lui faire connaître la table des gabarits.
export const layerTiles = (name) =>
  TILE_TEMPLATES[name] ? tileUrls(TILE_TEMPLATES[name]) : null;

// ---------- Champs météo : canevas partagés avec meteomap.js ----------
// Une source `canvas` exige son élément dès la construction du style : les canevas sont
// donc créés ici et prêtés à meteomap.js, qui seul sait quoi peindre dedans.
const fieldCanvases = new Map();
export const fieldCanvas = (name) => fieldCanvases.get(name) || null;

// Coins par défaut : le monde. Remplacés dès le premier rendu par la zone chargée.
const WORLD_QUAD = [[-180, 85], [180, 85], [180, -85], [-180, -85]];

// meteomap.js s'enregistre ici pour être prévenu qu'un champ s'allume ou s'éteint —
// même patron que `setPinHandler` : map.js n'importe pas ses consommateurs.
let fieldHandler = null;
export function setFieldHandler(fn) { fieldHandler = fn || null; }

// ---------- Étiquettes vectorielles du calque « Noms » ----------
const NAMES_SOURCE = "src-noms";

// `name:fr` d'abord (le schéma OpenMapTiles le porte pour toute l'Europe), puis le nom
// latin, puis le nom local : sans ce repli en cascade, une commune sans traduction
// disparaîtrait purement et simplement au lieu de s'afficher dans sa langue.
const NAME_FIELD = ["coalesce", ["get", "name:fr"], ["get", "name:latin"], ["get", "name"]];

// Blanc sur halo noir — un écart de LUMINANCE, pas de teinte : le seul contraste qui tienne
// à la fois sur le satellite sombre, sur la neige et sur le calcaire en plein soleil. Même
// raisonnement que le liseré du tracé.
const NAME_HALO = "rgba(9, 9, 11, 0.9)";

// Table des couches d'étiquettes, DE LA MOINS À LA PLUS IMPORTANTE. Sous MapLibre, quand
// deux étiquettes se chevauchent c'est celle de la couche la PLUS HAUTE dans le style qui
// est gardée : cet ordre est donc l'ordre de priorité — un hameau ne chasse jamais une
// ville. (Même ordonnancement que le style Liberty d'OpenFreeMap, vérifié.)
const NAME_LAYERS = [
  { id: "lieu-dit", from: "place", min: 12,
    classes: ["hamlet", "isolated_dwelling", "farm", "locality", "neighbourhood", "suburb", "island"],
    size: [[12, 10.5], [16, 13]], color: "rgba(255, 255, 255, 0.84)" },
  { id: "eau", from: "water_name", min: 9, font: "Noto Sans Italic",
    size: [[9, 11], [15, 14]], color: "#d6d6d6" },
  // Sommets et COLS : l'altitude en seconde ligne. C'est l'étiquette la plus utile en
  // montagne et aucun fond raster du projet ne la porte.
  { id: "sommet", from: "mountain_peak", min: 11, classes: ["peak", "volcano", "saddle"],
    size: [[11, 10.5], [16, 13]], color: "#ffffff",
    field: ["case", ["has", "ele"],
      ["concat", NAME_FIELD, "\n", ["to-string", ["round", ["get", "ele"]]], " m"],
      NAME_FIELD] },
  { id: "village", from: "place", min: 10, classes: ["village"], size: [[10, 12], [16, 15.5]] },
  { id: "ville", from: "place", min: 7, classes: ["town"], font: "Noto Sans Bold", size: [[7, 12.5], [14, 17]] },
  { id: "cite", from: "place", min: 4, classes: ["city"], font: "Noto Sans Bold", size: [[4, 13], [12, 21]] },
  // Régions et pays en capitales espacées — le seul emploi autorisé par la charte hors
  // micro-étiquettes, et la convention cartographique universelle.
  { id: "region", from: "place", min: 4, max: 10, classes: ["state", "province"],
    font: "Noto Sans Bold", size: [[4, 11], [9, 14]], color: "rgba(255, 255, 255, 0.72)", caps: 0.16 },
  { id: "pays", from: "place", min: 2, max: 8, classes: ["country"],
    font: "Noto Sans Bold", size: [[2, 11], [7, 17]], color: "rgba(255, 255, 255, 0.82)", caps: 0.2 },
];

export const NAMES_LAYER_IDS = NAME_LAYERS.map((l) => `noms-${l.id}`);

// Sur le fond Rando (clair) les étiquettes s'inversent : encre sombre, halo clair.
const INK = { "lieu-dit": "#5a574f", eau: "#3f6f8c", region: "#7a766c", pays: "#5a574f" };
const PAPER = "rgba(255, 255, 255, 0.92)";

function toneNames(m, prefix, light) {
  for (const l of NAME_LAYERS) {
    const id = `${prefix}-${l.id}`;
    if (!m.getLayer(id)) continue;
    m.setPaintProperty(id, "text-color", light ? INK[l.id] || "#2b2a26" : l.color || "#ffffff");
    m.setPaintProperty(id, "text-halo-color", light ? PAPER : NAME_HALO);
  }
}

// Le préfixe distingue les deux consommateurs : la carte principale (`noms-…`) et la carte
// plein écran de fiche (`fo-noms-…`, comme ses autres surcouches).
function nameLayerSpec(l, prefix = "noms") {
  return {
    id: `${prefix}-${l.id}`,
    type: "symbol",
    source: NAMES_SOURCE,
    "source-layer": l.from,
    minzoom: l.min,
    ...(l.max != null ? { maxzoom: l.max } : {}),
    ...(l.classes ? { filter: ["in", ["get", "class"], ["literal", l.classes]] } : {}),
    layout: {
      visibility: "none",
      "text-field": l.field || NAME_FIELD,
      "text-font": [l.font || "Noto Sans Regular"],
      "text-size": ["interpolate", ["linear"], ["zoom"], ...l.size.flat()],
      "text-max-width": 8,
      "text-padding": 4,
      "text-line-height": 1.15,
      ...(l.caps ? { "text-transform": "uppercase", "text-letter-spacing": l.caps } : {}),
      // `rank` classe les étiquettes d'une même couche : la ville de rang 1 est posée avant
      // celle de rang 9, donc c'est la plus importante qui survit à un chevauchement.
      "symbol-sort-key": ["coalesce", ["get", "rank"], 99],
    },
    paint: {
      "text-color": l.color || "#ffffff",
      "text-halo-color": NAME_HALO,
      "text-halo-width": 1.5,
      "text-halo-blur": 0.5,
    },
  };
}

function buildStyle() {
  const sources = {};
  const layers = [];
  for (const name of LAYER_ORDER) {
    const def = TILE_TEMPLATES[name];
    if (def.style) {
      Object.assign(sources, randoSources());
      sources[NAMES_SOURCE].attribution = def.attribution;
      layers.push(...randoLayers());
      continue;
    }
    // Champ météo : une source `canvas` posée sur le monde entier par défaut. Le canevas
    // est minuscule tant que rien n'est peint ; meteomap.js le redimensionne, le remplit
    // et recale ses coins (`setCoordinates`) sur la zone effectivement chargée.
    if (def.field) {
      const cv = document.createElement("canvas");
      cv.width = cv.height = 2;
      fieldCanvases.set(name, cv);
      sources[`src-${name}`] = { type: "canvas", canvas: cv, coordinates: WORLD_QUAD, animate: false };
      layers.push({
        id: `lyr-${name}`,
        type: "raster",
        source: `src-${name}`,
        layout: { visibility: "none" },
        paint: { "raster-opacity": (layersConfig[name]?.op ?? def.op) / 100 },
      });
      continue;
    }
    // Le calque vectoriel n'est pas une tuile raster : une source vecteur (TileJSON) et
    // une pile de couches symbole, déclarées ici comme les autres pour que l'ordre du
    // style reste le seul z-index du projet.
    if (def.vector) {
      sources[NAMES_SOURCE] = { type: "vector", url: def.tilejson, attribution: def.attribution };
      NAME_LAYERS.forEach((l) => layers.push(nameLayerSpec(l)));
      continue;
    }
    sources[`src-${name}`] = {
      type: "raster",
      tiles: tileUrls(def),
      tileSize: 256,
      maxzoom: def.maxZoom,
      attribution: def.attribution,
    };
    layers.push({
      id: `lyr-${name}`,
      type: "raster",
      source: `src-${name}`,
      layout: { visibility: "none" },
      paint: { "raster-opacity": (layersConfig[name]?.op ?? def.op) / 100 },
    });
  }
  // `glyphs` est obligatoire dès qu'une couche symbole existe : sans lui, MapLibre lève
  // « missing glyphs » et n'affiche aucun texte.
  return { version: 8, glyphs: NAMES_GLYPHS, sources, layers };
}

// Cadrage repris au rafraîchissement (zoom MapLibre tel quel).
let savedCamera = null;
try { savedCamera = JSON.parse(localStorage.getItem("sr-map") || "null"); } catch {}

export const map = new maplibregl.Map({
  container: "map",
  style: buildStyle(),
  center: savedCamera?.center ?? [9.8, 45.9],
  zoom: savedCamera?.zoom ?? 7 - ZOOM_OFFSET,
  bearing: savedCamera?.bearing ?? 0,
  pitch: savedCamera?.pitch ?? 0,
  maxZoom: 19 + OVERZOOM - ZOOM_OFFSET,
  attributionControl: false,
  // Le halo bleu du canvas au focus clavier n'apporte rien ici et casse le rendu épuré.
  refreshExpiredTiles: false,
});

map.on("moveend", () => {
  localStorage.setItem("sr-map", JSON.stringify({
    center: map.getCenter().toArray(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(),
  }));
});

// ---------- Attente du style ----------
// Ajouter une source ou une couche avant le chargement du style lève une erreur. Les
// consommateurs (tracé actif au boot, marqueurs) n'ont pas à connaître ce détail : ils
// appellent normalement, l'opération est rejouée dès que le style est prêt.
let styleReady = false;
const pending = [];
export function whenMapReady(fn) {
  if (styleReady) fn();
  else pending.push(fn);
}
// « style.load » et non « load » : ce dernier attend toutes les tuiles. Avec peu de réseau, le
// tracé et les repères n'apparaissaient qu'après elles.
map.once("style.load", () => {
  styleReady = true;
  pending.splice(0).forEach((fn) => fn());
});

// ---------- Conversions lat/lon ----------
// Le projet manipule partout des [lat, lon] ; MapLibre attend des [lng, lat]. Toutes les
// primitives ci-dessous prennent du lat/lon EN ENTRÉE et convertissent en un seul endroit :
// c'est la seule protection sérieuse contre l'inversion silencieuse.
const toLngLat = (p) =>
  Array.isArray(p) ? [p[1], p[0]] : [p.lng ?? p.lon, p.lat];

// Attend des points du projet ([lat, lon] ou {lat, lon}). Pour une liste DÉJÀ convertie en
// [lng, lat] — celle que garde drawTrack en interne — passer par boundsOfLngLat : appliquer
// la conversion deux fois ré-inverse les axes et envoie le cadrage à l'autre bout du monde.
export function boundsOf(points) {
  return boundsOfLngLat(points.map(toLngLat));
}

export function boundsOfLngLat(lngLats) {
  const b = new maplibregl.LngLatBounds();
  lngLats.forEach((p) => b.extend(p));
  return b;
}

// `LngLatBounds.contains` attend un [lng, lat] : lui passer un [lat, lon] du projet
// « marche » sans erreur et renvoie faux au mauvais endroit. D'où ce passage obligé.
export const boundsContain = (bounds, latlon) => bounds.contains(toLngLat(latlon));

// Zoom courant en échelle PROJET (256 px), comparable aux seuils historiques.
export const mapZoom = () => map.getZoom() + ZOOM_OFFSET;

// Cadrage acceptant les options en échelle projet (maxZoom) et un padding uniforme ou
// détaillé {top,right,bottom,left}, comme le faisait fitBounds côté Leaflet.
export function fitBoundsL(bounds, opts = {}) {
  const { maxZoom, padding = 0, ...rest } = opts;
  map.fitBounds(bounds, {
    padding,
    ...(maxZoom != null ? { maxZoom: maxZoom - ZOOM_OFFSET } : {}),
    ...rest,
  });
}

export function flyToL(lat, lon, zoom, opts = {}) {
  map.flyTo({
    center: [lon, lat],
    ...(zoom != null ? { zoom: zoom - ZOOM_OFFSET } : {}),
    ...opts,
  });
}

/** Un volet qui s'ouvre recouvre-t-il ce point ? La carte glisse juste assez pour le montrer. */
export function revealPoint([lat, lon], panel) {
  const box = map.getContainer().getBoundingClientRect(), p = panel.getBoundingClientRect();
  const { x, y } = map.project([lon, lat]);
  const under = y + 40 - (p.top - box.top);
  if (under > 0 && x > p.left - box.left && x < p.right - box.left) map.panBy([0, under], { duration: 300 });
}

// Zoom projet le plus serré qui contient la bbox — remplace getBoundsZoom de Leaflet.
export function boundsZoomL(bounds, padding = 40) {
  const cam = map.cameraForBounds(bounds, { padding });
  return cam ? cam.zoom + ZOOM_OFFSET : mapZoom();
}

// ---------- Primitives de dessin ----------
// Cercle géodésique : `L.circle` de Leaflet prenait un rayon en MÈTRES, alors que le
// `circle-radius` de MapLibre est en pixels (il ne suivrait pas le zoom). On produit donc
// un vrai polygone. Sert au cercle de précision GPS, et à l'anneau des boucles au sprint B.
export function circlePolygon(lat, lon, radiusM, steps = 72) {
  const dLat = radiusM / 111320;
  const dLon = radiusM / (111320 * Math.cos((lat * Math.PI) / 180) || 1);
  const ring = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    ring.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } };
}

// Élément DOM d'un marqueur — remplace les `L.divIcon`. Les règles CSS qui neutralisaient
// le style par défaut de Leaflet (`background:none;border:none`) n'ont plus d'objet.
export function makeIcon(className, html = "", size = null) {
  const el = document.createElement("div");
  el.className = className;
  if (html) el.innerHTML = html;
  if (size) {
    el.style.width = `${size}px`;
    el.style.height = `${size}px`;
  }
  return el;
}

export function domMarker(lat, lon, { element, draggable = false, anchor = "center" } = {}) {
  return new maplibregl.Marker({ element, draggable, anchor }).setLngLat([lon, lat]);
}

// Un marqueur MapLibre est du DOM posé au-dessus du canvas : le montrer ou le cacher est
// plus économique que de le détacher puis rattacher (ce que faisait `map.hasLayer` +
// `addTo`/`remove` côté Leaflet), et évite de perdre popup et écouteurs au passage.
export function setMarkerVisible(marker, on) {
  const el = marker?.getElement();
  if (el) el.style.display = on ? "" : "none";
}

// ---------- Tracé à liseré (S-V2-TRACE) ----------
// Les fonds sont EN COULEUR (choix du propriétaire) : un cœur magenta, teinte absente des
// fonds et des sentiers balisés (rouge, bleu, jaune), tranche sur le beige et le vert clair ;
// le liseré blanc le détache de la forêt du satellite et du fond sombre.
// Même teinte que `--trail` (style.css), portée par les repères de position.
export const TRACK_COLOR = "#e0007a";
export const TRACK_CASING = "#ffffff";

let trackSeq = 0;

// `L.polyline` acceptait indifféremment une liste plate de points OU une liste de SEGMENTS
// (multi-polyligne) ; le portage MapLibre n'avait gardé que la première forme. Or TOUS les
// appelants passent `trail.segments || trail.track`, et `segments` est un tableau de
// tableaux (state.trackOf le remet à plat) : chaque SEGMENT était alors mappé comme s'il
// était un point, et un tracé OSM se réduisait à une ligne de deux points aberrants.
// D'où cette normalisation : une géométrie MultiLineString, qui garde les segments
// disjoints séparés au lieu de les relier par un trait qui n'existe pas sur le terrain.
function toLines(latlngs) {
  const multi = Array.isArray(latlngs[0]) && Array.isArray(latlngs[0][0]);
  return (multi ? latlngs : [latlngs]).map((line) => line.map(toLngLat));
}

// Un tracé = une source GeoJSON + deux couches `line` superposées (liseré, puis cœur), posé
// sur une INSTANCE de carte donnée : la carte principale (drawTrack) ou une carte de fiche
// (drawTrackOn — mini-carte, plein écran). Renvoie une poignée au contrat stable
// setData / getBounds / remove, plus `on`/`hitLayers` dont dépend l'édition du planificateur
// (survol profil ↔ carte, clic d'insertion). C'est ce qui a remplacé le L.featureGroup.
function buildTrack(mapInstance, latlngs, opts = {}) {
  const { color = TRACK_COLOR, weight = 4.5, opacity = 1, dashArray = null } = opts;
  const id = `trk-${++trackSeq}`;
  const casingId = `${id}-casing`;
  const coreId = `${id}-core`;
  let coords = toLines(latlngs);
  let added = false;
  let removed = false;
  // Survols en attente d'installation : posés sur la couche de liseré (la plus large, elle
  // couvre toute l'emprise visible du tracé), rejoués à l'installation du style.
  const bound = [];

  const feature = () => ({
    type: "Feature",
    properties: {},
    geometry: { type: "MultiLineString", coordinates: coords },
  });

  // `dashArray` de Leaflet est en pixels ; `line-dasharray` de MapLibre est en multiples
  // de la largeur du trait — d'où la division, pour garder le même rythme visuel.
  const dashFor = (w) =>
    dashArray
      ? { "line-dasharray": dashArray.split(/[\s,]+/).map((n) => Number(n) / w) }
      : {};

  const install = () => {
    if (removed) return;
    mapInstance.addSource(id, { type: "geojson", data: feature() });
    const layout = { "line-cap": "round", "line-join": "round" };
    mapInstance.addLayer({
      id: casingId, type: "line", source: id, layout,
      paint: {
        "line-color": TRACK_CASING,
        "line-width": weight + 5,
        "line-opacity": opacity,
        ...dashFor(weight + 5),
      },
    });
    mapInstance.addLayer({
      id: coreId, type: "line", source: id, layout,
      paint: {
        "line-color": color,
        "line-width": weight,
        "line-opacity": opacity,
        ...dashFor(weight),
      },
    });
    added = true;
    bound.forEach((l) => mapInstance.on(l.type, casingId, l.fn));
  };

  return {
    id,
    coreId,
    casingId,
    hitLayers: [casingId, coreId], // pour queryRenderedFeatures (insertion planificateur)
    _install: install,
    setData(next) {
      coords = toLines(next);
      if (added) mapInstance.getSource(id)?.setData(feature());
    },
    getBounds() {
      return boundsOfLngLat(coords.flat()); // `coords` est déjà en [lng, lat]
    },
    // Survol carte → profil : `mouseout` de Leaflet devient `mouseleave` de MapLibre. Les
    // écouteurs se posent sur la couche de liseré ; MapLibre passe `e.lngLat` (pas
    // `e.latlng`) — les appelants ont été alignés en conséquence.
    on(type, fn) {
      const mlType = type === "mouseout" ? "mouseleave" : type;
      bound.push({ type: mlType, fn });
      if (added) mapInstance.on(mlType, casingId, fn);
      return this;
    },
    remove() {
      removed = true;
      if (added) bound.forEach((l) => mapInstance.off(l.type, casingId, l.fn));
      if (!added) return;
      [coreId, casingId].forEach((l) => mapInstance.getLayer(l) && mapInstance.removeLayer(l));
      if (mapInstance.getSource(id)) mapInstance.removeSource(id);
      added = false;
    },
  };
}

export function drawTrack(latlngs, opts = {}) {
  const t = buildTrack(map, latlngs, opts);
  whenMapReady(() => t._install());
  return t;
}

// Tracé sur une carte de fiche (instance distincte, style déjà chargé quand on appelle).
export function drawTrackOn(mapInstance, latlngs, opts = {}) {
  const t = buildTrack(mapInstance, latlngs, opts);
  t._install();
  return t;
}

// ---------- Carte de fiche autonome (mini-carte, plein écran) ----------
// Remplace les `L.map` + `L.tileLayer` de detail.js (S-V2-CARTE-B) : une instance MapLibre
// à fond topo unique. `inert` fige l'aperçu (mini-carte) SANS couper la répartition
// d'événements — le survol du tracé pilote encore le curseur du profil, ce que
// `interactive:false` (qui débranche tous les écouteurs) interdirait.
// Calques offerts par le sélecteur des cartes de fiche (`stack: true`, vue plein écran).
// Sous-ensemble volontaire de la carte principale : les fonds utiles à la lecture d'un
// tracé, et les deux surcouches qui le documentent. Radar, VTT et ski n'ont rien à dire
// sur un itinéraire déjà tracé — ils resteraient du bruit sur une vue de consultation.
export const FICHE_BASES = ["rando", "satellite", "topo", "plan", "sombre", "terrainhd"];
// « noms » en dernier : l'ordre du tableau est l'ordre d'empilement, les étiquettes doivent
// coiffer l'ombrage et le calque des sentiers.
export const FICHE_OVERLAYS = ["hillshade", "noms"];

const rasterSpec = (name) => {
  const def = TILE_TEMPLATES[name];
  return {
    type: "raster",
    tiles: tileUrls(def),
    tileSize: 256,
    maxzoom: def.maxZoom,
    attribution: def.attribution,
  };
};

export function createFicheMap(container, { inert = false, attribution = false, layer = "rando", maxPitch, stack = false } = {}) {
  const base = TILE_TEMPLATES[layer] ? layer : "rando";
  const sources = {};
  const layers = [];
  if (stack) {
    // Vue plein écran : TOUS les fonds sont déclarés d'emblée, un seul visible. Comme sur
    // la carte principale, changer de calque n'est alors qu'une bascule de visibilité —
    // le style n'est pas reconstruit, donc le tracé, les repères et le relief 3D posés
    // par-dessus survivent au changement. Les surcouches sont déclarées APRÈS les fonds
    // (l'ordre du style est le z-index) et avant le tracé, ajouté au chargement.
    for (const n of FICHE_BASES) {
      if (TILE_TEMPLATES[n].style) {
        Object.assign(sources, randoSources());
        layers.push(...randoLayers("fb-", n === base));
        continue;
      }
      sources[`fb-${n}`] = rasterSpec(n);
      layers.push({
        id: `fb-${n}`,
        type: "raster",
        source: `fb-${n}`,
        layout: { visibility: n === base ? "visible" : "none" },
      });
    }
    for (const n of FICHE_OVERLAYS) {
      const def = TILE_TEMPLATES[n];
      if (def.vector) {
        sources[NAMES_SOURCE] = { type: "vector", url: def.tilejson, attribution: def.attribution };
        NAME_LAYERS.forEach((l) => layers.push(nameLayerSpec(l, "fo-noms")));
        continue;
      }
      sources[`fo-${n}`] = rasterSpec(n);
      layers.push({
        id: `fo-${n}`,
        type: "raster",
        source: `fo-${n}`,
        layout: { visibility: "none" },
        paint: { "raster-opacity": def.op / 100 },
      });
    }
  } else if (TILE_TEMPLATES[base].style) {
    Object.assign(sources, randoSources());
    layers.push(...randoLayers("", true));
    // Petites cartes sans calque « Noms » réglable : les noms font partie du fond.
    layers.push(...NAME_LAYERS.map((l) => {
      const spec = nameLayerSpec(l, "mi-noms");
      spec.layout.visibility = "visible";
      spec.paint["text-color"] = INK[l.id] || "#2b2a26";
      spec.paint["text-halo-color"] = PAPER;
      return spec;
    }));
  } else {
    // Identifiant de source/couche fixe (`base`) quel que soit le calque : la vue 3D
    // de fiche remplace le fond à chaud (satellite ↔ topo) sans toucher au reste du
    // style — tracé et marqueurs restent en place.
    sources.base = rasterSpec(base);
    layers.push({ id: "base", type: "raster", source: "base" });
  }
  const m = new maplibregl.Map({
    container,
    attributionControl: attribution ? { compact: true } : false,
    // Avec la pile complète, le plafond suit le calque le plus fin (satellite/plan, natif
    // 19) ; le `maxzoom` de chaque source fait le sur-agrandissement pour les autres.
    maxZoom: (stack ? 19 : 17) + OVERZOOM - ZOOM_OFFSET,
    ...(maxPitch != null ? { maxPitch } : {}),
    refreshExpiredTiles: false,
    style: { version: 8, glyphs: NAMES_GLYPHS, sources, layers },
  });
  if (attribution) foldAttribution(m);
  if (inert) {
    m.dragPan.disable();
    m.scrollZoom.disable();
    m.boxZoom.disable();
    m.dragRotate.disable();
    m.keyboard.disable();
    m.doubleClickZoom.disable();
    m.touchZoomRotate.disable();
    m.touchPitch?.disable();
  }
  return m;
}

// Fond actif d'une carte de fiche montée avec `stack: true` — un seul à la fois.
export function setFicheBase(m, name) {
  for (const { id } of randoLayers("fb-")) {
    if (m.getLayer(id)) m.setLayoutProperty(id, "visibility", name === "rando" ? "visible" : "none");
  }
  toneNames(m, "fo-noms", name === "rando");
  for (const n of FICHE_BASES) {
    if (m.getLayer(`fb-${n}`)) m.setLayoutProperty(`fb-${n}`, "visibility", n === name ? "visible" : "none");
  }
}

export function setFicheOverlay(m, name, on) {
  // « Noms » n'est pas une couche mais une pile de couches symbole (une par famille
  // d'étiquettes) : elles s'allument et s'éteignent ensemble.
  if (TILE_TEMPLATES[name]?.vector) {
    for (const l of NAME_LAYERS) {
      const id = `fo-noms-${l.id}`;
      if (m.getLayer(id)) m.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    }
    return;
  }
  if (m.getLayer(`fo-${name}`)) m.setLayoutProperty(`fo-${name}`, "visibility", on ? "visible" : "none");
}

// ---------- Radar de précipitations ----------
async function refreshRainLayer() {
  try {
    const res = await fetchRetry("https://api.rainviewer.com/public/weather-maps.json", { timeout: 10000, retries: 1 });
    const data = await res.json();
    const frame = data.radar?.nowcast?.[0] || data.radar?.past?.at(-1);
    if (!frame) return;
    // `setTiles` remplace l'URL de la source raster sans reconstruire le style (et donc
    // sans perdre les tracés et couches ajoutés par-dessus).
    map.getSource("src-rain")?.setTiles([`${data.host}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`]);
  } catch { /* radar indisponible : la couche reste vide */ }
}

// ---------- Calques ----------
// Plafond de zoom de la carte = meilleur zoom natif parmi les calques allumés, + OVERZOOM.
// Ainsi le sur-agrandissement reste borné à ce que la donnée la plus fine peut honnêtement
// porter : topo seul (natif 17) monte à z19, plan ou satellite (natif 19) à z21.
export function updateZoomCap() {
  // Seuls les calques À TUILES comptent. Le vecteur et les champs météo se redessinent à
  // tous les zooms ; leur `maxZoom` de 22 ferait sauter le plafond à z24 et autoriserait
  // un sur-agrandissement massif des tuiles raster, elles bloquées à 19.
  const natives = LAYER_ORDER
    .filter((n) => layersConfig[n]?.on && isTiled(TILE_TEMPLATES[n]))
    .map((n) => NATIVE_MAX[n] ?? 17);
  const cap = (natives.length ? Math.max(...natives) : 17) + OVERZOOM;
  const glCap = cap - ZOOM_OFFSET;
  if (map.getMaxZoom() !== glCap) map.setMaxZoom(glCap); // MapLibre dézoome s'il était au-dessus
  return cap;
}

// Assombrissement global des fonds (primal mode, S-V2-CAVEMAN). `raster-opacity` est la
// propriété d'applyLayer : le facteur vit donc ICI, et tout repassage par applyLayer le
// rejoue — sans quoi le moindre changement de calque rallumerait la carte en pleine nuit.
// Sur le fond noir de la carte, réduire l'opacité revient exactement à éteindre les tuiles,
// et le tracé (couches `line`) comme le ping (marqueur DOM) gardent tout leur éclat.
// (`raster-brightness-max`, essayé d'abord, est accepté par le validateur mais n'a aucun
// effet mesurable sous MapLibre 5.)
let dimFactor = 1;

function paintLayer(name) {
  const cfg = layersConfig[name];
  whenMapReady(() => {
    if (TILE_TEMPLATES[name].style) {
      paintRando(map, (cfg.op / 100) * dimFactor, cfg.on);
      return;
    }
    if (TILE_TEMPLATES[name].vector) {
      // Une pile de couches symbole, pas une tuile : `text-opacity`, et l'effacement
      // automatique quand le fond porte déjà ses noms (cf. LABELLED_BASES).
      const on = cfg.on && !namesRedundant();
      for (const id of NAMES_LAYER_IDS) {
        map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
        map.setPaintProperty(id, "text-opacity", (cfg.op / 100) * dimFactor);
      }
      toneNames(map, "noms", randoOnTop());
      return;
    }
    map.setLayoutProperty(`lyr-${name}`, "visibility", cfg.on ? "visible" : "none");
    map.setPaintProperty(`lyr-${name}`, "raster-opacity", (cfg.op / 100) * dimFactor);
  });
}

export function setLayersDim(factor) {
  dimFactor = factor;
  Object.keys(layersConfig).forEach(paintLayer);
}

export function applyLayer(name) {
  const cfg = layersConfig[name];
  whenMapReady(() => {
    if (cfg.on && name === "rain") refreshRainLayer();
  });
  paintLayer(name);
  // Toutes les présentations de ce calque restent en phase : cartes-aperçu + rangées de
  // surcouches du sélecteur refondu, ET la liste de calques de la bibliothèque (.layer-row).
  document.querySelectorAll(`[data-layer="${name}"]`).forEach((row) => {
    row.classList.toggle("active", cfg.on);
    const cb = row.querySelector("input[type=checkbox]");
    if (cb) cb.checked = cfg.on;
    const op = row.querySelector(".layer-op");
    if (op) op.value = cfg.op;
    const ov = row.querySelector(".op-val");
    if (ov) ov.textContent = `${cfg.op}%`;
  });
  // Groupe exclusif (Météo) : allumer un calque y éteint ses voisins. La récursion
  // s'arrête d'elle-même — les voisins sont éteints, et ce bloc ne s'exécute qu'à
  // l'allumage.
  const exclusive = cfg.on && LAYER_GROUPS.find((g) => g.exclusive && g.items.includes(name));
  if (exclusive) {
    for (const other of exclusive.items) {
      if (other !== name && layersConfig[other]?.on) {
        layersConfig[other].on = false;
        applyLayer(other);
      }
    }
  }
  if (TILE_TEMPLATES[name].field) fieldHandler?.(name, cfg.on);
  // Changer de fond change la réponse de `namesRedundant()` : le calque « Noms » se
  // repeint dans la foulée, et sa ligne du sélecteur dit pourquoi il s'est effacé.
  if (BASES.includes(name)) paintLayer("noms");
  if (LABELLED_BASES.includes(name) || name === "noms") refreshNamesHint();
  localStorage.setItem("sr-layers", JSON.stringify(layersConfig));
  updateZoomCap();
}

// Bandeau discret sous « Noms des lieux » : visible seulement quand l'interrupteur est
// allumé mais sans effet, faute de quoi il mentirait sur l'état réel de la carte.
function refreshNamesHint() {
  const on = layersConfig.noms?.on && namesRedundant();
  document.querySelectorAll('[data-hint="noms"]').forEach((el) => (el.hidden = !on));
}

// ---------- Construction du sélecteur de calques (S-V3-CALQUES-UI) ----------
// Le panneau n'est plus écrit à la main dans index.html (où chaque calque coûtait 6 lignes,
// dupliquées entre la carte et la fiche) : il se génère depuis LAYER_GROUPS + LAYER_META.
// Le contrat DOM consommé par applyLayer et par le câblage d'initMap est strictement
// conservé — mêmes classes `.layer-card` / `.overlay-row` / `.layer-op`, mêmes `data-layer`
// et `data-poi` — donc le modèle d'état ne bouge pas, seule la présentation change.
const svgIcon = (key) =>
  `<svg class="lp-ic-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LAYER_ICONS[key] || ""}</svg>`;

const GROUPS_KEY = "sr-lp-closed";
const closedGroups = new Set(JSON.parse(localStorage.getItem(GROUPS_KEY) || "[]"));

function baseCard(name) {
  const m = LAYER_META[name];
  const cfg = layersConfig[name];
  return `<div class="layer-card" data-layer="${name}">
      <div class="layer-thumb" role="button" tabindex="0" aria-label="${m.label}" style="background-image:url('${m.thumb}')">
        <span class="layer-check"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7"/></svg></span>
      </div>
      <div class="layer-card-name">${m.short}</div>
      <input type="range" class="layer-op" min="${m.min}" max="100" value="${cfg.op}" aria-label="Opacité ${m.label}" />
    </div>`;
}

function overlayRow(name) {
  const m = LAYER_META[name];
  const cfg = layersConfig[name];
  return `<div class="overlay-row" data-layer="${name}">
      <span class="lp-ic">${svgIcon(m.icon)}</span>
      <span class="overlay-name">${m.label}${
        m.hint ? `<em class="overlay-hint" data-hint="${name}" hidden>${m.hint}</em>` : ""
      }</span>
      <label class="switch"><input type="checkbox" aria-label="${m.label}" /><span class="slider-sw"></span></label>
      <input type="range" class="layer-op" min="${m.min}" max="100" value="${cfg.op}" aria-label="Opacité ${m.label}" />
    </div>`;
}

function poiRow(kind) {
  const m = POI_META[kind];
  return `<div class="overlay-row poi" data-poi="${kind}">
      <span class="lp-ic">${svgIcon(m.icon)}</span>
      <span class="overlay-name">${m.label}</span>
      <label class="switch"><input type="checkbox" aria-label="${m.label}" /><span class="slider-sw"></span></label>
    </div>`;
}

export function buildLayersPanel(host) {
  if (!host) return;
  host.innerHTML = LAYER_GROUPS.filter((g) => g.items.length)
    .map((g) => {
      const body =
        g.kind === "base"
          ? `<div class="layer-cards">${g.items.map(baseCard).join("")}</div>`
          : `<div class="overlay-list">${g.items
              .map(g.kind === "poi" ? poiRow : overlayRow)
              .join("")}</div>`;
      const closed = closedGroups.has(g.id);
      return `<section class="lp-group${closed ? " closed" : ""}" data-group="${g.id}">
        <button class="lp-head" type="button" aria-expanded="${!closed}" aria-controls="lp-body-${g.id}">
          <span class="eyebrow">${g.label}</span>
          <svg class="lp-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div class="lp-body" id="lp-body-${g.id}">${body}</div>
      </section>`;
    })
    .join("");

  // Repli d'un groupe : mémorisé, pour que le panneau s'ouvre tel que l'utilisateur l'a laissé.
  host.querySelectorAll(".lp-head").forEach((head) => {
    head.addEventListener("click", () => {
      const group = head.closest(".lp-group");
      const nowClosed = group.classList.toggle("closed");
      head.setAttribute("aria-expanded", String(!nowClosed));
      nowClosed ? closedGroups.add(group.dataset.group) : closedGroups.delete(group.dataset.group);
      localStorage.setItem(GROUPS_KEY, JSON.stringify([...closedGroups]));
    });
  });
}

// ---- Couches de points d'intérêt (Overpass) ----
export const POI_DEFS = {
  water: {
    icon: "drop",
    label: (t) => t.name || "Eau potable",
    query: (b) =>
      `node["amenity"="drinking_water"](${b});node["natural"="spring"]["drinking_water"="yes"](${b});`,
  },
  huts: {
    icon: "home",
    label: (t) => t.name || (t.tourism === "alpine_hut" ? "Refuge" : "Abri"),
    query: (b) =>
      `nwr["tourism"="alpine_hut"](${b});nwr["tourism"="wilderness_hut"](${b});nwr["amenity"="shelter"](${b});`,
  },
  rescue: {
    icon: "rescue",
    label: (t) => t.name || (t.emergency === "phone" ? "Borne SOS" : "Secours en montagne"),
    query: (b) => `nwr["emergency"="mountain_rescue"](${b});node["emergency"="phone"](${b});`,
  },
  train: {
    icon: "train",
    label: (t) => t.name || "Gare",
    query: (b) => `nwr["railway"~"^(station|halt)$"]["station"!="subway"](${b});`,
  },
  bus: {
    icon: "bus",
    minZoom: 12, // un arrêt tous les 300 m : illisible plus loin
    label: (t) => t.name || "Arrêt de bus",
    query: (b) => `node["highway"="bus_stop"](${b});nwr["amenity"="bus_station"](${b});`,
  },
  view: {
    icon: "view",
    label: (t) => t.name || "Panorama",
    query: (b) => `node["tourism"="viewpoint"](${b});`,
  },
  peak: {
    icon: "peak",
    label: (t) => [t.name || "Col", t.ele && `${Math.round(parseFloat(t.ele))} m`].filter(Boolean).join(" · "),
    query: (b) => `node["natural"~"^(peak|saddle)$"]["name"](${b});node["mountain_pass"="yes"]["name"](${b});`,
  },
};

// Une gare ou un arrêt donne un premier aperçu des passages (stopboard.js).
export function poiPopupHTML(kind, name, lat, lon, details = "") {
  const board = kind === "train" || kind === "bus"
    ? `<div class="stop-board"><button type="button" class="btn stop-board-btn" data-stop="${kind}" data-lat="${lat}" data-lon="${lon}">Prochains départs</button></div>`
    : "";
  return `<div class="popup-title">${icon(POI_DEFS[kind].icon)} ${esc(name)}</div>${details}${board}
     <div class="popup-meta"><a href="https://maps.google.com/?q=${lat},${lon}" target="_blank" rel="noopener">Itinéraire vers ce point</a></div>`;
}

// MapLibre n'a pas de LayerGroup : un groupe de marqueurs DOM est simplement une liste
// qu'on pose et retire d'un bloc. Même contrat que L.layerGroup pour les appelants.
export function markerGroup() {
  let items = [];
  let attached = false;
  return {
    add(marker) {
      items.push(marker);
      if (attached) marker.addTo(map);
      return this;
    },
    addTo() {
      attached = true;
      items.forEach((m) => m.addTo(map));
      return this;
    },
    clear() {
      items.forEach((m) => m.remove());
      items = [];
    },
    remove() {
      attached = false;
      items.forEach((m) => m.remove());
    },
  };
}

const poiState = {};
Object.keys(POI_DEFS).forEach((k) => {
  poiState[k] = { on: false, group: markerGroup(), loading: false };
});

async function refreshPoi(kind) {
  const poiHint = document.getElementById("poi-hint");
  const st = poiState[kind];
  const def = POI_DEFS[kind];
  if (!st.on || st.loading) return;
  if (mapZoom() < (def.minZoom || 10)) {
    st.group.clear();
    poiHint.textContent = "Zoomer pour afficher les points.";
    return;
  }
  st.loading = true;
  poiHint.textContent = "Chargement des points…";
  try {
    const b = map.getBounds();
    const bbox = `${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`;
    const query = `[out:json][timeout:20];(${def.query(bbox)});out center 300;`;
    const elements = (await overpassFetch(query)).elements || [];
    st.group.clear();
    elements.forEach((el) => {
      const lat = el.lat ?? el.center?.lat;
      const lon = el.lon ?? el.center?.lon;
      if (lat == null) return;
      const tags = el.tags || {};
      const marker = domMarker(lat, lon, { element: makeIcon("poi-marker", icon(def.icon), 22) })
        .setPopup(new maplibregl.Popup({ className: "map-popup", offset: 14 })
          .setHTML(poiPopupHTML(kind, def.label(tags), lat, lon,
            `<div class="popup-meta">${tags.ele && kind !== "peak" ? `${esc(tags.ele)} m · ` : ""}${esc(tags.operator)}
             ${tags.opening_hours ? `<br>${esc(tags.opening_hours)}` : ""}</div>`)));
      // Planificateur ouvert : un point d'intérêt cliqué devient un point de passage
      // (ou un repère nommé d'après le POI, si le mode annotation est armé)
      marker.getElement().addEventListener("click", (ev) => {
        if (!planner.active || inNav()) return;
        ev.stopPropagation();
        marker.getPopup()?.remove();
        plannerMapClick({ lat, lng: lon }, def.label(tags));
      });
      st.group.add(marker);
    });
    poiHint.textContent = `${elements.length} point(s) chargé(s) sur la zone affichée.`;
  } catch (err) {
    poiHint.textContent = `Chargement impossible (${err.message}).`;
  } finally {
    st.loading = false;
  }
}

const inNav = () => document.body.classList.contains("nav-active");

// ---- Marqueurs de tracés + survol ----
export const markers = new Map();
let activeTrack = null;
let hoverTrack = null;

// Tracé du parcours sélectionné : dessiné/effacé depuis plusieurs domaines
// (preview, sélection, fermeture de fiche) — encapsulé ici.
export function drawActiveTrack(trail) {
  if (activeTrack) activeTrack.remove();
  activeTrack = drawTrack(trail.segments || trail.track);
  return activeTrack;
}

export function clearActiveTrack() {
  if (activeTrack) activeTrack.remove();
  activeTrack = null;
}

function hoverCardHTML(trail) {
  const url = photoOf(trail);
  const gain = trail.elevationGain ?? state.elev[trail.id]?.gain;
  return `
    <div class="hover-card">
      <div class="hover-photo" style="${url ? `background-image:url('${url}')` : `background-image:${trail.gradient}`}"></div>
      <div class="hover-body">
        <div class="hover-title">${esc(trail.name)}</div>
        <div class="hover-meta">${esc(trail.distance)} km${gain ? ` · ${Math.round(gain)} m D+` : ""} · ${esc(trail.duration)}${trail.bivouac ? " · bivouac" : ""}</div>
      </div>
    </div>`;
}

// MapLibre n'a pas de primitive Tooltip : la carte de survol est un Popup sans chrome
// (ni croix, ni fermeture au clic carte), neutralisé en CSS comme l'était celui de Leaflet.
let hoverPopup = null;

function showHoverCard(trail) {
  hideHoverCard();
  hoverPopup = new maplibregl.Popup({
    className: "hover-tooltip",
    closeButton: false,
    closeOnClick: false,
    closeOnMove: false,
    offset: 14,
    maxWidth: "none",
  })
    .setLngLat([trail.center[1], trail.center[0]])
    .setHTML(hoverCardHTML(trail))
    .addTo(map);
}

function hideHoverCard() {
  hoverPopup?.remove();
  hoverPopup = null;
}

export function addMarker(trail) {
  // Idempotent : un même id peut être reposé (copie enregistrée + entrée catalogue,
  // ré-hydratation au boot) — on retire l'ancien marqueur avant d'en poser un neuf.
  markers.get(trail.id)?.remove();
  const size = trail.osm ? 12 : 16;
  const el = makeIcon(trail.osm ? "trail-marker trail-marker-osm" : "trail-marker", "", size);
  const marker = domMarker(trail.center[0], trail.center[1], { element: el }).addTo(map);

  el.addEventListener("mouseenter", () => {
    showHoverCard(trail);
    if (state.selectedId === trail.id) return;
    hoverTrack?.remove();
    hoverTrack = drawTrack(trail.segments || trail.track, {
      weight: 3.5,
      opacity: 0.9,
      dashArray: "7 9",
    });
  });
  el.addEventListener("mouseleave", () => {
    hideHoverCard();
    hoverTrack?.remove();
    hoverTrack = null;
  });
  el.addEventListener("click", (ev) => {
    // Sans cela le clic atteindrait la carte, qui poserait un point de passage en plus.
    ev.stopPropagation();
    if (inNav()) return; // on suit un tracé : en ouvrir un autre n'a pas de sens ici
    hideHoverCard();
    hoverTrack?.remove();
    hoverTrack = null;
    if (planner.active) {
      plannerMapClick({ lat: trail.center[0], lng: trail.center[1] }, trail.name);
      return;
    }
    if (loops.active) { setLoopStart({ lat: trail.center[0], lng: trail.center[1] }); return; }
    showPreview(trail);
    const card = document.getElementById("trail-preview");
    if (!card.classList.contains("anchored")) revealPoint(trail.center, card);
  });

  markers.set(trail.id, marker);
}

// ---------- Prévisualisation d'un parcours (clic sur la carte) ----------
const accessCache = new Map();

let previewTrail = null;

/** Plus rien n'est choisi sur la carte : ni aperçu, ni tracé. */
export function clearSelection() {
  previewTrail = null;
  document.getElementById("trail-preview").classList.add("hidden");
  closeOverlay("apercu");
  state.selectedId = null;
  clearActiveTrack();
  renderList();
}
const closePreview = () => { if (previewTrail) clearSelection(); };
export const getPreviewId = () => previewTrail?.id;

// Ancre la carte de prévisualisation juste à côté du marqueur cliqué (desktop).
// Sur mobile (≤700 px) on garde la bottom-sheet définie en CSS.
function positionPreview(trail) {
  const el = document.getElementById("trail-preview");
  if (window.innerWidth <= 700) {
    el.classList.remove("anchored", "preview-below");
    el.style.left = el.style.top = el.style.bottom = "";
    return;
  }
  el.classList.add("anchored");
  const pt = map.project([trail.center[1], trail.center[0]]);
  const canvas = map.getCanvas();
  const size = { x: canvas.clientWidth, y: canvas.clientHeight };
  const w = el.offsetWidth || 320;
  const h = el.offsetHeight || 200;
  const gap = 16;
  const side = document.getElementById("results-panel"); // à droite du volet, pas dessus
  const min = side.classList.contains("collapsed") ? 8 : side.offsetLeft + side.offsetWidth + 36;
  const left = Math.max(min, Math.min(pt.x - w / 2, size.x - w - 8));
  let top = pt.y - h - gap;              // au-dessus du point par défaut
  const below = top < 8;
  if (below) top = pt.y + gap;           // pas la place au-dessus → en dessous
  top = Math.min(top, size.y - h - 8);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.bottom = "auto";
  el.classList.toggle("preview-below", below);
}

async function fetchAccess(trail, el) {
  if (!state.lastPos) return;
  const key = `${trail.id}:${state.lastPos.lat.toFixed(3)},${state.lastPos.lon.toFixed(3)}`;
  if (!accessCache.has(key)) {
    el.innerHTML = `<span class="muted">Calcul de l'accès…</span>`;
    try {
      const dest = trackOf(trail)[0];
      const res = await fetchRetry(
        `https://router.project-osrm.org/route/v1/driving/` +
        `${state.lastPos.lon},${state.lastPos.lat};${dest[1]},${dest[0]}?overview=false`,
        { timeout: 15000 }
      );
      const route = (await res.json()).routes?.[0];
      if (!route) throw new Error();
      accessCache.set(key, {
        km: Math.round(route.distance / 1000),
        min: Math.round(route.duration / 60),
      });
    } catch {
      el.innerHTML = `<span class="muted">Accès routier indisponible.</span>`;
      return;
    }
  }
  const a = accessCache.get(key);
  el.innerHTML = `${icon("road")} <strong>${a.km} km</strong> · ${Math.floor(a.min / 60)} h ${String(a.min % 60).padStart(2, "0")} de route depuis ma position`;
}

export function showPreview(trail) {
  state.selectedId = trail.id;
  drawActiveTrack(trail);
  renderList();

  const gain = trail.elevationGain ?? state.elev[trail.id]?.gain;
  document.getElementById("preview-photo").style.cssText = photoStyle(trail);
  document.getElementById("preview-title").textContent = trail.name;
  document.getElementById("preview-meta").innerHTML =
    `<strong>${esc(trail.distance)} km</strong> · ${gain ? `${Math.round(gain)} m D+ · ` : ""}` +
    `<span class="preview-type">${esc(trail.type)}</span> · ${esc(trail.duration)}${trail.bivouac ? " · bivouac" : ""}`;

  const accessEl = document.getElementById("preview-access");
  if (state.lastPos) {
    fetchAccess(trail, accessEl);
  } else {
    accessEl.innerHTML = `<button class="btn" id="preview-locate"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11z"/><circle cx="12" cy="10" r="2.6"/></svg> Distance depuis ma position</button>`;
    accessEl.querySelector("#preview-locate").addEventListener("click", () => {
      navigator.geolocation?.getCurrentPosition(
        (pos) => { savePos(pos); fetchAccess(trail, accessEl); },
        () => (accessEl.innerHTML = `<span class="muted">Position indisponible.</span>`)
      );
    });
  }
  const previewEl = document.getElementById("trail-preview");
  previewEl.classList.remove("hidden");
  openOverlay("apercu", closePreview);
  previewTrail = trail;
  positionPreview(trail);
}

// ---------- Appui long / clic droit sur un point ----------
// Le geste est PRÊTÉ selon le contexte, un seul détecteur pour tous :
//   - hors navigation, il épingle le point (places.js, S-V3-LIEUX) — c'est le rôle par
//     défaut, enregistré au boot par `setPinHandler` pour que map.js n'ait pas à connaître
//     places.js, qui dépend déjà de lui ;
//   - en navigation, nav.js l'emprunte par `setLongPress` pour poser un repère de terrain
//     (S-V2-ANNOT-TERRAIN), et le rend en quittant la nav.
// (Jusqu'à S-V3-LIEUX le rôle par défaut était une bulle de coordonnées en lecture seule :
// elle est absorbée par la feuille du point épinglé, qui affiche décimal + DMS et copie.)
let longPressHandler = null;
let pinHandler = null;
export function setLongPress(fn) { longPressHandler = fn || null; }
export function setPinHandler(fn) { pinHandler = fn || null; }
const onLongPressPoint = (lngLat) => (longPressHandler || pinHandler)?.(lngLat);

// MapLibre n'émet pas `contextmenu` sur un appui long tactile (Leaflet le faisait) :
// sans ce détecteur, épingler un point serait impossible au téléphone.
function enableLongPress(onLongPress) {
  const canvas = map.getCanvasContainer();
  let timer = null;
  let start = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  canvas.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return cancel();
    const t = e.touches[0];
    start = { x: t.clientX, y: t.clientY };
    timer = setTimeout(() => {
      timer = null;
      const rect = canvas.getBoundingClientRect();
      onLongPress(map.unproject([start.x - rect.left, start.y - rect.top]));
    }, 550);
  }, { passive: true });
  // Un doigt qui glisse de plus de 10 px, c'est un déplacement de carte, pas un appui.
  canvas.addEventListener("touchmove", (e) => {
    const t = e.touches[0];
    if (!start || !t) return;
    if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) cancel();
  }, { passive: true });
  canvas.addEventListener("touchend", cancel, { passive: true });
  canvas.addEventListener("touchcancel", cancel, { passive: true });
}

// ---------- Échelle ----------
// Le `ScaleControl` natif est un trait fin d'un pixel avec une étiquette : sur une photo
// satellite ou un topo chargé, il disparaît. Modèle retenu (choix utilisateur, capture
// AllTrails du 20/07/2026) : une **barre graduée à segments alternés** noir/blanc, dont le
// damier porte lui-même le contraste, quel que soit le fond.
const SCALE_MAX_PX = 132;   // largeur maximale allouée à la barre
const SCALE_SEGMENTS = 4;
const SCALE_MID_MIN_PX = 108;  // en deçà, la graduation médiane chevauche celle de droite

// Plus grande distance « ronde » (1, 2 ou 5 × 10ⁿ) tenant dans la largeur allouée : c'est
// ce qui donne des graduations lisibles (0 · 10 · 20 km) plutôt qu'un « 17,3 km ».
function niceDistance(meters) {
  const pow = 10 ** Math.floor(Math.log10(meters));
  const fits = [1, 2, 5, 10].map((f) => f * pow).filter((v) => v <= meters);
  return fits.length ? Math.max(...fits) : pow;
}

const formatDistance = (m) =>
  m >= 1000 ? `${+(m / 1000).toFixed(m % 1000 ? 1 : 0)} km` : `${Math.round(m)} m`;

function initScale() {
  const host = document.getElementById("map-scale");
  const ticksEl = document.getElementById("map-scale-ticks");
  const barEl = document.getElementById("map-scale-bar");
  if (!host) return;

  const update = () => {
    const y = map.getCanvas().clientHeight / 2;
    // Mesuré au milieu de l'écran : la distance couverte par un pixel varie avec la
    // latitude, la lire au centre est ce qui reflète le mieux ce que l'utilisateur voit.
    const span = map.unproject([0, y]).distanceTo(map.unproject([SCALE_MAX_PX, y]));
    if (!(span > 0)) return;
    const total = niceDistance(span);
    const px = (SCALE_MAX_PX * total) / span;
    // La largeur pilote la BARRE, pas la plaque : depuis que l'échelle est posée sur un
    // fond translucide (S-UI-V3), imposer la largeur au conteneur faisait déborder les
    // graduations hors de la plaque (« 50 km100 km » collés au bord).
    host.style.setProperty("--scale-w", `${px}px`);

    barEl.innerHTML = Array.from({ length: SCALE_SEGMENTS }, () => "<i></i>").join("");
    // La graduation médiane n'apparaît que si la barre est assez large pour la porter :
    // en dessous, « 500 m » et « 1 km » se chevauchaient (constaté à z13 sur mobile).
    const ticks = px >= SCALE_MID_MIN_PX ? [0, total / 2, total] : [0, total];
    const classes = ticks.length === 3 ? ["start", "mid", "end"] : ["start", "end"];
    ticksEl.innerHTML = ticks
      .map((v, i) => `<span class="tick-${classes[i]}">${v === 0 ? "0" : formatDistance(v)}</span>`)
      .join("");
  };

  // Au téléphone l'échelle ne se montre que pendant un changement de zoom (ui.css).
  let timer;
  map.on("move", update);
  map.on("zoom", (e) => {
    update();
    if (!e.originalEvent) return; // cadrage de l'appli, pas un geste
    host.classList.add("scale-on");
    clearTimeout(timer);
    timer = setTimeout(() => host.classList.remove("scale-on"), 1800);
  });
  update();
}

// ---------- Boussole ----------
// Révisée le 26/07/2026 (référence : boussole OsmAnd). Affichée en continu. L'aiguille
// suit l'orientation PHYSIQUE réelle du téléphone (capteur, compass.js — repli sur le
// bearing carte si le capteur est indisponible). Un anneau pointillé apparaît AUTOUR du
// bouton seulement quand la carte est pivotée, avec un repère rouge qui indique où est
// le nord de la carte sur cet anneau. Le toucher ouvre la boussole plein écran
// (compassview.js), qui propose de remettre la carte au nord quand elle est pivotée.
let mapNeedleDeg = 0;
let mapSensorHeading = null;

function initCompass() {
  const btn = document.getElementById("btn-compass");
  if (!btn) return;
  const needle = btn.querySelector(".compass-needle");
  const ring = btn.querySelector(".compass-ring");
  btn.classList.remove("hidden");

  const paintNeedle = () => {
    if (!needle) return;
    const target = mapSensorHeading != null ? -mapSensorHeading : -map.getBearing();
    mapNeedleDeg = shortestRotate(mapNeedleDeg, target);
    needle.style.transform = `rotate(${mapNeedleDeg}deg)`;
  };
  const paintRing = () => {
    if (!ring) return;
    const bearing = map.getBearing();
    const rotated = Math.abs(bearing) > 0.5;
    ring.classList.toggle("hidden", !rotated);
    if (rotated) ring.style.transform = `rotate(${-bearing}deg)`;
  };
  const onMapHeading = (h) => { mapSensorHeading = h; requestAnimationFrame(paintNeedle); };

  map.on("rotate", () => { paintNeedle(); paintRing(); });
  map.on("rotateend", () => { paintNeedle(); paintRing(); });
  btn.addEventListener("click", () => {
    startCompass(onMapHeading); // geste utilisateur : couvre la permission iOS
    openCompassView({ orientation: {
      label: () => (Math.abs(map.getBearing()) > 0.5 ? "Remettre la carte au nord" : ""),
      toggle: () => map.jumpTo({ bearing: 0, pitch: 0 }),
    } });
  });
  startCompass(onMapHeading); // marche directement sur Android, sans geste requis
  paintNeedle();
  paintRing();
}

// ---------- Relief 3D (S-V2-CARTE-C) ----------
// Carte 3D façon AllTrails : on incline la caméra et on drape les calques raster sur un
// modèle numérique de terrain. Le relief vient des tuiles d'ÉLÉVATION Terrarium (AWS,
// réponses CORS `*` — audité comme prérequis en S-V2-CARTE-A), dont MapLibre décode
// nativement l'encodage `terrarium` (altitude = R·256 + G + B/256 − 32768).
//
// Togglable ET dégradable (contrainte ROADMAP) : rien de la vague 2 n'en dépend. Par
// défaut éteint — le relief demande le réseau (les tuiles DEM ne sont pas embarquées dans
// les packs), et laisser la carte plate au démarrage évite tout coût GPU non sollicité.
const DEM_SOURCE = "src-dem";
const DEM_TILES = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
// Exagération douce : assez pour lire une crête, pas au point de caricaturer les pentes
// (un facteur trop élevé transforme une colline en aiguille et trompe l'œil sur l'effort).
// EXPORTÉE parce qu'elle ne concerne pas que le rendu : tout code qui place une caméra ou
// lance un rayon doit raisonner dans l'espace RENDU, où le sol est à `alt × ce facteur`.
// Mélanger les deux espaces revient à voler 0,4 × altitude trop bas (cf. fiche3d.js).
export const DEM_EXAGGERATION = 1.4;
const PITCH_3D = 65;
let terrain3d = false;

function ensureDemOn(mapInstance) {
  if (!mapInstance.getSource(DEM_SOURCE)) {
    mapInstance.addSource(DEM_SOURCE, {
      type: "raster-dem",
      tiles: [DEM_TILES],
      tileSize: 256,
      encoding: "terrarium",
      maxzoom: 15, // zoom natif du jeu Terrarium ; MapLibre sur-échantillonne au-delà
    });
  }
}

// Relief + ciel sur une INSTANCE quelconque : la carte principale (set3D) comme la vue 3D
// de fiche (fiche3d.js). C'est ce partage qui a permis de retirer le moteur Three.js — un
// seul rendu de relief dans le projet, celui de MapLibre.
export function enableTerrainOn(mapInstance, { exaggeration = DEM_EXAGGERATION } = {}) {
  ensureDemOn(mapInstance);
  mapInstance.setTerrain({ source: DEM_SOURCE, exaggeration });
  // Ciel atmosphérique : donne l'horizon qui fait tout le rendu « 3D » façon AllTrails.
  // Enveloppé : la propriété `sky` a bougé entre versions de MapLibre, un échec ne doit
  // pas empêcher l'inclinaison (le cœur du rendu).
  try {
    mapInstance.setSky({
      "sky-color": "#b9b9bd", "horizon-color": "#e8e8ea", "fog-color": "#efeff1",
      "sky-horizon-blend": 0.7, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.25,
    });
  } catch { /* ciel indisponible : le relief reste incliné, sans dégradé d'horizon */ }
}

export const is3D = () => terrain3d;

// Géoloc à l'ouverture d'Explorer. `requestLocate` est la routine « ma position » posée
// par initMap ; promptGeolocation ne la déclenche qu'UNE fois (flag persistant), au bon
// moment (première carte affichée), et respecte un refus antérieur — jamais de relance.
let requestLocate = null;
let geolocPrompted = false;
export function promptGeolocation() {
  if (geolocPrompted) return;
  geolocPrompted = true;
  if (localStorage.getItem("sr-geoloc-asked")) return; // déjà proposé (accepté ou refusé)
  if (!navigator.geolocation || !requestLocate) return;
  const ask = () => { localStorage.setItem("sr-geoloc-asked", "1"); requestLocate(); };
  if (navigator.permissions?.query) {
    navigator.permissions
      .query({ name: "geolocation" })
      .then((st) => {
        if (st.state === "granted" || st.state === "prompt") ask();
        else localStorage.setItem("sr-geoloc-asked", "1"); // refus déjà donné : on ne rappelle pas
      })
      .catch(ask); // permissions indisponibles : on laisse l'invite native décider
  } else {
    ask();
  }
}

// Bascule le relief. `setTerrain(null)` remet la carte à plat sans reconstruire le style
// (tracés et marqueurs conservés). Le ciel n'existe qu'en relief : posé/retiré avec lui.
export function set3D(on) {
  terrain3d = on;
  whenMapReady(() => {
    if (on) {
      enableTerrainOn(map);
      if (map.getPitch() < 40) map.easeTo({ pitch: PITCH_3D, duration: 700 });
    } else {
      map.setTerrain(null);
      // Retour au ciel neutre : `setSky({})` remet les défauts sans atmosphère visible —
      // `setSky(null)` est refusé par MapLibre 5 (« object expected ») et polluerait la
      // console. À plat (pitch 0) l'horizon n'est de toute façon pas dans le champ.
      try { map.setSky({}); } catch { /* rien à retirer */ }
      if (map.getPitch() > 0) map.easeTo({ pitch: 0, duration: 500 });
    }
  });
  const btn = document.getElementById("btn-3d");
  btn?.classList.toggle("active", on);
  btn?.setAttribute("aria-pressed", on ? "true" : "false");
}

/** Sélecteur de calques, ouvert depuis la carte comme depuis la navigation. Sans argument : bascule. */
export function toggleLayers(on = !overlayOpen("calques")) {
  document.getElementById("layers-panel").classList.toggle("hidden", !on);
  if (on) openOverlay("calques", () => toggleLayers(false)); else closeOverlay("calques");
}

// MapLibre ouvre le crédit compact au chargement : on le replie, le ⓘ le rouvre.
function foldAttribution(m) {
  const fold = () => {
    const el = m.getContainer().querySelector(".maplibregl-ctrl-attrib.maplibregl-compact-show");
    if (!el) return;
    el.classList.remove("maplibregl-compact-show");
    el.removeAttribute("open");
    m.off("sourcedata", fold);
  };
  m.on("sourcedata", fold);
}

export function initMap() {
  // Pas de NavigationControl : les boutons +/− sont retirés (pincement / molette suffisent) ;
  // la boussole a son propre bouton (#btn-compass). Le crédit des données (obligatoire)
  // tient dans un ⓘ replié.
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");
  foldAttribution(map);
  // Relief 3D : incliner franchement (défaut MapLibre plafonné à 60°) donne la vue rasante
  // qui fait lire une vallée.
  map.setMaxPitch(80);
  initScale();
  initCompass();
  initCompassView();

  document.getElementById("btn-3d")?.addEventListener("click", () => set3D(!terrain3d));

  const layersControl = document.getElementById("layers-control");
  // Le panneau est généré AVANT le câblage ci-dessous, qui interroge le DOM qu'il produit.
  buildLayersPanel(document.getElementById("lp-groups"));
  // Équivalent de L.DomEvent.disableClickPropagation : la pile de contrôles est du DOM
  // posé au-dessus du canvas, ses clics et molettes ne doivent pas piloter la carte.
  ["click", "dblclick", "mousedown", "pointerdown", "wheel", "touchstart"].forEach((ev) =>
    layersControl.addEventListener(ev, (e) => e.stopPropagation())
  );

  document.getElementById("layers-toggle").addEventListener("click", () => toggleLayers());
  document.querySelector("#layers-panel .layers-close").addEventListener("click", () => toggleLayers(false));

  // Cartes-aperçu (fonds) : le clic sur la vignette bascule le calque ; le curseur règle
  // l'opacité (isolé du clic pour ne pas re-basculer la carte). Sur-agrandissement inchangé.
  document.querySelectorAll(".layer-card[data-layer]").forEach((card) => {
    const name = card.dataset.layer;
    const thumb = card.querySelector(".layer-thumb");
    const toggle = () => { layersConfig[name].on = !layersConfig[name].on; applyLayer(name); };
    thumb.addEventListener("click", toggle);
    thumb.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
    });
    card.querySelector(".layer-op")?.addEventListener("input", (e) => {
      e.stopPropagation();
      layersConfig[name].op = Number(e.target.value);
      applyLayer(name);
    });
  });

  // Surcouches (relief, sentiers, VTT, ski, pluie) : interrupteur + opacité fine.
  document.querySelectorAll(".overlay-row[data-layer]").forEach((row) => {
    const name = row.dataset.layer;
    row.querySelector("input[type=checkbox]").addEventListener("change", (e) => {
      layersConfig[name].on = e.target.checked;
      applyLayer(name);
    });
    row.querySelector(".layer-op")?.addEventListener("input", (e) => {
      layersConfig[name].op = Number(e.target.value);
      applyLayer(name);
    });
  });

  LAYER_ORDER.forEach(applyLayer);

  document.querySelectorAll(".overlay-row[data-poi]").forEach((row) => {
    const kind = row.dataset.poi;
    row.querySelector("input[type=checkbox]").addEventListener("change", (e) => {
      poiState[kind].on = e.target.checked;
      if (e.target.checked) {
        poiState[kind].group.addTo();
        refreshPoi(kind);
      } else {
        poiState[kind].group.remove();
      }
    });
  });

  let poiMoveTimer;
  map.on("moveend", () => {
    clearTimeout(poiMoveTimer);
    poiMoveTimer = setTimeout(() => Object.keys(poiState).forEach(refreshPoi), 700);
  });

  // La prévisualisation reste collée à son marqueur pendant les déplacements de carte
  map.on("move", () => {
    if (previewTrail && !document.getElementById("trail-preview").classList.contains("hidden")) {
      positionPreview(previewTrail);
    }
  });

  // ---- Bouton de localisation ----
  // MapLibre n'a pas d'équivalent de `map.locate()` : on passe par l'API géoloc du
  // navigateur, ce qui donne au passage la main sur le message d'erreur.
  let locMarker = null;
  const ACCURACY_SRC = "src-accuracy";

  function showAccuracy(lat, lon, accuracy) {
    const data = circlePolygon(lat, lon, accuracy);
    whenMapReady(() => {
      if (map.getSource(ACCURACY_SRC)) {
        map.getSource(ACCURACY_SRC).setData(data);
        return;
      }
      map.addSource(ACCURACY_SRC, { type: "geojson", data });
      map.addLayer({
        id: "lyr-accuracy-fill", type: "fill", source: ACCURACY_SRC,
        paint: { "fill-color": TRACK_COLOR, "fill-opacity": 0.12 },
      });
      map.addLayer({
        id: "lyr-accuracy-line", type: "line", source: ACCURACY_SRC,
        paint: { "line-color": TRACK_COLOR, "line-width": 1, "line-opacity": 0.7 },
      });
    });
  }

  function runLocate() {
    if (!navigator.geolocation) {
      toast("Géolocalisation indisponible sur cet appareil.", { type: "error" });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude: lat, longitude: lon, accuracy } = pos.coords;
        locMarker?.remove();
        locMarker = domMarker(lat, lon, { element: makeIcon("locate-dot", "", 16) }).addTo(map);
        showAccuracy(lat, lon, accuracy);
        flyToL(lat, lon, Math.min(15, mapZoom() > 15 ? mapZoom() : 15), { duration: 900 });
        savePos(pos);
        if (loops.active) setLoopStart({ lat, lng: lon }); // « ma position » = départ de la boucle
      },
      (err) => toast(err.code === 1 ? "Localisation non autorisée." : "Position introuvable.", { type: "error" }),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  }
  requestLocate = runLocate; // exposé à promptGeolocation (invite d'ouverture d'Explorer)
  document.getElementById("btn-locate").addEventListener("click", runLocate);

  // Clic sur la carte : point de passage si le planificateur est ouvert, départ de
  // boucle si le générateur l'est
  map.on("click", (e) => {
    // Les calques se referment au premier toucher, sans poser de point dessous.
    if (overlayOpen("calques")) { toggleLayers(false); return; }
    // En navigation, un tap carte ne modifie ni brouillon ni boucle (masqués).
    if (inNav()) return;
    // Clic sur le canevas : le planificateur décide seul entre poser un point en bout de
    // course et INSÉRER sur le tracé (hit-test de la couche de tracé), d'où le passage de
    // l'événement entier — `e.point` sert au queryRenderedFeatures.
    if (planner.active) { plannerCanvasClick(e); return; }
    if (loops.active) setLoopStart(e.lngLat);
  });

  // Clic droit (desktop) / appui long (mobile) : épingle le point pointé
  map.on("contextmenu", (e) => onLongPressPoint(e.lngLat));
  enableLongPress(onLongPressPoint);

  document.getElementById("preview-close").addEventListener("click", clearSelection);

  document.getElementById("preview-open").addEventListener("click", () => {
    if (state.selectedId) renderDetail(state.selectedId);
  });

  document.getElementById("preview-follow").addEventListener("click", async () => {
    if (!state.selectedId) return;
    const { initNav, startNavigation } = await import("./nav.js");
    initNav();
    startNavigation(state.selectedId);
  });
}
