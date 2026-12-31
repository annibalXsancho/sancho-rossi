#!/usr/bin/env python3
"""Fabrique data/itineraires/ à partir de scripts/itineraires.json.

    python3 scripts/build_itineraires.py [--cache DOSSIER] [--force]

Une requête Overpass par itinéraire (géométrie OSM, ODbL). Les réponses brutes restent dans
le cache : relancer le script ne redemande que ce qui manque. HTTP par curl, sans dépendance.
"""
import argparse
import datetime
import json
import math
import pathlib
import subprocess
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
LIST = ROOT / "scripts" / "itineraires.json"
OUT = ROOT / "data" / "itineraires"
ENDPOINTS = ["https://overpass.kumi.systems/api/interpreter", "https://overpass-api.de/api/interpreter"]
# Variantes et accès : hors du fil de l'itinéraire.
SIDE_ROLES = {"alternative", "alternate", "excursion", "approach", "connection", "variant",
              "shortcut", "detour", "link", "access", "optional"}
JOIN_KM = 0.3  # coupure de balisage tolérée entre deux chemins


def request(statements, tries=6, budget=(60, 128), wait=60):
    """Une requête Overpass, ou None si le serveur refuse à chaque essai. `budget` : secondes et Mo
    demandés ; un serveur chargé accepte d'abord les petites demandes."""
    query = f"[out:json][timeout:{budget[0]}][maxsize:{budget[1] << 20}];{statements}"
    for attempt in range(tries):
        url = ENDPOINTS[1] if attempt == 4 else ENDPOINTS[0]  # le secours une seule fois
        res = subprocess.run(["curl", "-s", "-m", "240", "-w", "\n%{http_code}", "--data-urlencode",
                              f"data={query}", url], capture_output=True)
        body, _, status = res.stdout.rpartition(b"\n")
        try:
            data = json.loads(body)
            if "runtime error" not in data.get("remark", ""):
                time.sleep(2)  # serveur partagé
                return data
        except ValueError:
            pass
        print(f"       essai {attempt + 1} refusé ({status.decode()})", flush=True)
        time.sleep(min(10 * (attempt + 1), wait))
    return None


def by_parts(rel_id):
    """Trop gros d'un bloc : la relation seule, puis chacune de ses filles."""
    root = request(f"relation({rel_id});out geom;")
    if not root or not root.get("elements"):
        return None
    elements = list(root["elements"])
    for m in root["elements"][0].get("members", []):
        if m["type"] == "relation":
            sub = request(f"relation({m['ref']});(._;rel(r););out geom;")
            if sub is None:
                return None  # jamais d'itinéraire troué
            elements += sub["elements"]
    return {"elements": elements}


def assembled(entry):
    """Itinéraire sans relation propre : ses tronçons OSM, dans l'ordre donné par la liste."""
    root = {"type": "relation", "id": entry["rel"], "tags": {"type": "superroute", "name": entry["name"]},
            "members": [{"type": "relation", "ref": r, "role": ""} for r in entry["parts"]]}
    elements = [root]
    for part in entry["parts"]:
        sub = request(f"relation({part});(._;rel(r););out geom;")
        if not sub or not sub.get("elements"):
            return None  # jamais d'itinéraire troué
        elements += sub["elements"]
    return {"elements": elements}


def overpass(rel_id, cache, entry=None):
    path = cache / f"{rel_id}.json"
    if path.exists():
        return json.loads(path.read_text())
    if entry and "parts" in entry:
        data = assembled(entry)
    else:
        data = request(f"relation({rel_id});(._;rel(r);rel(r););out geom;", 4) or by_parts(rel_id)
    if data:
        path.write_text(json.dumps(data, ensure_ascii=False))
    return data


