// Sancho Rossi — calcul d'itinéraire SUR L'APPAREIL.
//
// Le serveur de calcul (brouter.js) est public et partagé : quand il sature, il met 10 s à
// répondre ou refuse. Le tracé ne doit pas en dépendre. Ce module lit donc le réseau de chemins
// d'OpenStreetMap dans les tuiles vectorielles d'OpenFreeMap (sans clé, déjà utilisées par le
// calque « Noms » ; 10 à 80 ko par carré de 1,7 km), en fait un graphe et y cherche le chemin.
//
// Tout se calcule en coordonnées entières « globales » : le quadrillage 4096 × 4096 des tuiles
// z14, mis bout à bout. Deux chemins qui se touchent dans OSM partagent le même point entier.
const Z = 14, SIZE = 4096, WORLD = 2 ** 26; // 2^14 tuiles × 2^12
const EARTH = 40075016.686;
const SNAP_M = [300, 1000]; // un point s'accroche à la voie la plus proche, d'abord tout près
const TOUCH = 2.2;       // unités (~0,9 m) : jonctions rabotées par la simplification des tuiles
const CELL = 128;        // maille de la recherche de croisements
const MAX_TILES = 110;   // par tronçon : ~2 Mo au pire, soit 20 km à vol d'oiseau
const KEEP_TILES = 240;  // au-delà, on repart d'un graphe neuf

// Coût d'un mètre selon la voie : on marche volontiers sur un sentier, jamais sur une nationale
// s'il existe autre chose. Absent = pas praticable (rail, remontées, autoroute, chantier…).
const COST = {
  path: 1, track: 1.1, minor: 1.15, service: 1.2, tertiary: 2.2, secondary: 3.5, primary: 5, trunk: 9,
};
const FOOT_OK = new Set(["yes", "designated", "permissive"]);

const toX = (lon) => ((lon + 180) / 360) * WORLD;
const toY = (lat) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD;
};
const toLon = (x) => (x / WORLD) * 360 - 180;
const toLat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) * 180) / Math.PI;
// Mètres par unité : Mercator est conforme, une seule échelle par latitude suffit.
const metresAt = (y) => (EARTH / WORLD) / Math.cosh(Math.PI * (1 - (2 * y) / WORLD));
const keyOf = (x, y) => x * WORLD + y;
// Distance (unités) d'un point à une tuile, 0 s'il est dedans.
const gap = ({ x, y }, tx, ty) => Math.hypot(
  Math.max(tx * SIZE - x, 0, x - (tx + 1) * SIZE), Math.max(ty * SIZE - y, 0, y - (ty + 1) * SIZE));

// ---------- Lecture d'une tuile (Mapbox Vector Tile = protobuf) ----------
const utf8 = new TextDecoder();

