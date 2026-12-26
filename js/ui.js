// Sancho Rossi — coquille UI : thème, navigation par onglets, réglages
import { tick } from "./haptic.js";
import { renderKnown } from "./known.js";
import { esc } from "./escape.js";
import { state } from "./state.js";
import { map, layersConfig, applyLayer, addMarker, markers, promptGeolocation, toggleLayers } from "./map.js";
import { renderAll, renderFavCount } from "./trails.js";
import { closeDetail } from "./detail.js";
import { openOverlay, closeOverlay } from "./overlay.js";
import { renderSafety, saveContacts } from "./security.js";
import { loadWikiPhotos } from "./photos.js";
import { saveTraces, putMeta, clearAll } from "./storage.js";
import { listPacks, deletePack, deleteAllPacks, storageEstimate, listPending, delPending, resumeZonePack, resumePack, packWarning } from "./offline.js";
import { toast } from "./toast.js";
import { initSync, renderSyncStatus, scheduleSync } from "./sync.js";
import { renderOutingsBlock } from "./outings.js";
import { clearRecords } from "./recstore.js";
import { closeBilan, renderPastOutings } from "./bilan.js";
import { forgetSession } from "./session.js";

// Surface approximative d'une bbox, en km² (équirectangulaire — largement suffisant pour
// une étiquette de pack de zone).
function bboxAreaKm2({ s, w, n, e }) {
  const R = 6371;
  const midLat = (((n + s) / 2) * Math.PI) / 180;
  const hKm = (R * (n - s) * Math.PI) / 180;
  const wKm = (R * (e - w) * Math.PI * Math.cos(midLat)) / 180;
  return Math.abs(hKm * wKm);
}

// ---------- Thème ----------
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("sr-theme", theme);
  document.getElementById("setting-theme").value = theme;
}

// ---------- Navigation par onglets ----------
let beforeSettings = "carte";
export const getBeforeSettings = () => beforeSettings;

export function switchTab(name) {
  if (name === "reglages" && state.view !== "reglages") beforeSettings = state.view || "carte";
  // Un clic d'onglet doit toujours répondre : on referme ce qui recouvre tout
  closeDetail();
  closeBilan();
  toggleLayers(false);
  state.view = name;
  // Le retour ramène à la carte, et des réglages à l'onglet d'avant, au lieu de quitter l'appli.
  if (name === "reglages") openOverlay("reglages", () => { if (state.view === "reglages") switchTab(beforeSettings); });
  else {
    closeOverlay("reglages");
    if (name === "carte") closeOverlay("onglet");
    else openOverlay("onglet", () => { if (state.view !== "carte") switchTab("carte"); });
  }
  document.querySelectorAll(".view").forEach((v) => v.classList.add("hidden"));
  document.getElementById(`view-${name}`).classList.remove("hidden");
  document.querySelectorAll(".tab-nav-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === (name === "securite" ? "reglages" : name))
  );
  if (name === "carte") {
    map.resize(); // tout de suite : ce qu'on cadre ensuite tombe juste
    // Explorer : on propose la géoloc à la première ouverture (invite native au bon
    // moment, refus mémorisé — jamais de relance). Voir map.js promptGeolocation.
    promptGeolocation();
  }
  // navview.js (+ nav.js, ~59 ko) n'est chargé qu'à la première ouverture de l'onglet
  // (S11 — poids au chargement) : le module est mis en cache par le navigateur, les
  // ouvertures suivantes sont instantanées.
  if (name === "itineraires") { import("./navview.js").then((m) => m.renderNavView()); renderPastOutings(); renderOffline(); renderKnown(); }
  if (name === "securite") renderSafety();
  if (name === "reglages") {
    import("./navview.js").then((m) => m.renderLayers()); // resynchronise avec le panneau carte
    renderSyncStatus();
    refreshTilesCount();
  }
  scheduleSync(); // no-op si non configuré (S-V2-SYNC) — quasi tous les parcours passent par un changement d'onglet
}