def km(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def length(chains):
    return sum(km(c[i - 1], c[i]) for c in chains for i in range(1, len(c)))


def ways_of(rel, rels, seen):
    """Chemins d'une relation et de ses filles, variantes exclues."""
    out = []
    for m in rel.get("members", []):
        if m.get("role", "") in SIDE_ROLES:
            continue
        if m["type"] == "way" and m.get("geometry"):
            pts = [(g["lat"], g["lon"]) for g in m["geometry"] if g]
            if len(pts) > 1 and m["ref"] not in seen:
                seen.add(m["ref"])
                out.append(pts)
        elif m["type"] == "relation" and m["ref"] in rels and ("r", m["ref"]) not in seen:
            seen.add(("r", m["ref"]))
            out += ways_of(rels[m["ref"]], rels, seen)
    return out


def chain(ways):
    """Met les chemins bout à bout, en prolongeant la chaîne par ses deux extrémités."""
    ends = {}
    for i, w in enumerate(ways):
        for p in (w[0], w[-1]):
            ends.setdefault(p, []).append(i)
    free = set(range(len(ways)))

    def pick(point):
        for i in ends.get(point, []):
            if i in free:
                return i
        best, best_d = None, JOIN_KM
        for i in free:
            for p in (ways[i][0], ways[i][-1]):
                if abs(p[0] - point[0]) < 0.004 and abs(p[1] - point[1]) < 0.006:
                    d = km(point, p)
                    if d < best_d:
                        best, best_d = i, d
        return best

    chains = []
    while free:
        start = min(free)
        free.remove(start)
        cur = list(ways[start])
        for _ in range(2):  # la queue, puis la tête
            while (i := pick(cur[-1])) is not None:
                free.remove(i)
                w = ways[i]
                if km(cur[-1], w[-1]) < km(cur[-1], w[0]):
                    w = w[::-1]
                cur += w[1:] if w[0] == cur[-1] else w
            cur.reverse()
        chains.append(cur)
    chains.sort(key=lambda c: length([c]), reverse=True)
    return chains


def simplify(pts, tol_m):
    """Douglas-Peucker, tolérance en mètres."""
    if len(pts) < 3:
        return pts
    k = math.cos(math.radians(pts[0][0]))
    xy = [(lon * 111320 * k, lat * 111320) for lat, lon in pts]
    keep = {0, len(pts) - 1}
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = xy[a], xy[b]
        dx, dy = bx - ax, by - ay
        norm = dx * dx + dy * dy
        worst, worst_d = None, tol_m * tol_m
        for i in range(a + 1, b):
            px, py = xy[i][0] - ax, xy[i][1] - ay
            t = max(0.0, min(1.0, (px * dx + py * dy) / norm)) if norm else 0.0
            d = (px - t * dx) ** 2 + (py - t * dy) ** 2
            if d > worst_d:
                worst, worst_d = i, d
        if worst is not None:
            keep.add(worst)
            stack += [(a, worst), (worst, b)]
    return [pts[i] for i in sorted(keep)]


def pack(chains, tol):
    return [[[round(a, 5), round(b, 5)] for a, b in simplify(c, tol)] for c in chains]


def build(entry, data):
    rels = {e["id"]: e for e in data["elements"] if e["type"] == "relation"}
    root = rels.get(entry["rel"])
    tags = root.get("tags", {}) if root else {}
    if tags.get("route") not in ("hiking", "foot") and tags.get("type") != "superroute":
        return None

    side = set(entry.get("side", []))  # variantes parallèles sans rôle OSM, listées à part
    total = ways_of(root, rels, {("r", i) for i in side})
    if not total:
        return None
    total_km = length(chain(total))
    tol = 30 if total_km > 500 else 12

    seen, stages, direct = set(), [], []
    for m in root.get("members", []):
        if m.get("role", "") in SIDE_ROLES:
            continue
        if m["type"] == "relation" and m["ref"] in rels:
            sub = rels[m["ref"]]
            ways = ways_of(sub, rels, seen)
            if ways:
                t = sub.get("tags", {})
                chains = chain(ways)
                stages.append({
                    "rel": sub["id"],
                    "name": t.get("name:fr") or t.get("name")
                    or (f"{t['from']} → {t['to']}" if t.get("from") and t.get("to") else f"Étape {len(stages) + 1}"),
                    "km": round(length(chains), 1),
                    "segments": pack(chains, tol),
                    **({"side": True} if sub["id"] in side else {}),
                })
        elif m["type"] == "way" and m.get("geometry") and m["ref"] not in seen:
            seen.add(m["ref"])
            direct.append([(g["lat"], g["lon"]) for g in m["geometry"] if g])
    if len(stages) < 2:  # une seule fille n'est pas un découpage
        stages, direct = [], total

    segments = pack(chain(direct), tol) if direct else []
    all_chains = segments + [c for s in stages for c in s["segments"]]
    main = max(all_chains, key=len)
    lats = [p[0] for c in all_chains for p in c]
    lons = [p[1] for c in all_chains for p in c]
    meta = {
        "rel": entry["rel"],
        "name": entry.get("name") or tags.get("name:fr") or tags.get("name"),
        "osmName": tags.get("name", ""),
        "ref": tags.get("ref", ""),
        "country": entry["country"],
        "km": round(total_km, 1 if total_km < 50 else None) if total_km < 50 else round(total_km),
        "center": main[len(main) // 2],
        "bbox": [min(lats), min(lons), max(lats), max(lons)],
        "stages": len(stages),
    }
    geo = {"rel": entry["rel"], "segments": segments, "stages": stages}
    return meta, geo


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=str(ROOT / ".cache-itineraires"))
    ap.add_argument("--force", action="store_true", help="redemander même ce qui est en cache")
    args = ap.parse_args()
    cache = pathlib.Path(args.cache)
    cache.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)

    index, failed = [], []
    for entry in json.loads(LIST.read_text()):
        if args.force:
            (cache / f"{entry['rel']}.json").unlink(missing_ok=True)
        data = overpass(entry["rel"], cache, entry)
        built = data and build(entry, data)
        if not built:
            failed.append(entry)
            print(f"ÉCHEC  {entry['rel']}  {entry['name']}", flush=True)
            continue
        meta, geo = built
        (OUT / f"{entry['rel']}.json").write_text(json.dumps(geo, ensure_ascii=False, separators=(",", ":")))
        index.append(meta)
        print(f"ok     {entry['rel']}  {meta['name']}  {meta['km']} km  {meta['stages']} étapes", flush=True)

    index.sort(key=lambda m: (m["country"], m["name"]))
    (OUT / "index.json").write_text(json.dumps(
        {"date": datetime.date.today().isoformat(), "routes": index}, ensure_ascii=False, separators=(",", ":")))
    print(f"{len(index)} itinéraires, {len(failed)} échecs")


if __name__ == "__main__":
    main()