/** Chemins praticables d'une tuile : [{ tags, cost, level, lines: [[x, y, x, y…]] }] (0…4096). */
export function readWays(bytes) {
  let p = 0;
  const varint = () => {
    let v = 0, s = 1, b;
    do { b = bytes[p++]; v += (b & 127) * s; s *= 128; } while (b > 127);
    return v;
  };
  const skip = (type) => {
    if (type === 0) varint();
    else if (type === 1) p += 8;
    else if (type === 5) p += 4;
    else p += varint();
  };
  // Parcourt les champs d'un message ; `read(champ)` renvoie false pour laisser passer.
  const message = (end, read) => {
    while (p < end) { const k = varint(); if (read(k >> 3) === false) skip(k & 7); }
  };
  const block = () => { const n = varint(); return p + n; };
  const text = () => { const end = block(), s = utf8.decode(bytes.subarray(p, end)); p = end; return s; };
  const signed = () => { const v = varint(); return v % 2 ? -(v + 1) / 2 : v / 2; };

  const ways = [];
  message(bytes.length, (field) => {
    if (field !== 3) return false;
    const end = block();
    const keys = [], values = [], features = [];
    let name = "", scale = 1;
    message(end, (f) => {
      if (f === 1) name = text();
      else if (f === 2) { const stop = block(); features.push(p, stop); p = stop; }
      else if (f === 3) keys.push(text());
      else if (f === 4) {
        let v = null;
        message(block(), (t) => {
          if (t === 1) v = text(); else if (t > 3) v = varint(); else return false;
        });
        values.push(v);
      } else if (f === 5) scale = SIZE / varint();
      else return false;
    });
    if (name === "transportation") {
      for (let i = 0; i < features.length; i += 2) {
        p = features[i];
        let line = false, geometry = 0;
        const props = {};
        message(features[i + 1], (f) => {
          if (f === 3) line = varint() === 2;
          else if (f === 2) { const stop = block(); while (p < stop) { const k = varint(); props[keys[k]] = values[varint()]; } }
          else if (f === 4) { geometry = p; p = block(); }
          else return false;
        });
        const way = line && geometry ? walkable(props) : null;
        if (!way) continue;
        p = geometry;
        const stop = block();
        let x = 0, y = 0, cur = null;
        while (p < stop) {
          const command = varint();
          for (let n = command >> 3; n > 0 && (command & 7) < 3; n--) {
            x += signed(); y += signed();
            if ((command & 7) === 1) way.lines.push(cur = []);
            cur.push(x * scale, y * scale);
          }
        }
        ways.push(way);
      }
    }
    p = end;
  });
  return ways;
}

function walkable({ class: cls, subclass, foot, access, surface, brunnel, layer, indoor }) {
  const base = COST[cls];
  if (!base || indoor || foot === "no" || foot === "private") return null;
  if (access === "no" && !FOOT_OK.has(foot)) return null; // privé ou interdit
  if (subclass === "platform") return null;
  const highway = cls === "path" ? subclass || "path" : cls === "minor" ? "unclassified" : cls;
  const tags = { highway };
  if (surface) tags.surface = surface;
  const level = brunnel === "bridge" || brunnel === "tunnel" ? `${brunnel}${layer ?? ""}` : "";
  return { tags, level, lines: [], cost: highway === "cycleway" ? 1.3 : base };
}

// ---------- Du dessin au graphe ----------
/** Morceaux d'une ligne à l'intérieur de la tuile (le dessin déborde de 64 unités). */
function clip(line) {
  const out = [];
  let cur = null;
  for (let i = 0; i + 3 < line.length; i += 2) {
    const x0 = line[i], y0 = line[i + 1], dx = line[i + 2] - x0, dy = line[i + 3] - y0;
    let t0 = 0, t1 = 1;
    for (const [d, from] of [[dx, x0], [dy, y0]]) {
      if (!d) { if (from < 0 || from > SIZE) t1 = -1; continue; }
      const a = -from / d, b = (SIZE - from) / d;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    }
    if (t0 >= t1) { cur = null; continue; }
    const at = (t) => [Math.round(x0 + t * dx), Math.round(y0 + t * dy)];
    if (!cur || t0 > 0) out.push(cur = at(t0));
    cur.push(...at(t1));
    if (t1 < 1) cur = null;
  }
  return out;
}

