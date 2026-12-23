// Sancho Rossi — point d'entrée : orchestration de l'initialisation des modules.
// L'ordre reproduit celui des sections de l'ex-app.js monolithique.
import { state, BASE_TRAILS, getTrail } from "./state.js";
import { initUi, refreshTilesCount, switchTab } from "./ui.js";
import { initMap, addMarker } from "./map.js";
import { initFilters } from "./filters.js";
import { initRecommend, renderRecommendations } from "./recommend.js";
import { initGeoSearch } from "./geosearch.js";
import { initTrails, renderAll, renderFavCount } from "./trails.js";
import { initDetail } from "./detail.js";
import { initCatalog, hydrateCatalog } from "./catalog.js";
import { initPlanner } from "./planner.js";
import { initLoops } from "./loops.js";
import { initSecurity, checkWatch } from "./security.js";
import { initStopBoard } from "./stopboard.js";
import { initMedia } from "./media.js";
import { loadWikiPhotos } from "./photos.js";
import { loadPersisted } from "./storage.js";
import { loadFieldMarks } from "./fieldmarks.js";
import { initPlaces, loadSavedPlaces } from "./places.js";
import { initMeteoMap } from "./meteomap.js";
import { initOffline } from "./offline.js";
import { initExplorer } from "./explorer.js";
import { initOutings, loadFieldOutings, renderOutingsBlock } from "./outings.js";
import { checkOutingsVigilance } from "./vigie.js";
import { initToast, toast } from "./toast.js";
import { checkIncomingShare } from "./share.js";
import { restoreSession, watchSession, compassWasOpen } from "./session.js";
import { runSync, setSyncReady } from "./sync.js";
import { paintIcons } from "./icons.js";
import { initPanels } from "./panels.js";

// Écran de chargement : retiré une fois l'app prête, avec une durée minimale d'affichage
// pour éviter un flash (boot rapide) — jamais de saut de layout, fondu doux.
const bootT0 = performance.now();
const SPLASH_MIN_MS = 500;
function hideSplash() {
  const el = document.getElementById("splash");
  if (!el) return;
  const wait = Math.max(0, SPLASH_MIN_MS - (performance.now() - bootT0));
  setTimeout(() => {
    el.classList.add("splash--gone");
    setTimeout(() => el.remove(), 450);
  }, wait);
}

function initModules() {
  paintIcons();
  initToast();
  initUi();
  initMap();
  initFilters();
  initGeoSearch();
  initTrails();
  initDetail();
  initCatalog();
  initPlanner();
  initLoops();
  initSecurity();
  initStopBoard();
  initMedia();
  initRecommend();
  initExplorer();
  initOutings();
  initPlaces();
  initMeteoMap();
  initPanels();
}

// ---------- Version affichée (Réglages) ----------
const versionEl = document.getElementById("setting-version");
if (versionEl) versionEl.textContent = window.SR_VERSION || "";

// ---------- PWA ----------
if ("serviceWorker" in navigator) {
  // Mise à jour NON silencieuse : quand une nouvelle coquille est prête (SW installé en
  // attente), on PROPOSE un toast « Recharger » au lieu de recharger d'autorité — un
  // rechargement forcé en pleine navigation serait brutal. Le tap active le SW en attente
  // (message SKIP_WAITING) ; le `controllerchange` qui suit recharge une seule fois.
  // Le garde `intentionalUpdate` évite le rechargement au tout premier install (clients.claim).
  let reloading = false;
  let intentionalUpdate = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading || !intentionalUpdate) return;
    reloading = true;
    location.reload();
  });

  let updateOffered = false;
  const offerUpdate = (worker) => {
    if (updateOffered || !worker) return;
    updateOffered = true;
    toast("Mise à jour disponible.", {
      type: "info",
      duration: 0,
      action: {
        label: "Recharger",
        onClick: () => {
          intentionalUpdate = true;
          worker.postMessage({ type: "SKIP_WAITING" });
        },
      },
    });
  };

  navigator.serviceWorker
    .register("sw.js")
    .then((reg) => {
      // Une coquille déjà en attente (mise à jour arrivée pendant une session précédente).
      if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
      // Une mise à jour qui s'installe pendant la session courante — ou qui a commencé
      // avant que cette écoute soit posée.
      const watch = (nw) => {
        nw?.addEventListener("statechange", () => {
          if (nw.state === "installed" && navigator.serviceWorker.controller) offerUpdate(nw);
        });
      };
      watch(reg.installing);
      reg.addEventListener("updatefound", () => watch(reg.installing));
      reg.update().catch(() => {}); // hors-ligne : la coquille en place suffit
    })
    .catch(() => {});
}

