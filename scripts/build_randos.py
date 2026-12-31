#!/usr/bin/env python3
"""Fabrique data/randos/ : les randos balisées d'un à deux jours, massif par massif.

    python3 scripts/build_randos.py [--cache DOSSIER] [--mesures | --longues]

--mesures : refait seulement montées, descentes et sens de marche des tracés déjà livrés.
--longues : ajoute aux randos déjà livrées celles de 20 à 40 km (une à deux journées avec bivouac),
dans tous les massifs. Ceux qui portent "min" dans massifs.json n'ont que celles-là.

Tracés : relations OpenStreetMap (ODbL). Distance et dénivelé sont calculés ici, sur les
mêmes tuiles d'altitude que l'appli (Terrarium), pour que chaque rando ait les deux et se
filtre. Ce qui est troué ou hors gabarit est écarté. HTTP par curl, sans dépendance.
"""
import argparse
import datetime
import json
import math
import pathlib
import re
import struct
import subprocess
import sys
import zlib

sys.dont_write_bytecode = True
from build_itineraires import ROOT, chain, km, length, request, simplify  # noqa: E402

LIST = ROOT / "scripts" / "massifs.json"
OUT = ROOT / "data" / "randos"
DEM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium"
Z = 12
HYST_M = 4            # même hystérésis que js/metrics.js
KM_MIN, KM_MAX = 4, 40
LONG_KM = 20
LONG_GAIN = 300        # en dessous : une voie verte ou un tour de plaine, pas une sortie de massif
DOWNHILL_M = 50       # même seuil que js/state.js
GAIN_MAX = 3000       # au-delà, ce n'est plus deux jours
WHOLE = 0.92          # part du fil principal : en dessous, le tracé est troué
SKIP_NAMES = ("variante", "liaison", "accès", "raccordement", "alternative", "variant", "ciclo", "bike", "mtb")


