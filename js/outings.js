// Sancho Rossi — Sorties prévues (S-V2-SORTIES)
// Réserver un itinéraire pour une date : note libre, lien Google Agenda (URL de
// template, sans clé ni API), sectionnement optionnel en étapes. Store IndexedDB
// séparé (pas un champ du tracé, cf. storage.js v5) : cycle de vie propre, et les
// futures alertes météo par sortie (S-V2-VIGIE-B, backlog) pourront lister les
// sorties datées sans charger les tracés (potentiellement lourds).
import { icon } from "./icons.js";
import { esc } from "./escape.js";
import { askModal } from "./modal.js";
import { state, getTrail, outingsFor, upcomingOutings, estDurationH, gainOf } from "./state.js";
import { loadOutings, putOuting, delOuting, delPackMeta } from "./storage.js";
import { cumulativeKm, hikeHours, fmtDuration, fmtKm, fmtM } from "./metrics.js";
import { getDepartShared } from "./hikeweather.js";
import { touchOutings, tombstone } from "./sync.js";
import { delRecords } from "./recstore.js";
import { toast } from "./toast.js";
import { switchTab } from "./ui.js";
import { getVigilance } from "./vigie.js";
import { pickOuting, startedOuting, finishedOuting, stateOf, localDay } from "./sortie.js";

// ---------- Chargement / persistance ----------
export async function loadFieldOutings() {
  try {
    state.outings = (await loadOutings()) || [];
  } catch (err) {
    console.warn("Sorties prévues illisibles :", err);
    state.outings = [];
  }
}