// ---------- Mes randos : packs offline + jauge de stockage (S5, S-V2-PACKS-ZONE) ----------
export async function renderOffline() {
  // Téléchargements de zone interrompus, reprenables (S-V2-PACKS-ZONE).
  const pendEl = document.getElementById("pending-list");
  if (pendEl) {
    const pend = listPending();
    pendEl.innerHTML = pend.length
      ? `<div class="eyebrow pending-head">Téléchargements à reprendre</div>` +
        pend
          .map(
            (p) => `
      <div class="pack-row pack-row-pending">
        <div class="pack-info">
          <strong>${esc(p.name)} <span class="pack-badge">zone · interrompu</span></strong>
          <span class="muted">${p.tileCount.toLocaleString("fr-FR")} tuiles · ${new Date(p.createdAt).toLocaleDateString("fr-FR")}</span>
        </div>
        <div class="pack-row-actions">
          <button class="btn btn-primary" data-resume-pack="${p.id}">Reprendre</button>
          <button class="btn btn-ghost" data-drop-pack="${p.id}">Supprimer</button>
        </div>
      </div>`
          )
          .join("")
      : "";
    pendEl.querySelectorAll("[data-resume-pack]").forEach((b) =>
      b.addEventListener("click", async () => {
        const id = b.dataset.resumePack;
        const label = listPending().find((x) => x.id === id)?.name || "Zone";
        const { runZonePackJob } = await import("./zoneselect.js");
        const { result, err } = await runZonePackJob({
          label,
          job: (onProgress, shouldStop) => resumeZonePack(id, onProgress, shouldStop),
        });
        if (err) toast(`Reprise incomplète : ${err.message}`, { type: "error" });
        else if (result === null) toast("Toujours interrompu.");
        else if (result.incomplete) toast(packWarning(result), { type: "error" });
        else toast(`Zone « ${label} » prête hors-ligne.`, { type: "success" });
        renderOffline();
      })
    );
    pendEl.querySelectorAll("[data-drop-pack]").forEach((b) =>
      b.addEventListener("click", async () => {
        b.disabled = true;
        await delPending(b.dataset.dropPack);
        renderOffline();
      })
    );
  }

  const listEl = document.getElementById("packs-list");
  if (listEl) {
    const packs = listPacks();
    listEl.innerHTML = packs.length
      ? packs
          .map((p) => {
            const badge = p.kind === "zone" ? ` <span class="pack-badge">zone</span>` : "";
            const tail =
              p.kind === "zone" && p.bbox
                ? ` · ~${Math.round(bboxAreaKm2(p.bbox)).toLocaleString("fr-FR")} km²`
                : p.weatherAt ? " · météo" : "";
            return `
      <div class="pack-row">
        <div class="pack-info">
          <strong>${esc(p.name)}${badge}</strong>
          ${p.incomplete ? `<span>${esc(packWarning(p))}</span>` : ""}
          <span class="muted">${p.tileCount.toLocaleString("fr-FR")} tuiles · zoom ${p.deepMax || 15}${p.poiCount ? ` · ${p.poiCount} POI` : ""}${tail} · ${new Date(p.createdAt).toLocaleDateString("fr-FR")}</span>
        </div>
        <div class="pack-row-actions">
          ${p.incomplete ? `<button class="btn btn-primary" data-retry-pack="${p.id}">Reprendre</button>` : ""}
          <button class="btn btn-danger" data-del-pack="${p.id}">Supprimer</button>
        </div>
      </div>`;
          })
          .join("")
      : `<p class="muted">Aucun pack.</p>`;
    listEl.querySelectorAll("[data-retry-pack]").forEach((b) =>
      b.addEventListener("click", async () => {
        const id = b.dataset.retryPack;
        b.disabled = true;
        const { runZonePackJob } = await import("./zoneselect.js");
        const { result, err } = await runZonePackJob({
          label: listPacks().find((x) => x.id === id)?.name || "Pack",
          job: (onProgress, shouldStop) => resumePack(id, onProgress, shouldStop),
        });
        if (err) toast(`Reprise incomplète : ${err.message}`, { type: "error" });
        else if (result?.incomplete) toast(packWarning(result), { type: "error" });
        else if (result) toast("Pack complet, prêt hors-ligne.", { type: "success" });
        renderOffline();
      })
    );
    listEl.querySelectorAll("[data-del-pack]").forEach((b) =>
      b.addEventListener("click", async () => {
        b.disabled = true;
        await deletePack(b.dataset.delPack);
        renderOffline();
      })
    );
  }

  const g = document.getElementById("offline-gauge");
  if (g) {
    const est = await storageEstimate();
    g.innerHTML = est
      ? `<div class="gauge-track"><div class="gauge-fill" style="width:${est.pct.toFixed(1)}%"></div></div>
         <span class="muted">${est.usedMB.toFixed(0)} Mo utilisés${est.quotaMB ? ` sur ${(est.quotaMB / 1024).toFixed(1)} Go disponibles` : ""}</span>`
      : "";
  }
}

// ---------- Réglages : jauge de tuiles en cache ----------
export async function refreshTilesCount() {
  const el = document.getElementById("tiles-count");
  try {
    const cache = await caches.open("sr-tiles-v1");
    const keys = await cache.keys();
    el.textContent = `(${keys.length} tuiles)`;
  } catch {
    el.textContent = "";
  }
}

// Sur iPhone le clavier recouvre la page sans la réduire : `--kb` dit de combien.
function watchKeyboard() {
  const vv = window.visualViewport;
  const measure = () => {
    const hidden = innerHeight - vv.height - vv.offsetTop;
    const kb = hidden > 120 && vv.scale < 1.01 ? Math.round(hidden) : 0; // moins : barre du navigateur
    document.documentElement.style.setProperty("--kb", `${kb}px`);
  };
  vv?.addEventListener("resize", measure);
  vv?.addEventListener("scroll", measure);
}

