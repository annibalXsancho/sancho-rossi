// Sancho Rossi — service worker : coquille hors-ligne + cache des tuiles carto
const SHELL_CACHE = "sr-shell-v153";
// Bibliothèques CDN à part : une mise à jour de la coquille ne doit pas les jeter.
const CDN_CACHE = "sr-cdn-v1";
const TILES_CACHE = "sr-tiles-v1";
const MAX_TILES = 1500;
const TILEJSON_WAIT_MS = 2500;

// Bibliothèques CDN — épinglées par version, donc immuables : cache-first sans revalidation.
// Sans ça l'appli ne démarrait hors-ligne que si le cache HTTP du navigateur avait gardé
// MapLibre (1 Mo) — pari intenable. Le cache accepte les réponses opaques (cross-origin
// sans CORS) : elles se rejouent telles quelles. (Leaflet retiré au sprint S-V2-CARTE-B.)
const CDN_ASSETS = [
  "https://unpkg.com/maplibre-gl@5.24.0/dist/maplibre-gl.js",
  "https://unpkg.com/maplibre-gl@5.24.0/dist/maplibre-gl.css",
];
const CDN_HOSTS = ["unpkg.com", "cdn.jsdelivr.net"];

const SHELL_FILES = [
  "./",
  "index.html",
  "css/style.css",
  "css/ui.css",
  "assets/inter-latin.woff2",
  "assets/inter-latin-ext.woff2",
  "assets/grain.svg",
  "assets/contours.svg",
  "js/main.js",
  "js/escape.js",
  "js/geo.js",
  "js/navcam.js",
  "js/navgeo.js",
  "js/state.js",
  "js/storage.js",
  "js/net.js",
  "js/toast.js",
  "js/api.js",
  "js/photos.js",
  "js/mapillary.js",
  "js/weather.js",
  "js/hazards.js",
  "js/sos.js",
  "js/hikeweather.js",
  "js/conditions.js",
  "js/astro.js",
  "js/vigie.js",
  "js/map.js",
  "js/basemap.js",
  "js/compass.js",
  "js/filters.js",
  "js/trails.js",
  "js/detail.js",
  "js/catalog.js",
  "js/brouter.js",
  "js/trailnet.js",
  "js/routing.js",
  "js/metrics.js",
  "js/surface.js",
  "js/profile.js",
  "js/planner.js",
  "js/annotations.js",
  "js/fieldmarks.js",
  "js/places.js",
  "js/meteomap.js",
  "js/geosearch.js",
  "js/nav.js",
  "js/navview.js",
  "js/security.js",
  "js/ui.js",
  "js/session.js",
  "js/offline.js",
  "js/packdialog.js",
  "js/zoneselect.js",
  "js/importgpx.js",
  "js/explorer.js",
  "js/known.js",
  "js/range2.js",
  "js/haptic.js",
  "js/fiche3d.js",
  "js/share.js",
  "js/sharecodec.js",
  "js/gpx.js",
  "js/sync.js",
  "js/syncmerge.js",
  "js/syncfiles.js",
  "js/files.js",
  "js/archive.js",
  "js/zip.js",
  "js/outings.js",
  "js/dem.js",
  "js/sun.js",
  "js/sunview.js",
  "js/transit.js",
  "js/trains.js",
  "js/icons.js",
  "js/viewer.js",
  "js/media.js",
  "js/exif.js",
  "js/stopboard.js",
  "js/emergency.js",
  "js/overlay.js",
  "js/compassview.js",
  "js/ready.js",
  "js/depart.js",
  "js/planmarch.js",
  "js/bilan.js",
  "js/rectrace.js",
  "js/recstore.js",
  "js/recorder.js",
  "js/sortie.js",
  "manifest.json",
  "assets/logo-t.png",
  "assets/splash-relief.svg",
  "assets/logo-192.png",
  "assets/logo-512.png",
  "assets/logo-maskable-192.png",
  "assets/logo-maskable-512.png",
];

const TILE_HOSTS = [
  "tile.openstreetmap.fr",
  "tile.opentopomap.org",
  "server.arcgisonline.com",
  "tile.waymarkedtrails.org",
  "tiles.openfreemap.org",
  "s3.amazonaws.com",
];

// Clé de cache normalisée des tuiles de pack — DOIT rester identique à celle de
// js/offline.js : le sous-domaine rotatif {s} (a/b/c/d) doit taper la même entrée,
// et la date de version des tuiles OpenFreeMap ne compte pas.
const DATED = /^\/planet\/\d{8}_\d+[^/]*\//;
function normTileKey(urlStr) {
  const u = new URL(urlStr);
  u.hostname = u.hostname.replace(/^[a-d]\./, "");
  return `${u.protocol}//${u.hostname}${u.pathname.replace(DATED, "/planet/")}`;
}

const SHELL_PATHS = new Set(SHELL_FILES.map((f) => new URL(f, self.location).pathname));

// MapLibre est demandé sans CORS : sa réponse est alors « opaque », que cache.add() refuse.
// On le télécharge en CORS (repli opaque) et on l'écrit avec put().
async function precacheCdn(url) {
  const cache = await caches.open(CDN_CACHE);
  if (await cache.match(url)) return;
  let res = await caches.match(url); // déjà là dans une ancienne coquille
  if (!res) {
    try { res = await fetch(url, { mode: "cors" }); }
    catch { res = await fetch(url, { mode: "no-cors" }); }
  }
  if (res.ok || res.type === "opaque") await cache.put(url, res);
}

