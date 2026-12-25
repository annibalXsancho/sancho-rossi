// Sancho Rossi — fond « Rando » : style vectoriel clair dessiné pour l'appli.
// Données OpenFreeMap (schéma OpenMapTiles) + ombrage tiré des tuiles Terrarium.
// Peu de teintes, peu de contraste : le tracé et les noms doivent ressortir.

const SRC = "src-noms"; // même source vectorielle que les étiquettes
const SHADE = "src-ombre";

export const RANDO_TILEJSON = "https://tiles.openfreemap.org/planet";
export const RANDO_DEM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";

export const randoSources = () => ({
  [SRC]: { type: "vector", url: RANDO_TILEJSON },
  [SHADE]: { type: "raster-dem", tiles: [RANDO_DEM], tileSize: 256, encoding: "terrarium", maxzoom: 13 },
});

const width = (...stops) => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops];
const classIn = (...c) => ["in", ["get", "class"], ["literal", c]];
// Un tunnel dessiné en surface traverserait le massif comme une route.
const surface = (...c) => ["all", classIn(...c), ["!=", ["get", "brunnel"], "tunnel"]];
const round = { "line-cap": "round", "line-join": "round" };

const fill = (id, from, color, opacity = 1, filter) => ({
  id, type: "fill", source: SRC, "source-layer": from, ...(filter ? { filter } : {}),
  paint: { "fill-color": color, "fill-opacity": opacity, "fill-antialias": true },
});
const line = (id, from, color, w, filter, extra = {}) => {
  const { min, opacity = 1, dash } = extra;
  return {
    id, type: "line", source: SRC, "source-layer": from,
    ...(filter ? { filter } : {}), ...(min ? { minzoom: min } : {}),
    layout: dash ? {} : round,
    paint: {
      "line-color": color, "line-width": w, "line-opacity": opacity,
      ...(dash ? { "line-dasharray": dash } : {}),
    },
  };
};

const MAJOR = ["motorway", "trunk", "primary"];
const MID = ["secondary", "tertiary"];
const MINOR = ["minor", "service"];

const LAYERS = [
  { id: "sol", type: "background", paint: { "background-color": "#f3f1ea", "background-opacity": 1 } },
  fill("bois", "landcover", "#cfe0bd", 0.85, classIn("wood")),
  fill("prairie", "landcover", "#e0ead0", 0.8, classIn("grass")),
  fill("roche", "landcover", "#e4e1da", 1, classIn("rock")),
  fill("sable", "landcover", "#efe7cf", 1, classIn("sand")),
  fill("glace", "landcover", "#ffffff", 0.95, classIn("ice")),
  fill("ville", "landuse", "#e9e6df", 0.8, classIn("residential", "industrial", "commercial", "retail")),
  fill("parc", "park", "#bfd8aa", 0.22),
  line("parc-bord", "park", "#8fb577", width(6, 0.6, 14, 2), null, { min: 7, opacity: 0.6 }),
  {
    id: "ombre", type: "hillshade", source: SHADE,
    paint: {
      "hillshade-exaggeration": 0.32,
      "hillshade-shadow-color": "#5d5a4c",
      "hillshade-highlight-color": "#ffffff",
      "hillshade-accent-color": "#6f6a58",
    },
  },
  fill("eau", "water", "#b3d5e8"),
  line("riviere", "waterway", "#a3cbe3", width(8, 0.5, 14, 2, 18, 6), null, { min: 8 }),
  fill("bati", "building", "#e0dcd3", 1),
  line("frontiere", "boundary", "#a49fac", width(3, 0.6, 12, 2),
    ["all", ["<=", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]], { dash: [4, 2] }),
  line("rail", "transportation", "#b7b4ae", width(9, 0.5, 16, 2), surface("rail"), { min: 9 }),
  line("route-bord", "transportation", "#d9d4c8", width(9, 1.2, 14, 4, 18, 16),
    surface(...MID, ...MINOR), { min: 11 }),
  line("axe-bord", "transportation", "#e3c98e", width(5, 0.8, 9, 2.2, 14, 7, 18, 22), surface(...MAJOR)),
  line("route-petite", "transportation", "#ffffff", width(11, 0.5, 14, 2.4, 18, 12), surface(...MINOR), { min: 11 }),
  line("route", "transportation", "#ffffff", width(8, 0.5, 14, 3.4, 18, 14), surface(...MID), { min: 8 }),
  line("axe", "transportation", "#fbe3a6", width(5, 0.4, 9, 1.2, 14, 5, 18, 18), surface(...MAJOR)),
  line("piste", "transportation", "#a58d6b", width(10, 0.6, 14, 1.3, 18, 3), classIn("track"), { min: 10, dash: [5, 2] }),
  line("sentier", "transportation", "#8a6d4b", width(10, 0.6, 14, 1.4, 18, 3), classIn("path"), { min: 10, dash: [2, 1.6] }),
];

// La version sombre : mêmes couches, mêmes épaisseurs, d'autres encres.
const NIGHT = {
  sol: "#15181b", bois: "#1b2821", prairie: "#1e2a21", roche: "#272a2e", sable: "#2b2921",
  glace: "#525b62", ville: "#22252a", parc: "#2d4533", "parc-bord": "#4f7658", eau: "#15354f",
  riviere: "#225072", bati: "#2d3137", frontiere: "#746f7f", rail: "#4c5056",
  "route-bord": "#0c0e10", "axe-bord": "#0c0e10", "route-petite": "#3d434a", route: "#4a5159",
  axe: "#7d6c46", piste: "#ab957c", sentier: "#d8ae7c",
};
const NIGHT_SHADE = {
  "hillshade-exaggeration": 0.5,
  "hillshade-shadow-color": "#000000",
  "hillshade-highlight-color": "#646e78",
  "hillshade-accent-color": "#000000",
};
const nightPaint = (l) => l.type === "hillshade"
  ? { ...l.paint, ...NIGHT_SHADE }
  : { ...l.paint, [`${l.type}-color`]: NIGHT[l.id] };
const DAY = { key: "rando", layers: LAYERS };
const DARK = { key: "nuit", layers: LAYERS.map((l) => ({ ...l, paint: nightPaint(l) })) };

export const randoLayers = (prefix = "", visible = false, dark = false) => {
  const { key, layers } = dark ? DARK : DAY;
  return layers.map((l) => ({
    ...l,
    id: `${prefix}${key}-${l.id}`,
    layout: { ...(l.layout || {}), visibility: visible ? "visible" : "none" },
    paint: { ...l.paint },
  }));
};

// Opacité du fond (curseur du sélecteur, assombrissement de nuit). L'ombrage n'a pas de
// propriété d'opacité : son intensité en tient lieu.
export function paintRando(map, factor, visible, dark = false) {
  const { key, layers } = dark ? DARK : DAY;
  for (const l of layers) {
    const id = `${key}-${l.id}`;
    map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    if (l.type === "hillshade") {
      map.setPaintProperty(id, "hillshade-exaggeration", l.paint["hillshade-exaggeration"] * factor);
    } else {
      const prop = `${l.type}-opacity`;
      map.setPaintProperty(id, prop, (l.paint[prop] ?? 1) * factor);
    }
  }
}