export function initUi() {
  watchKeyboard();
  const themeSelect = document.getElementById("setting-theme");
  applyTheme(document.documentElement.dataset.theme || "light");
  themeSelect.addEventListener("change", () => applyTheme(themeSelect.value));

  document.querySelectorAll(".tab-nav-btn").forEach((b) =>
    b.addEventListener("click", () => { tick(); switchTab(b.dataset.view); })
  );
  document.getElementById("go-home").addEventListener("click", () => switchTab("carte"));
  document.querySelectorAll("[data-open-settings]").forEach((b) =>
    b.addEventListener("click", () => switchTab("reglages")));
  document.getElementById("settings-security").addEventListener("click", () => switchTab("securite"));
  document.getElementById("settings-back").addEventListener("click", () => switchTab(beforeSettings));

  // ---------- Réglages ----------
  const baseSelect = document.getElementById("setting-baselayer");
  baseSelect.value = ["satellite", "topo", "plan", "nuit", "rando"].find((n) => layersConfig[n].on) || "rando";
  baseSelect.addEventListener("change", () => {
    ["rando", "nuit", "plan", "topo", "satellite"].forEach((n) => {
      layersConfig[n].on = n === baseSelect.value;
      applyLayer(n);
    });
  });

  document.getElementById("btn-clear-tiles").addEventListener("click", async () => {
    await caches.delete("sr-tiles-v1");
    refreshTilesCount();
  });

  document.getElementById("btn-clear-photos").addEventListener("click", () => {
    state.photos = {};
    putMeta("photos", {});
    loadWikiPhotos();
  });

  document.getElementById("btn-export-data").addEventListener("click", () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      favorites: [...state.favorites],
      notes: state.notes,
      gpx: state.imported,
      contacts: state.contacts,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "sancho-rossi-backup.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  const dataInput = document.getElementById("data-file-input");
  document.getElementById("btn-import-data").addEventListener("click", () => dataInput.click());
  dataInput.addEventListener("change", async () => {
    try {
      const payload = JSON.parse(await dataInput.files[0].text());
      (payload.favorites || []).forEach((id) => state.favorites.add(id));
      Object.assign(state.notes, payload.notes || {});
      const known = new Set(state.imported.map((t) => t.id));
      (payload.gpx || []).forEach((t) => {
        // Horodaté à la restauration : prime sur une suppression antérieure déjà synchronisée.
        if (!known.has(t.id)) { t.updatedAt = Date.now(); state.imported.push(t); addMarker(t); }
      });
      const knownContacts = new Set(state.contacts.map((c) => c.id));
      (payload.contacts || []).forEach((c) => { if (!knownContacts.has(c.id)) state.contacts.push(c); });
      localStorage.setItem("sr-favorites", JSON.stringify([...state.favorites]));
      localStorage.setItem("sr-notes", JSON.stringify(state.notes));
      saveContacts();
      renderAll();
      renderFavCount();
      await saveTraces(state.imported);
      toast("Données restaurées.", { type: "success" });
    } catch (err) {
      toast(`Fichier invalide : ${err.message}`, { type: "error" });
    }
    dataInput.value = "";
  });

  document.getElementById("btn-reset-data").addEventListener("click", async () => {
    if (!confirm("Effacer favoris, notes, randos enregistrées, GPX importés, contacts et caches ? Cette action est définitive.")) return;
    ["sr-favorites", "sr-notes", "sr-gpx", "sr-photos", "sr-baselayer", "sr-elev", "sr-contacts", "sr-lastpos", "sr-theme", "sr-map"]
      .forEach((k) => localStorage.removeItem(k));
    forgetSession();
    await deleteAllPacks();   // buckets Cache Storage sr-pack-*
    await clearAll();         // stores IndexedDB (dont manifeste/POI/météo des packs)
    await clearRecords().catch(() => {}); // traces parcourues et photos de sortie
    caches?.delete("sr-tiles-v1");
    location.reload();
  });

  // ---------- Synchronisation (S-V2-SYNC) ----------
  initSync();
  // Contenu adopté depuis le coffre distant (itinéraires/repères/préférences) : le
  // déclencheur (bouton, retour réseau) n'a pas forcément la main sur trails.js/map.js.
  window.addEventListener("sr-sync-changed", (e) => {
    for (const id of e.detail?.removed || []) {
      markers.get(id)?.remove();
      markers.delete(id);
    }
    state.imported.forEach(addMarker);
    renderAll();
    renderFavCount();
    renderOutingsBlock();
    renderPastOutings();
  });
}