/** Fait partager un point aux lignes qui se croisent ou se touchent sans en avoir un. */
function join(lines) {
  const cells = new Map(), cuts = lines.map(() => new Map());
  lines.forEach(({ pts, level }, l) => {
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const [xa, ya, xb, yb] = [pts[i], pts[i + 1], pts[i + 2], pts[i + 3]];
      const seg = { l, i, level, xa, ya, xb, yb };
      const x1 = Math.floor((Math.max(xa, xb) + 3) / CELL), y1 = Math.floor((Math.max(ya, yb) + 3) / CELL);
      for (let cx = Math.floor((Math.min(xa, xb) - 3) / CELL); cx <= x1; cx++) {
        for (let cy = Math.floor((Math.min(ya, yb) - 3) / CELL); cy <= y1; cy++) {
          const k = cx * 4096 + cy, cell = cells.get(k);
          if (!cell) { cells.set(k, [seg]); continue; }
          for (const other of cell) meet(seg, other);
          cell.push(seg);
        }
      }
    }
  });
  function cut(s, x, y) {
    if ((x === s.xa && y === s.ya) || (x === s.xb && y === s.yb)) return;
    const list = cuts[s.l].get(s.i) || [];
    if (!list.some((q) => q[0] === x && q[1] === y)) list.push([x, y]);
    cuts[s.l].set(s.i, list);
  }
  function near(s, x, y) { // le point touche-t-il l'intérieur du segment ?
    const dx = s.xb - s.xa, dy = s.yb - s.ya, len2 = dx * dx + dy * dy;
    if (!len2) return false;
    const t = ((x - s.xa) * dx + (y - s.ya) * dy) / len2;
    return t > 0 && t < 1 && Math.hypot(s.xa + t * dx - x, s.ya + t * dy - y) <= TOUCH;
  }
  function meet(a, b) {
    if (a.level !== b.level || (a.l === b.l && Math.abs(a.i - b.i) <= 2)) return;
    if (Math.max(a.xa, a.xb) + 3 < Math.min(b.xa, b.xb) || Math.max(b.xa, b.xb) + 3 < Math.min(a.xa, a.xb)
      || Math.max(a.ya, a.yb) + 3 < Math.min(b.ya, b.yb) || Math.max(b.ya, b.yb) + 3 < Math.min(a.ya, a.yb)) return;
    let touch = false;
    for (const [s, o] of [[a, b], [b, a]]) {
      for (const [x, y] of [[s.xa, s.ya], [s.xb, s.yb]]) {
        if ((x === o.xa && y === o.ya) || (x === o.xb && y === o.yb)) touch = true;
        else if (near(o, x, y)) { cut(o, x, y); touch = true; }
      }
    }
    if (touch) return;
    const ax = a.xb - a.xa, ay = a.yb - a.ya, bx = b.xb - b.xa, by = b.yb - b.ya, det = ax * by - ay * bx;
    if (!det) return;
    const t = ((b.xa - a.xa) * by - (b.ya - a.ya) * bx) / det, u = ((b.xa - a.xa) * ay - (b.ya - a.ya) * ax) / det;
    if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return;
    const x = Math.round(a.xa + t * ax), y = Math.round(a.ya + t * ay);
    cut(a, x, y);
    cut(b, x, y);
  }
  lines.forEach((line, l) => {
    if (!cuts[l].size) return;
    const pts = [];
    for (let i = 0; i < line.pts.length; i += 2) {
      const x = line.pts[i], y = line.pts[i + 1];
      pts.push(x, y);
      const list = cuts[l].get(i);
      if (list) for (const q of list.sort((m, n) => Math.hypot(m[0] - x, m[1] - y) - Math.hypot(n[0] - x, n[1] - y))) pts.push(...q);
    }
    line.pts = pts;
  });
}