// Cherche une tuile dans les buckets de packs offline (sr-pack-*), servie hors-ligne
// et jamais évincée (contrairement au cache de navigation opportuniste).
async function matchPackTile(urlStr) {
  const key = normTileKey(urlStr);
  const names = (await caches.keys()).filter((n) => n.startsWith("sr-pack-"));
  for (const n of names) {
    const hit = await (await caches.open(n)).match(key);
    if (hit) return hit;
  }
  return null;
}

self.addEventListener("install", (e) => {
  // Pas de skipWaiting() ici : une nouvelle coquille ATTEND que la page propose la mise à
  // jour (toast « Recharger »). L'activation immédiate se fait sur message SKIP_WAITING.
  e.waitUntil(
    caches.open(SHELL_CACHE).then(async (c) => {
      // `reload` : la nouvelle coquille vient du serveur, pas du cache HTTP du navigateur.
      await c.addAll(SHELL_FILES.map((u) => new Request(u, { cache: "reload" })));
      // Les CDN sont pré-chargés en best-effort : un unpkg lent ou injoignable ne doit pas
      // faire échouer l'installation de toute la coquille (addAll est tout-ou-rien).
      await Promise.all(CDN_ASSETS.map((u) => precacheCdn(u).catch(() => {})));
    })
  );
});

// La page (main.js) demande l'activation de la coquille en attente au clic « Recharger ».
self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((names) =>
        Promise.all(
          names
            .filter((n) => n.startsWith("sr-shell-") && n !== SHELL_CACHE)
            .map((n) => caches.delete(n))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function trimTiles() {
  const cache = await caches.open(TILES_CACHE);
  const keys = await cache.keys();
  if (keys.length > MAX_TILES) {
    // Supprime les plus anciennes entrées (ordre d'insertion)
    await Promise.all(keys.slice(0, keys.length - MAX_TILES).map((k) => cache.delete(k)));
  }
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);

  // Tuiles cartographiques : pack offline d'abord, puis cache de navigation, puis réseau.
  if (TILE_HOSTS.some((h) => url.hostname.endsWith(h))) {
    e.respondWith(
      (async () => {
        // Le TileJSON nomme la version courante des tuiles : réseau d'abord, sinon on
        // resterait figé sur celle d'un vieux pack. Mais le fond entier l'attend : un réseau
        // muet (une barre en vallée) laisse la main à la copie locale au bout de 2,5 s.
        if (url.hostname === "tiles.openfreemap.org" && url.pathname === "/planet") {
          const tiles = await caches.open(TILES_CACHE);
          const online = fetch(e.request).then((fresh) => {
            if (fresh.ok) tiles.put(e.request, fresh.clone());
            return fresh.ok ? fresh : null;
          }).catch(() => null);
          e.waitUntil(online);
          const local = async () => (await tiles.match(e.request)) || (await matchPackTile(e.request.url));
          const soon = await Promise.race([online, new Promise((r) => setTimeout(r, TILEJSON_WAIT_MS))]);
          return soon || (await local()) || (await online) || Response.error();
        }
        const packed = await matchPackTile(e.request.url);
        if (packed) return packed;
        const cache = await caches.open(TILES_CACHE);
        const hit = await cache.match(e.request);
        if (hit) return hit;
        const res = await fetch(e.request);
        if (res.ok || res.type === "opaque") {
          cache.put(e.request, res.clone());
          if (Math.random() < 0.02) trimTiles();
        }
        return res;
      })()
    );
    return;
  }

  // Bibliothèques CDN épinglées par version : cache d'abord (l'URL porte la version, le
  // contenu ne change jamais), réseau au premier passage puis mise en cache pour l'offline.
  if (CDN_HOSTS.some((h) => url.hostname.endsWith(h))) {
    e.respondWith(
      (async () => {
        const cache = await caches.open(CDN_CACHE);
        const hit = await cache.match(e.request, { ignoreVary: true });
        if (hit) return hit;
        const res = await fetch(e.request);
        if (res.ok || res.type === "opaque") cache.put(e.request, res.clone());
        return res;
      })()
    );
    return;
  }

  if (url.origin !== location.origin || e.request.method !== "GET") return;

  // Correspondance exacte d'abord : sans elle, `?v=` d'une autre version pourrait répondre.
  const fromShell = async () => {
    const cache = await caches.open(SHELL_CACHE);
    return (await cache.match(e.request)) || (await cache.match(e.request, { ignoreSearch: true }));
  };
  const fromNetwork = async () => {
    const res = await fetch(e.request);
    if (res.ok) {
      const clone = res.clone();
      caches.open(SHELL_CACHE).then((c) => c.put(e.request, clone));
    }
    return res;
  };

  // Coquille : cache d'abord (un réseau muet ne doit pas bloquer le démarrage). Les mises à
  // jour arrivent par une nouvelle version de ce fichier, proposée par « Recharger ».
  // Tout autre fichier de l'origine : réseau d'abord, cache en secours.
  e.respondWith(
    SHELL_PATHS.has(url.pathname)
      ? fromShell().then((hit) => hit || fromNetwork())
      : fromNetwork().catch(fromShell)
  );
});