# ---------- Altitude ----------
def png_rows(raw):
    """PNG 8 bits RVB/RVBA non entrelacé → (lignes d'octets, octets par pixel)."""
    pos, data, bpp, width = 8, b"", 3, 0
    while pos < len(raw):
        size, kind = struct.unpack(">I4s", raw[pos:pos + 8])
        body = raw[pos + 8:pos + 8 + size]
        if kind == b"IHDR":
            width, _, depth, color = struct.unpack(">IIBB", body[:10])
            assert depth == 8 and color in (2, 6) and body[12] == 0, "PNG inattendu"
            bpp = 3 if color == 2 else 4
        elif kind == b"IDAT":
            data += body
        pos += 12 + size
    flat, stride = zlib.decompress(data), width * bpp
    rows, prev = [], bytes(stride)
    for y in range(len(flat) // (stride + 1)):
        f, line = flat[y * (stride + 1)], bytearray(flat[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b, c = prev[i], prev[i - bpp] if i >= bpp else 0
            if f == 1:
                line[i] = (line[i] + a) & 255
            elif f == 2:
                line[i] = (line[i] + b) & 255
            elif f == 3:
                line[i] = (line[i] + (a + b) // 2) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(line)
        prev = line
    return rows, bpp


class Terrain:
    def __init__(self, cache):
        self.cache, self.mem = cache / "dem", {}
        self.cache.mkdir(parents=True, exist_ok=True)

    def tile(self, x, y):
        if (x, y) not in self.mem:
            path = self.cache / f"{Z}-{x}-{y}.png"
            if not path.exists():
                res = subprocess.run(["curl", "-sf", "-m", "60", "--retry", "3", f"{DEM}/{Z}/{x}/{y}.png"],
                                     capture_output=True)
                if res.returncode:
                    raise OSError(f"tuile {x}/{y}")
                path.write_bytes(res.stdout)
            rows, bpp = png_rows(path.read_bytes())
            self.mem[(x, y)] = [[r[i] * 256 + r[i + 1] + r[i + 2] / 256 - 32768 for i in range(0, len(r), bpp)]
                                for r in rows]
        return self.mem[(x, y)]

    def at(self, lat, lon):
        """Altitude par interpolation entre les quatre pixels voisins."""
        n = 2 ** Z * 256
        s = math.sin(math.radians(lat))
        px = (lon + 180) / 360 * n - 0.5
        py = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n - 0.5
        x0, y0 = int(px), int(py)

        def v(x, y):
            return self.tile(x // 256, y // 256)[y % 256][x % 256]

        fx, fy = px - x0, py - y0
        top = v(x0, y0) * (1 - fx) + v(x0 + 1, y0) * fx
        low = v(x0, y0 + 1) * (1 - fx) + v(x0 + 1, y0 + 1) * fx
        return top * (1 - fy) + low * fy


def profile(terrain, line, step=25, spread=3):
    """Altitudes tous les 25 m, lissées sur ± 75 m : même méthode que js/dem.js, donc mêmes chiffres."""
    raw, at, nxt = [], 0, 0
    for i, b in enumerate(line):
        a = line[i - 1] if i else b
        size = math.hypot(b[0] - a[0], (b[1] - a[1]) * math.cos(math.radians(b[0]))) * 111320
        at += size
        while nxt <= at:
            t = 1 - (at - nxt) / size if size else 0
            raw.append(terrain.at(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
            nxt += step
    raw.append(terrain.at(*line[-1]))
    out = []
    for i in range(len(raw)):
        w = min(spread, i, len(raw) - 1 - i)
        weights = [w + 1 - abs(k) for k in range(-w, w + 1)]
        out.append(sum(raw[i + k] * weights[k + w] for k in range(-w, w + 1)) / sum(weights))
    return out


def measure(terrain, line, loop):
    """(tracé, montée, descente), dans le sens qui part du bas : OSM dessine parfois du haut vers le bas."""
    eles = profile(terrain, line)
    up, down = gain(eles), gain([-e for e in eles])
    if not loop and down - up > DOWNHILL_M:
        return line[::-1], down, up
    return line, up, down


def gain(eles):
    total, ref = 0, eles[0]
    for e in eles:
        if e - ref > HYST_M:
            total, ref = total + e - ref, e
        elif ref - e > HYST_M:
            ref = e
    return round(total)


# ---------- Tracés ----------
def candidates(data, area, least=KM_MIN):
    for rel in data["elements"]:
        tags = rel.get("tags", {})
        name = tags.get("name:fr") or tags.get("name", "")
        if rel["type"] != "relation" or not name or "_" in name or any(w in name.lower() for w in SKIP_NAMES):
            continue
        if any(m["type"] == "relation" for m in rel.get("members", [])):
            continue  # itinéraire à étapes : c'est l'affaire de build_itineraires.py
        ways = [[(g["lat"], g["lon"]) for g in m["geometry"] if g] for m in rel.get("members", [])
                if m["type"] == "way" and m.get("geometry") and m.get("role", "") in ("", "forward", "backward", "main")]
        ways = [w for w in ways if len(w) > 1]
        if not ways:
            continue
        chains = chain(ways)
        total, main = length(chains), length(chains[:1])
        if not least <= main <= KM_MAX or main < WHOLE * total:
            continue
        yield rel["id"], name, area, chains[0], main


def remeasure(terrain):
    index = json.loads((OUT / "index.json").read_text())
    for slug in sorted({r["file"] for r in index["routes"]}):
        path = OUT / f"{slug}.json"
        geo = json.loads(path.read_text())
        for r in (r for r in index["routes"] if r["file"] == slug):
            pts, r["gain"], r["loss"] = measure(terrain, geo[str(r["rel"])], r["loop"])
            geo[str(r["rel"])], r["center"] = pts, pts[len(pts) // 2]
        path.write_text(json.dumps(geo, separators=(",", ":")))
        terrain.mem.clear()
        print(f"ok     {slug}", flush=True)
    (OUT / "index.json").write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")))


GROUP = 4  # massifs par demande : le serveur est partagé, mieux vaut peu de requêtes


def fetch_long(massifs, cache):
    """Remplit le cache, quatre massifs par demande. length() additionne les chemins : on ne
    télécharge que ce qui peut convenir."""
    todo = [m for m in massifs if not (cache / f"longues-{m['id']}.json").exists()]
    for i in range(0, len(todo), GROUP):
        group = todo[i:i + GROUP]
        parts = "".join('relation["route"="hiking"]["name"]["network"!~"^(iwn|nwn)$"]'
                        f"({','.join(map(str, m['bbox']))})(if:length()>{LONG_KM * 1000}&&length()<{KM_MAX * 1100});" for m in group)
        data = request(f"({parts});out geom;", 12, (40, 96), 12)
        names = ", ".join(m["name"] for m in group)
        print(f"{'reçu  ' if data else 'ÉCHEC '} {names}", flush=True)
        if not data:
            continue
        for m in group:
            s, w, n, e = m["bbox"]
            mine = [r for r in data["elements"] if (b := r.get("bounds"))
                    and b["minlat"] < n and b["maxlat"] > s and b["minlon"] < e and b["maxlon"] > w]
            (cache / f"longues-{m['id']}.json").write_text(json.dumps({"elements": mine}, ensure_ascii=False))


def add_long(terrain, cache):
    massifs = sorted(json.loads(LIST.read_text()), key=lambda m: "min" not in m)
    fetch_long(massifs, cache)
    index = json.loads((OUT / "index.json").read_text())
    known = json.loads((ROOT / "data" / "itineraires" / "index.json").read_text())["routes"]
    seen = {r["rel"] for r in index["routes"]} | {r["rel"] for r in known}
    names = {(r["name"], r["file"]) for r in index["routes"]}
    missing = []
    for massif in massifs:
        slug, area = massif["id"], massif["name"]
        path = cache / f"longues-{slug}.json"
        if not path.exists():
            missing.append(area)
            continue
        data = json.loads(path.read_text())
        file = OUT / f"{slug}.json"
        geo = json.loads(file.read_text()) if file.exists() else {}
        added = 0
        for rel, name, _, line, dist in candidates(data, area, LONG_KM):
            name = re.sub(r"\s*(=>|->|→)\s*", " – ", name)
            if rel in seen or (name, slug) in names:
                continue
            loop = km(line[0], line[-1]) < 0.3
            try:
                line, up, down = measure(terrain, line, loop)
            except OSError as err:
                print(f"       {err}", flush=True)
                continue
            if not LONG_GAIN <= max(up, down) <= GAIN_MAX:
                continue
            seen.add(rel)
            names.add((name, slug))
            pts = [[round(a, 5), round(b, 5)] for a, b in simplify(line, 12)]
            geo[str(rel)] = pts
            index["routes"].append({"rel": rel, "name": name, "area": area, "file": slug, "km": round(dist, 1), "gain": up,
                                    "loss": down, "loop": loop, "center": pts[len(pts) // 2]})
            added += 1
        terrain.mem.clear()
        if geo:
            file.write_text(json.dumps(geo, separators=(",", ":")))
        print(f"ok     {area}  +{added} sur {len(data['elements'])}", flush=True)
        save(index)
    print(f"{len(index['routes'])} randos, massifs manquants : {', '.join(missing) or 'aucun'}")


def save(index):
    """L'index, avec le pays de chaque massif : le menu les range par pays."""
    index["countries"] = {m["name"]: m["country"] for m in json.loads(LIST.read_text())
                          if any(r["area"] == m["name"] for r in index["routes"])}
    index["date"] = datetime.date.today().isoformat()
    (OUT / "index.json").write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=str(ROOT / ".cache-itineraires"))
    ap.add_argument("--mesures", action="store_true")
    ap.add_argument("--longues", action="store_true")
    args = ap.parse_args()
    cache = pathlib.Path(args.cache)
    cache.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    terrain = Terrain(cache)
    if args.mesures:
        return remeasure(terrain)
    if args.longues:
        return add_long(terrain, cache)

    index, seen, missing = [], set(), []
    for massif in (m for m in json.loads(LIST.read_text()) if "min" not in m):
        slug, area, bbox = massif["id"], massif["name"], ",".join(map(str, massif["bbox"]))
        path = cache / f"massif-{slug}.json"
        if path.exists():
            data = json.loads(path.read_text())
        else:
            data = request('relation["route"="hiking"]["name"]["network"!~"^(iwn|nwn)$"]["ref"!~"^(GR[ 0-9]|E[0-9])"]'
                           f"({bbox});out geom;", 5)
            if not data:
                missing.append(area)
                print(f"ÉCHEC  {area}", flush=True)
                continue
            path.write_text(json.dumps(data, ensure_ascii=False))
        geo = {}
        for rel, name, _, line, dist in candidates(data, area):
            if rel in seen:
                continue
            loop = km(line[0], line[-1]) < 0.3
            try:
                line, up, down = measure(terrain, line, loop)
            except OSError as err:
                print(f"       {err}", flush=True)
                continue
            if up > GAIN_MAX:
                continue
            seen.add(rel)
            pts = [[round(a, 5), round(b, 5)] for a, b in simplify(line, 12)]
            geo[str(rel)] = pts
            index.append({"rel": rel, "name": name, "area": area, "file": slug, "km": round(dist, 1), "gain": up, "loss": down,
                          "loop": loop, "center": pts[len(pts) // 2]})
        (OUT / f"{slug}.json").write_text(json.dumps(geo, separators=(",", ":")))
        print(f"ok     {area}  {len(geo)} randos", flush=True)
        # L'index s'écrit au fil de l'eau : un massif refusé ne fait pas perdre les autres.
        save({"routes": index})
    print(f"{len(index)} randos, massifs manquants : {', '.join(missing) or 'aucun'}")


if __name__ == "__main__":
    main()
