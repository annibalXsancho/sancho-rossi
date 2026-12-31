#!/usr/bin/env python3
"""Contrôle avant mise en ligne : la coquille hors réseau est complète et ses versions ont bougé.

    python3 scripts/verifier.py [COMMIT EN LIGNE]    (défaut : origin/main)

Un fichier modifié sans nouvelle version resterait invisible sur le téléphone ; un fichier
oublié dans sw.js empêcherait l'appli de démarrer hors réseau.
"""
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def git(*args):
    return subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True, check=True).stdout


def versions(html):
    found = dict(re.findall(r'"\./(js/[\w-]+\.js)":\s*"\./js/[\w-]+\.js\?v=(\w+)"', html))
    found.update(re.findall(r'(?:src|href)="((?:js|css)/[\w-]+\.(?:js|css))\?v=(\w+)"', html))
    return found


def cache_name(sw):
    return re.search(r'SHELL_CACHE\s*=\s*"([^"]+)"', sw)[1]


def main():
    base = sys.argv[1] if len(sys.argv) > 1 else "origin/main"
    errors = []
    sw, html = (ROOT / "sw.js").read_text(), (ROOT / "index.html").read_text()
    shell = set(re.findall(r'"([^"]+)"', re.search(r"SHELL_FILES\s*=\s*\[(.*?)\]", sw, re.S)[1])) - {"./"}
    ver = versions(html)
    for path in sorted((ROOT / "js").glob("*.js")):
        name, code = f"js/{path.name}", path.read_text()
        if name not in shell:
            errors.append(f"{name} absent de SHELL_FILES (sw.js)")
        if name not in ver:
            errors.append(f"{name} sans version dans index.html")
        for dep in re.findall(r'(?:from|import)\s*\(?\s*["\']\./([\w-]+\.js)', code):
            if not (ROOT / "js" / dep).exists():
                errors.append(f"{name} importe {dep}, introuvable")
    errors += [f"{f} listé dans sw.js mais absent" for f in sorted(shell) if not (ROOT / f).exists()]
    key = [re.search(r"const DATED = .*?\n", t) for t in (sw, (ROOT / "js/offline.js").read_text())]
    if not all(key) or key[0][0] != key[1][0]:
        errors.append("clé des tuiles différente entre sw.js et js/offline.js")

    changed = set(git("diff", "--name-only", base).split()) & (shell | {"index.html"})
    old = versions(git("show", f"{base}:index.html"))
    for f in sorted(changed & set(old)):
        if ver.get(f) == old[f]:
            errors.append(f"{f} modifié, toujours en v={old[f]}")
    if changed and cache_name(git("show", f"{base}:sw.js")) == cache_name(sw):
        errors.append(f"SHELL_CACHE toujours {cache_name(sw)} alors que {len(changed)} fichiers changent")

    print("\n".join(f"ÉCHEC  {e}" for e in errors) or f"OK  {cache_name(sw)}, {len(changed)} fichiers modifiés")
    sys.exit(bool(errors))


if __name__ == "__main__":
    main()