// ---------- Boot ----------
// Charge les objets volumineux depuis IndexedDB (+ migration localStorage) avant
// de poser les marqueurs et de rendre les listes. Le catalogue balisé est ré-hydraté
// depuis IndexedDB (zones déjà visitées) ; le reste se charge à la demande à la carte.
// Rien ici n'attend le réseau.
async function boot() {
  let started = false;
  try {
    initModules();
    const persisted = await loadPersisted();
    Object.assign(state, persisted);

    // Manifeste des packs offline chargé avant tout rendu (le bouton « Terrain » de la
    // fiche et la liste des Réglages lisent hasPack/listPacks de façon synchrone).
    await initOffline();

    // Repères posés sur le terrain : jeu minuscule chargé en entier avant les rendus, qui
    // les lisent ensuite de façon synchrone (fiche, profil, navigation).
    await loadFieldMarks();

    // Sorties prévues (S-V2-SORTIES) : même patron, jeu minuscule chargé en entier.
    await loadFieldOutings();

    // Lieux épinglés (S-V3-LIEUX) : même patron encore — chargés en bloc, leurs punaises
    // sont posées sur la carte dans la foulée.
    await loadSavedPlaces();

    // Le catalogue OSM d'abord, puis la graine curatée et les tracés locaux : une copie
    // enregistrée (dans imported) reprend ainsi le marqueur de son homologue catalogue.
    await hydrateCatalog();
    [...state.imported, ...BASE_TRAILS].forEach(addMarker);

    renderAll();
    renderFavCount();
    renderRecommendations(); // idées datées de l'accueil (saison/météo/favoris), après boot data
    renderOutingsBlock();
    refreshTilesCount();
    checkWatch();

    // Alertes sur mes sorties prévues (S-V2-VIGIE-B) : best-effort, ne bloque jamais
    // le boot — le bloc Sorties est déjà affiché, il se met juste à jour si une
    // dégradation météo est détectée depuis la dernière consultation.
    checkOutingsVigilance().then(renderOutingsBlock).catch(() => {});

    // Reprise après rechargement : une session de navigation interrompue (sr-nav)
    // redémarre d'elle-même — le tracé, le HUD et le GPS reviennent sans un geste.
    // Sinon, on revient exactement où l'on était (session.js).
    const NAV_MAX_AGE = 48 * 3600 * 1000; // au-delà du bivouac 2 jours : session caduque
    let savedNav = null;
    try { savedNav = JSON.parse(localStorage.getItem("sr-nav") || "null"); } catch {}
    if (savedNav?.id && Date.now() - savedNav.startedAt < NAV_MAX_AGE && getTrail(savedNav.id)) {
      // nav.js (~59 ko avec navview.js) n'est chargé qu'à la demande (S11) — ici la
      // demande existe dès le boot (session interrompue à reprendre).
      const compass = compassWasOpen(); // lu avant que watchSession ne réécrive l'état
      import("./nav.js").then(({ initNav, startNavigation }) => {
        initNav();
        startNavigation(savedNav.id, { resume: savedNav });
        // Par le bouton : la boussole retrouve aussi son action d'orientation.
        if (compass) document.getElementById("nav-heading").click();
      });
      toast("Navigation reprise.", { type: "success" });
    } else {
      if (savedNav) localStorage.removeItem("sr-nav");
      // Un lien de partage prime : sa modale se propose sur la carte. switchTab redimensionne
      // la carte et propose la géoloc au bon moment (map.js promptGeolocation, une seule fois).
      if (/^#s=./.test(location.hash)) switchTab("carte");
      else restoreSession();
    }
    watchSession();

    loadWikiPhotos();
    hideSplash();

    // Coffre GitHub (S-V2-SYNC) : APRÈS le premier rendu, jamais attendu — un réseau muet ne
    // doit pas retenir l'écran. Autorisé seulement une fois les données locales chargées ;
    // ce qu'il rapporte redessine l'app (événement sr-sync-changed).
    setSyncReady();
    runSync().catch((err) => console.warn("Sync boot :", err));

    // Lien de partage (S-V2-PARTAGE) : après la restauration d'une session en cours (une
    // rando déjà commencée prime), la modale d'import se propose si l'URL en porte un.
    checkIncomingShare();
    started = true;
  } finally {
    // Échec : l'écran de chargement propose « Réessayer » (cf. index.html).
    if (!started) window.srBootFailed?.();
  }
}

boot();