export function saveOuting(outing) {
  const now = Date.now();
  // On part de l'enregistrement existant : un champ que l'appelant ignore n'est jamais perdu.
  const merged = { ...state.outings.find((o) => o.id === outing.id), ...outing };
  const rec = {
    ...merged,
    id: merged.id || `outing-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    time: merged.time || null,
    note: merged.note || "",
    steps: merged.steps && merged.steps.length ? merged.steps : null,
    createdAt: merged.createdAt || now,
    updatedAt: now,
  };
  const i = state.outings.findIndex((o) => o.id === rec.id);
  if (i >= 0) state.outings[i] = rec; else state.outings.unshift(rec);
  putOuting(rec).catch((err) => {
    console.warn("Sortie non enregistrée :", err);
    toast("Sortie non enregistrée : stockage indisponible.", { type: "error" });
  });
  touchOutings();
  renderOutingsBlock();
  return rec;
}

export function deleteOuting(id) {
  state.outings = state.outings.filter((o) => o.id !== id);
  delOuting(id).catch((err) => console.warn("Suppression de la sortie non persistée :", err));
  delPackMeta(`vigie:${id}`).catch(() => {});
  delRecords(id).catch(() => {});
  tombstone("outings", id);
  touchOutings();
  renderOutingsBlock();
}

// ---------- Cycle de vie (démarrage et fin de la navigation) ----------
export const getOuting = (id) => state.outings.find((o) => o.id === id) || null;

// Reprend la sortie voulue (reprise après rechargement), sinon celle du jour, sinon la crée.
export function beginOuting(trail, { outingId = null, retour = null } = {}) {
  const found = getOuting(outingId) || pickOuting(state.outings, trail.id, localDay());
  const plan = { name: trail.name, distance: trail.distance || 0, gain: gainOf(trail), hours: estDurationH(trail) };
  return saveOuting(startedOuting(found && stateOf(found) !== "terminee" ? found : {}, trail, plan, { retour }));
}

export function finishOuting(id, stats = null, at = undefined) {
  const o = getOuting(id);
  return o ? saveOuting(finishedOuting(o, { stats, now: at })) : null;
}

// ---------- Lien Google Agenda ----------
// URL de template — aucune clé, aucune API, ouverte dans un nouvel onglet sur clic
// explicite (jamais d'auto-ouverture, pour ne pas se heurter au bloqueur de popup).
export function buildGCalUrl(outing, trail) {
  const start = new Date(`${outing.date}T${outing.time || "08:00"}:00`);
  if (isNaN(start.getTime())) return null;
  const hours = hikeHours(trail.distance || 0, trail.elevationGain, trail.elevationLoss);
  const end = new Date(start.getTime() + Math.max(hours, 1) * 3600000);
  const fmt = (d) => d.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const details = [
    outing.note,
    `${trail.distance} km · ${trail.duration || fmtDuration(hours)}${trail.sac?.level ? " · " + trail.sac.level : ""}`,
  ].filter(Boolean).join("\n");
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `Rando — ${trail.name}`,
    dates: `${fmt(start)}/${fmt(end)}`,
    details,
    location: trail.location || "",
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

// ---------- Sectionnement en étapes ----------
// Bornes en km cumulé le long du tracé — décision de LA sortie (pause, bivouac), pas
// une propriété du tracé : deux réservations du même tracé peuvent le découper différemment.
export function stepsWithStats(trail, steps) {
  if (!steps?.length || !trail.track) return [];
  const cum = cumulativeKm(trail.track);
  const eleAtKm = (km) => {
    if (!trail.eles || trail.eles.length !== trail.track.length) return null;
    let i = 0;
    while (i < cum.length - 1 && cum[i] < km) i++;
    return trail.eles[i];
  };
  return steps.map((s) => {
    const distKm = Math.round((s.kmEnd - s.kmStart) * 10) / 10;
    const eStart = eleAtKm(s.kmStart), eEnd = eleAtKm(s.kmEnd);
    const gain = eStart != null && eEnd != null ? Math.max(0, Math.round(eEnd - eStart)) : null;
    return { ...s, distKm, gain };
  });
}

// Section affichée sur la fiche (detail.js) sous le profil, si une sortie planifiée
// avec étapes existe pour ce tracé.
export function outingsSectionHtml(trail) {
  const outing = outingsFor(trail.id).find((o) => o.steps?.length);
  if (!outing) return "";
  const steps = stepsWithStats(trail, outing.steps);
  return `
    <h3 class="section-title">Étapes de la sortie</h3>
    <div>${steps.map((s) => `
      <div class="row">
        <span class="row-main">${esc(s.label || "Étape")}<span class="row-sub">${fmtKm(s.distKm)} km${s.gain != null ? ` · ${fmtM(s.gain)} D+` : ""}</span></span>
      </div>`).join("")}
    </div>`;
}

// ---------- Bloc « Sorties prévues » (panneau Explorer) ----------
export function renderOutingsBlock() {
  const block = document.getElementById("outings-block");
  const list = document.getElementById("outings-list");
  if (!block || !list) return;
  const outings = upcomingOutings();
  block.classList.toggle("hidden", outings.length === 0);
  if (!outings.length) { list.innerHTML = ""; return; }

  list.innerHTML = outings.map((o) => {
    const trail = getTrail(o.trailId);
    const d = new Date(`${o.date}T${o.time || "00:00"}:00`);
    const dateLabel = isNaN(d.getTime())
      ? o.date
      : d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" }) + (o.time ? ` · ${o.time}` : "");
    const vigie = getVigilance(o.id);
    const sub = [stateOf(o) === "en-cours" ? "En cours" : "", dateLabel, vigie ? "météo dégradée" : ""].filter(Boolean).join(" · ");
    return `
      <div class="row outing-item" data-id="${esc(o.id)}" data-trail="${esc(o.trailId)}">
        ${vigie ? `<span class="row-ic" title="${esc(vigie.reason)}">${icon("alert")}</span>` : ""}
        <button type="button" class="row-main">${esc(trail?.name || "Itinéraire supprimé")}
          <span class="row-sub">${esc(sub)}</span>
          ${o.note ? `<span class="row-sub">${esc(o.note.length > 80 ? o.note.slice(0, 80) + "…" : o.note)}</span>` : ""}
        </button>
        <button type="button" class="icon-btn" data-del="${esc(o.id)}" title="Supprimer la sortie" aria-label="Supprimer la sortie">${icon("trash")}</button>
      </div>`;
  }).join("");
}

function bindOutingsList() {
  const list = document.getElementById("outings-list");
  if (!list) return;
  list.addEventListener("click", (e) => {
    const delBtn = e.target.closest("[data-del]");
    if (delBtn) { deleteOuting(delBtn.dataset.del); return; }
    const item = e.target.closest(".outing-item");
    if (item?.dataset.trail && getTrail(item.dataset.trail)) {
      switchTab("carte");
      import("./trails.js").then(({ selectTrail }) => selectTrail(item.dataset.trail));
    }
  });
}

// ---------- Formulaire d'une sortie ----------
// Résout la sortie enregistrée, ou null si on renonce ou si on la supprime.
export function openOutingForm(trail, { existing = null } = {}) {
  // Étapes éditables : la dernière va toujours jusqu'à l'arrivée, elle n'est pas affichée.
  let breaks = existing?.steps?.slice(0, -1).map((s) => ({ label: s.label, km: s.kmEnd })) || [];
  // Par défaut, le départ déjà choisi sur la fiche.
  const [date, time] = existing ? [existing.date || "", existing.time || ""] : getDepartShared().split("T");
  return askModal({
    title: existing ? "Sortie prévue" : "Planifier une sortie",
    body: `
      <div class="modal-section fields-2">
        <label class="field">Date <input type="date" id="outing-date" value="${esc(date)}" /></label>
        <label class="field">Heure <input type="time" id="outing-time" value="${esc(time)}" /></label>
      </div>
      <div class="modal-section">
        <label class="field">Note <textarea id="outing-note" rows="3">${esc(existing?.note || "")}</textarea></label>
      </div>
      <div class="modal-section">
        <div class="section-head"><h3>Étapes</h3>
          <button type="button" class="btn btn-sm" id="outing-add-break">${icon("plus")}Ajouter</button></div>
        <div id="outing-breaks"></div>
      </div>
      <div class="modal-section">
        <label class="row"><span class="row-main">Ajouter à Google Agenda</span>
          <span class="switch"><input type="checkbox" id="outing-gcal" /><span class="slider-sw"></span></span></label>
      </div>`,
    foot: `
      ${existing ? `<button type="button" class="btn" id="outing-delete">Supprimer</button>`
        : `<button type="button" class="btn" data-close>Annuler</button>`}
      <button type="button" class="btn btn-primary" id="outing-save">Enregistrer</button>`,
    wire(el, done) {
      const $ = (sel) => el.querySelector(sel);

      function renderBreaks() {
        $("#outing-breaks").innerHTML = breaks.map((b, i) => `
          <div class="row outing-break" data-i="${i}">
            <input type="text" data-label placeholder="Étape ${i + 1}" aria-label="Nom de l'étape" value="${esc(b.label || "")}" />
            <label class="field-unit"><input type="number" data-km min="0.1" max="${Math.max(trail.distance - 0.1, 0.1)}" step="0.1" value="${b.km ?? ""}" aria-label="Fin de l'étape, en km" /><span>km</span></label>
            <button type="button" class="icon-btn" data-rm title="Retirer" aria-label="Retirer cette étape">${icon("close")}</button>
          </div>`).join("");
      }
      $("#outing-breaks").addEventListener("input", (e) => {
        const b = breaks[+e.target.closest("[data-i]").dataset.i];
        if (e.target.matches("[data-km]")) b.km = parseFloat(e.target.value) || 0;
        else b.label = e.target.value;
      });
      $("#outing-breaks").addEventListener("click", (e) => {
        if (!e.target.closest("[data-rm]")) return;
        breaks.splice(+e.target.closest("[data-i]").dataset.i, 1);
        renderBreaks();
      });
      $("#outing-add-break").addEventListener("click", () => {
        const last = breaks.at(-1);
        const km = last ? Math.min(trail.distance - 0.1, last.km + 1) : trail.distance / 2;
        breaks.push({ label: "", km: Math.round(km * 10) / 10 });
        renderBreaks();
      });

      function buildSteps() {
        const sorted = breaks.filter((b) => b.km > 0 && b.km < trail.distance).sort((a, b) => a.km - b.km);
        if (!sorted.length) return null;
        let kmStart = 0;
        return [...sorted, { km: trail.distance }].map((b, i) => {
          const step = { label: b.label || (i === sorted.length ? "Arrivée" : `Étape ${i + 1}`), kmStart, kmEnd: b.km };
          kmStart = b.km;
          return step;
        });
      }

      $("#outing-save").addEventListener("click", () => {
        if (!$("#outing-date").value) { toast("Date manquante.", { type: "error" }); $("#outing-date").focus(); return; }
        const rec = saveOuting({
          id: existing?.id,
          trailId: trail.id,
          date: $("#outing-date").value,
          time: $("#outing-time").value || null,
          note: $("#outing-note").value.trim(),
          steps: buildSteps(),
          createdAt: existing?.createdAt,
        });
        // Dans le geste, sans quoi le navigateur bloque l'ouverture de l'onglet.
        const url = $("#outing-gcal").checked && buildGCalUrl(rec, trail);
        if (url) window.open(url, "_blank", "noopener");
        toast("Sortie enregistrée.", { type: "success" });
        done(rec);
      });
      $("#outing-delete")?.addEventListener("click", () => {
        deleteOuting(existing.id);
        toast("Sortie supprimée.");
        done(null);
      });
      renderBreaks();
    },
  });
}

export function initOutings() {
  bindOutingsList();
  renderOutingsBlock();
}