/** Réseau de chemins, rempli tuile par tuile. `getTile(x, y)` → octets de la tuile z14. */
export function createNet(getTile) {
  let tiles, nodes, parent, busy = 0;
  const reset = () => { tiles = new Map(); nodes = new Map(); parent = new Map(); };
  reset();
  // Îlots : deux points ne sont reliables que s'ils sont du même (union-find).
  const root = (k) => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(k) !== r) { const next = parent.get(k); parent.set(k, r); k = next; }
    return r;
  };

  // Bord de tuile : chaque côté arrondit le passage de son côté, à une ou deux unités près.
  function borderKey(x, y) {
    const k = keyOf(x, y);
    if (nodes.has(k)) return k;
    for (let d = 1; d <= 3; d++) {
      for (const s of [d, -d]) {
        const q = x % SIZE === 0 ? keyOf(x, y + s) : keyOf(x + s, y);
        if (nodes.get(q)?.border) return q;
      }
    }
    return k;
  }

  function add(tx, ty, ways) {
    const ox = tx * SIZE, oy = ty * SIZE;
    const lines = ways.flatMap((way) => way.lines.flatMap(clip).filter((pts) => pts.length > 3)
      .map((pts) => ({ way, level: way.level, pts: pts.map((v, i) => v + (i % 2 ? oy : ox)) })));
    join(lines);
    const seen = new Map();
    for (const { pts } of lines) {
      for (let i = 0; i < pts.length; i += 2) {
        const k = keyOf(pts[i], pts[i + 1]);
        seen.set(k, (seen.get(k) || 0) + 1);
      }
    }
    const edges = [];
    for (const { way, pts } of lines) {
      let from = 0;
      for (let i = 2; i < pts.length; i += 2) {
        if (i < pts.length - 2 && seen.get(keyOf(pts[i], pts[i + 1])) < 2) continue;
        const edge = makeEdge(way, pts.slice(from, i + 2));
        from = i;
        if (edge) edges.push(edge);
      }
    }
    return edges;
  }

  function makeEdge(way, pts) {
    const n = pts.length, metres = metresAt(pts[1]);
    let len = 0;
    for (let i = 2; i < n; i += 2) len += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
    if (!len) return null;
    const edge = { way, pts, len: len * metres, a: 0, b: 0 };
    for (const [end, i] of [["a", 0], ["b", n - 2]]) {
      const x = pts[i], y = pts[i + 1], border = x % SIZE === 0 || y % SIZE === 0;
      const k = border ? borderKey(x, y) : keyOf(x, y);
      if (!nodes.has(k)) { nodes.set(k, { x, y, border, edges: [] }); parent.set(k, k); }
      nodes.get(k).edges.push(edge);
      edge[end] = k;
    }
    parent.set(root(edge.a), root(edge.b));
    return edge;
  }

  const load = (tx, ty) => {
    const id = `${tx}/${ty}`;
    if (!tiles.has(id)) {
      const mine = tiles;
      const job = getTile(tx, ty).then((bytes) => {
        if (mine === tiles) job.edges = add(tx, ty, readWays(bytes));
      });
      job.edges = [];
      job.catch(() => mine.delete(id)); // coupure : on réessaiera
      tiles.set(id, job);
    }
    return tiles.get(id);
  };

  /** Voies les plus proches du point, une par îlot, de la plus proche à la plus lointaine. */
  function snap({ x, y }, within) {
    const metres = metresAt(y), reach = within / metres, best = new Map();
    for (let tx = Math.floor((x - reach) / SIZE); tx <= Math.floor((x + reach) / SIZE); tx++) {
      for (let ty = Math.floor((y - reach) / SIZE); ty <= Math.floor((y + reach) / SIZE); ty++) {
        for (const edge of tiles.get(`${tx}/${ty}`)?.edges || []) {
          const { pts } = edge;
          let along = 0;
          for (let i = 0; i + 3 < pts.length; i += 2) {
            const dx = pts[i + 2] - pts[i], dy = pts[i + 3] - pts[i + 1], len2 = dx * dx + dy * dy;
            const t = len2 ? Math.min(1, Math.max(0, ((x - pts[i]) * dx + (y - pts[i + 1]) * dy) / len2)) : 0;
            const px = pts[i] + t * dx, py = pts[i + 1] + t * dy, off = Math.hypot(px - x, py - y);
            if (off <= reach) {
              const island = root(edge.a), hit = best.get(island);
              if (!hit || off < hit.off) best.set(island, { island, off, edge, i, x: px, y: py, at: (along + t * Math.sqrt(len2)) * metres });
            }
            along += Math.sqrt(len2);
          }
        }
      }
    }
    return [...best.values()].sort((a, b) => a.off - b.off);
  }

  /** Morceau d'une voie entre deux abscisses : points du dessin, dans le sens de la marche. */
  function piece(edge, from, to) {
    const { pts } = edge, metres = metresAt(pts[1]), out = [];
    const lo = Math.min(from, to), hi = Math.max(from, to);
    let along = 0;
    const at = (i, t) => [pts[i] + t * (pts[i + 2] - pts[i]), pts[i + 1] + t * (pts[i + 3] - pts[i + 1])];
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const len = Math.hypot(pts[i + 2] - pts[i], pts[i + 3] - pts[i + 1]) * metres;
      if (!out.length && lo <= along + len + 0.01) out.push(at(i, len ? Math.min(1, (lo - along) / len) : 0));
      if (out.length) {
        if (hi <= along + len + 0.01) { out.push(at(i, len ? Math.min(1, (hi - along) / len) : 1)); break; }
        out.push([pts[i + 2], pts[i + 3]]);
      }
      along += len;
    }
    return from <= to ? out : out.reverse();
  }

  /** A* entre deux points accrochés. → { cost, steps: [{ way, pts, len }] } ou null. */
  function search(A, B) {
    const metres = metresAt(Math.min(A.y, B.y)) * 0.999; // au plus court : l'estimation ne surévalue pas
    const guess = (x, y) => Math.hypot(x - B.x, y - B.y) * metres;
    const cost = new Map(), via = new Map(), heap = [];
    const push = (k, g, from) => {
      if (g >= (cost.get(k) ?? Infinity)) return;
      cost.set(k, g);
      via.set(k, from);
      const node = nodes.get(k), item = [g + guess(node.x, node.y), k, g];
      let i = heap.push(item) - 1;
      while (i > 0) { const up = (i - 1) >> 1; if (heap[up][0] <= item[0]) break; heap[i] = heap[up]; i = up; }
      heap[i] = item;
    };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
          if (heap[c][0] >= last[0]) break;
          heap[i] = heap[c];
          i = c;
        }
        heap[i] = last;
      }
      return top;
    };
    const part = (edge, from, to) => Math.abs(to - from) * edge.way.cost;
    push(A.edge.a, part(A.edge, A.at, 0), null);
    push(A.edge.b, part(A.edge, A.at, A.edge.len), null);
    let best = A.edge === B.edge ? { cost: part(A.edge, A.at, B.at), end: null } : { cost: Infinity };
    while (heap.length) {
      const [f, k, g] = pop();
      if (f >= best.cost) break;
      if (g > cost.get(k)) continue;
      for (const [end, at] of [[B.edge.a, 0], [B.edge.b, B.edge.len]]) {
        if (k === end && g + part(B.edge, at, B.at) < best.cost) best = { cost: g + part(B.edge, at, B.at), end: k, at };
      }
      for (const edge of nodes.get(k).edges) {
        push(edge.a === k ? edge.b : edge.a, g + edge.len * edge.way.cost, { edge, k });
      }
    }
    if (best.cost === Infinity) return null;
    if (best.end === null) return { cost: best.cost, steps: [{ way: A.edge.way, pts: piece(A.edge, A.at, B.at) }] };
    const steps = [{ way: B.edge.way, pts: piece(B.edge, best.at, B.at) }];
    let k = best.end;
    for (let s = via.get(k); s; s = via.get(k)) {
      steps.push({ way: s.edge.way, pts: s.edge.a === s.k ? piece(s.edge, 0, s.edge.len) : piece(s.edge, s.edge.len, 0) });
      k = s.k;
    }
    steps.push({ way: A.edge.way, pts: piece(A.edge, A.at, A.edge.a === k ? 0 : A.edge.len) });
    return { cost: best.cost, steps: steps.reverse() };
  }

  /**
   * Tuiles où peut passer un chemin de `length` mètres entre A et B (une ellipse), ou à moins de
   * `within` mètres de l'un des deux ; les plus proches d'abord. null : bien trop.
   */
  function area(A, B, length, within) {
    const metres = metresAt((A.y + B.y) / 2), sum = length / metres, out = [];
    const near = within / metres;
    const grow = Math.max(near, (sum - Math.hypot(A.x - B.x, A.y - B.y)) / 2);
    const range = (a, b) => [Math.floor((Math.min(a, b) - grow) / SIZE), Math.floor((Math.max(a, b) + grow) / SIZE)];
    const [x0, x1] = range(A.x, B.x), [y0, y1] = range(A.y, B.y);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4000) return null;
    for (let tx = x0; tx <= x1; tx++) {
      for (let ty = y0; ty <= y1; ty++) {
        const a = gap(A, tx, ty), b = gap(B, tx, ty);
        if (a + b <= sum || a <= near || b <= near) out.push([a + b, tx, ty]);
      }
    }
    return out.sort((a, b) => a[0] - b[0]);
  }

  /** Chemin entre deux points [lat, lon] : { cost, steps }, ou null si aucun ne les relie. */
  async function leg(from, to) {
    if (!busy && tiles.size > KEEP_TILES) reset();
    busy++;
    try { return await find(from, to); } finally { busy--; }
  }

  async function find(from, to) {
    const A = { x: toX(from[1]), y: toY(from[0]) }, B = { x: toX(to[1]), y: toY(to[0]) };
    const direct = Math.hypot(A.x - B.x, A.y - B.y) * metresAt((A.y + B.y) / 2);
    let length = direct * 1.15 + 300, within = SNAP_M[0], tried = 0, found = null, failure = null;
    const lost = []; // tuiles injoignables : demandées une seule fois
    const reachable = ([, tx, ty]) => !lost.some(([x, y]) => x === tx && y === ty);
    for (let round = 0; round < 5; round++) {
      const all = area(A, B, length, within);
      if (!all || (!round && all.length > MAX_TILES)) throw Object.assign(new Error("trop loin"), { far: true });
      const want = all.slice(0, MAX_TILES).filter(reachable);
      if (tried === within && want.every(([, tx, ty]) => tiles.has(`${tx}/${ty}`))) break; // plus rien à apprendre
      tried = within;
      await Promise.all(want.map(([, tx, ty]) => load(tx, ty).catch((err) => { lost.push([tx, ty]); failure = err; })));
      if (failure && !want.some(reachable)) throw failure;
      const starts = snap(A, within), ends = snap(B, within);
      if ((!starts.length || !ends.length) && within < SNAP_M[1]) { within = SNAP_M[1]; continue; }
      let pair = null;
      for (const s of starts) {
        const e = ends.find((c) => c.island === s.island);
        if (e && (!pair || s.off + e.off < pair.off)) pair = { s, e, off: s.off + e.off };
      }
      // Une voie plus proche du point est peut-être dans la tuile qui manque : ne rien inventer.
      if (pair && lost.some(([tx, ty]) => gap(A, tx, ty) < pair.s.off || gap(B, tx, ty) < pair.e.off)) throw failure;
      found = pair && search(pair.s, pair.e);
      // Un chemin de ce coût ne peut pas sortir de l'ellipse correspondante : si elle est déjà
      // chargée, c'est le meilleur. Sinon on élargit une fois de plus.
      length = found ? Math.max(length, found.cost) : length * 1.8;
    }
    if (!found && failure) throw failure; // « aucun sentier » se dit quand on a tout regardé
    return found;
  }

  return { leg, size: () => ({ tiles: tiles.size, nodes: nodes.size }) };
}

/** Suite de points [lat, lon] d'un chemin, sans doublons, et ses voies au format de brouter.js. */
export function toRoute({ steps }) {
  const track = [], ways = [];
  for (const { way, pts } of steps) {
    let len = 0;
    pts.forEach(([x, y], i) => {
      if (i) len += Math.hypot(x - pts[i - 1][0], y - pts[i - 1][1]);
      const p = [+toLat(y).toFixed(6), +toLon(x).toFixed(6)], last = track[track.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) track.push(p);
    });
    if (!len) continue;
    const distM = len * metresAt(pts[0][1]), [lat, lon] = track[track.length - 1], prev = ways[ways.length - 1];
    if (prev && prev.tags === way.tags) Object.assign(prev, { lat, lon, distM: prev.distM + distM });
    else ways.push({ lat, lon, distM, tags: way.tags });
  }
  return { track, ways };
}
