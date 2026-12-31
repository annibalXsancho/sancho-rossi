// Sancho Rossi — l'écran « Sortie » : tout ce qui prépare une journée, sur une seule page.
// Quand, la journée heure par heure, sur place, sécurité, à emporter. L'heure de départ n'est
// saisie qu'ici. « Démarrer » reste toujours actif : l'écran informe, il ne retient personne.
import { icon } from "./icons.js";
import { esc } from "./escape.js";
import { state, getTrail, trackOf, gainOf, estDurationH, outingsFor } from "./state.js";
import { statusLine, hm, lightInfo, weatherLine, waterLine, offlineLine } from "./ready.js";
import { timeline } from "./planmarch.js";
import { fmtDuration } from "./metrics.js";
import { emergencyHtml } from "./emergency.js";
import { ensureSavedCopy } from "./trails.js";
import { getOuting, saveOuting, openOutingForm } from "./outings.js";
import { stateOf, localDay, localTime } from "./sortie.js";
import { getDepartChosen, setDepartShared } from "./hikeweather.js";
import { preparePlan, profileOf, contactHref, armWatch, getWatch, ALERT_DELAY_H } from "./security.js";
import { downloadPack, closeDetail } from "./detail.js";
import { openOverlay, closeOverlay } from "./overlay.js";
import { initNav, startNavigation } from "./nav.js";
import { switchTab } from "./ui.js";
import { hasPack } from "./offline.js";

let panel = null;
let trail = null;
let depart = null;      // Date
let retour = null;      // Date | null
let retourEdited = false;
let prepared = null;    // à qui le plan a été préparé : { key, name }
let outingId = null;    // la sortie enregistrée que cet écran modifie, s'il y en a une
let seq = 0;

const localInput = (d) => {
  if (!d) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const planKey = () => `${trail.id}|${retour?.getTime()}`;
const el = (sel) => panel.querySelector(sel);

// Sans date choisie : maintenant s'il reste assez de jour pour finir, sinon demain 8 h.
function defaultStart() {
  const now = new Date();
  const { marginMin } = lightInfo(trail, now);
  const tooLate = marginMin != null ? marginMin < 0 && now.getHours() >= 9 : now.getHours() >= 15;
  if (!tooLate) return now;
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(8, 0, 0, 0);
  return next;
}

// Retour proposé : arrivée estimée + 1 h, arrondie aux 5 minutes. Vide si la durée est inconnue.
function suggestRetour() {
  const { arrival } = lightInfo(trail, depart);
  return arrival ? new Date(Math.ceil((arrival.getTime() + 3600000) / 300000) * 300000) : null;
}

export function departState() {
  if (!isDepartOpen()) return null;
  return { depart: depart.getTime(), retour: retour?.getTime() ?? null, retourEdited, prepared, outingId };
}

// La sortie à venir la plus proche sur ce tracé (ou celle en cours), sinon rien.
function nextOuting(id) {
  const today = localDay();
  return outingsFor(id)
    .filter((o) => stateOf(o) === "en-cours" || (stateOf(o) === "prete" && (!o.date || o.date >= today)))
    .sort((a, b) => (a.date || "9").localeCompare(b.date || "9"))[0] || null;
}

export function openDepart(id, restore = null) {
  trail = getTrail(id);
  if (!trail) return;
  const outing = (restore?.outingId && getOuting(restore.outingId)) || nextOuting(id);
  outingId = outing?.id || null;
  // La date de la sortie enregistrée, sinon le départ choisi sur la fiche, sinon maintenant.
  const planned = outing?.date && outing.date >= localDay() ? new Date(`${outing.date}T${outing.time || "08:00"}`) : null;
  const chosen = getDepartChosen();
  depart = planned || (chosen && new Date(chosen) > new Date() ? new Date(chosen) : defaultStart());
  retourEdited = false;
  retour = suggestRetour();
  prepared = null;
  if (restore) {
    // Un départ « maintenant » est déjà passé de quelques instants : on le garde un demi-jour.
    if (restore.depart > Date.now() - 12 * 3600000) {
      depart = new Date(restore.depart);
      retour = restore.retourEdited ? (restore.retour ? new Date(restore.retour) : null) : suggestRetour();
      retourEdited = restore.retourEdited;
    }
    prepared = restore.prepared;
  }
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "depart-panel";
    panel.className = "detail-panel";
    document.body.appendChild(panel);
  }
  const hours = lightInfo(trail, depart).hours;
  const facts = [
    trail.distance ? `${trail.distance.toLocaleString("fr-FR")} km` : "",
    gainOf(trail) != null ? `${Math.round(gainOf(trail)).toLocaleString("fr-FR")} m D+` : "",
    hours != null ? fmtDuration(hours) : "",
  ].filter(Boolean).join(" · ");
  const card = (title, body) => `<h2 class="so-h">${title}</h2><section class="so-card">${body}</section>`;
  panel.innerHTML = `
    <div class="detail-page">
      <div class="detail-topbar">
        <button type="button" class="icon-btn" id="dp-back" aria-label="Retour">${icon("back")}</button>
      </div>
      <h1 class="dp-title">${esc(trail.name)}</h1>
      <p class="so-facts">${facts}</p>
      <section class="so-card so-when">
        <label class="st-depart">Départ<input type="datetime-local" id="dp-depart" value="${localInput(depart)}" /></label>
        <label class="st-depart">Retour prévu<input type="datetime-local" id="dp-retour" value="${localInput(retour)}" /></label>
      </section>
      <div class="so-ready">
        <p class="so-count" id="dp-summary" aria-live="polite">Vérification…</p>
        ${card("La journée", `
          <div id="dp-weather">${statusLine({ ic: "cloud", level: "unknown", title: "Météo", sub: "Chargement…" })}</div>
          <ol class="so-day" id="dp-day"></ol>`)}
        ${card("Sur place", `<div id="dp-water"></div><div class="em-list">${emergencyHtml(trackOf(trail))}</div>`)}
        ${card("Sécurité", `<div id="dp-contact"></div><div id="dp-watch"></div>`)}
        ${card("À emporter", `<div id="dp-pack"></div><div id="dp-battery"></div>`)}
      </div>
      <section class="so-card so-keep" id="dp-outing"></section>
      <div class="fiche-cta">
        <button type="button" class="btn btn-primary" id="dp-start">Démarrer</button>
      </div>
    </div>`;
  panel.classList.remove("hidden");
  panel.scrollTop = 0;
  openOverlay("depart", closeDepart); // le retour referme cet écran, pas la fiche
  el("#dp-back").addEventListener("click", closeDepart);
  el("#dp-depart").addEventListener("change", (e) => {
    const d = new Date(e.target.value);
    if (isNaN(d)) return;
    depart = d;
    setDepartShared(e.target.value);
    if (!retourEdited) retour = suggestRetour();
    el("#dp-retour").value = localInput(retour);
    // La sortie enregistrée suit la date affichée ; une sortie en cours garde la sienne.
    const o = outingId && getOuting(outingId);
    if (o && stateOf(o) === "prete") saveOuting({ id: o.id, date: localDay(d.getTime()), time: localTime(d.getTime()) });
    paint();
  });
  el("#dp-retour").addEventListener("change", (e) => {
    const d = new Date(e.target.value);
    retour = isNaN(d) ? null : d;
    retourEdited = true;
    paintContact(); paintWatch(); summarize();
  });
  el("#dp-start").addEventListener("click", () => {
    const tid = trail.id;
    // Démarrer avant l'heure prévue : un retour proposé se recale sur maintenant.
    if (!retourEdited && depart - Date.now() > 3600000) { depart = new Date(); retour = suggestRetour(); }
    const back = retour?.getTime() ?? null;
    closeDetail();
    initNav();
    startNavigation(tid, { retour: back, outingId });
  });
  paint();
}

export const isDepartOpen = () => !!panel && !panel.classList.contains("hidden");

export function closeDepart() {
  if (!isDepartOpen()) return;
  panel.classList.add("hidden");
  seq++;
  closeOverlay("depart");
}

// Résumé recompté à partir des lignes affichées : jamais de « tout est prêt » sur une inconnue.
function summarize() {
  const n = (c) => panel.querySelectorAll(`.so-ready .st-${c}`).length;
  const ok = n("ok"), todo = n("todo"), unknown = n("unknown");
  el("#dp-summary").textContent = [
    `${ok} point${ok > 1 ? "s" : ""} prêt${ok > 1 ? "s" : ""}`,
    todo ? `${todo} à régler` : "",
    unknown ? `${unknown} inconnu${unknown > 1 ? "s" : ""}` : "",
  ].filter(Boolean).join(" · ");
}

// La journée dans l'ordre des heures : départ, étapes, arrivée, et la nuit à sa place.
function paintDay() {
  const { hours, sunset, arrival, night, marginMin } = lightInfo(trail, depart);
  const start = depart.getTime();
  const steps = outingsFor(trail.id).find((o) => o.id === outingId)?.steps || null;
  const km = (v) => `km ${v.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}`;
  const long = trail.bivouac || hours > 14;
  const rows = [{ t: start, label: "Départ" }];
  for (const m of timeline({ departMs: start, totalKm: trail.distance, hours, profile: profileOf(trail), steps })) {
    const last = m.label === "Arrivée";
    const late = last && !long && (night || marginMin < 60);
    const margin = last && !long && !night && marginMin != null
      ? `${marginMin < 0 ? "dépassement" : "marge"} ${fmtDuration(Math.abs(marginMin) / 60)}` : "";
    rows.push({ t: m.t, label: m.label, sub: margin ? `${margin} hors pauses` : km(m.km), late });
  }
  if (!arrival) rows.push({ t: null, label: "Arrivée inconnue", sub: "Dénivelé manquant" });
  if (night) rows.push({ t: night.getTime(), label: "Lever du soleil" });
  else if (sunset) rows.push({ t: sunset.getTime(), label: "Coucher du soleil", night: true });
  rows.sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity));
  const day = depart.toDateString();
  el("#dp-day").innerHTML = rows.map((r) => {
    const other = r.t && new Date(r.t).toDateString() !== day
      ? new Date(r.t).toLocaleDateString("fr-FR", { weekday: "short" }) : "";
    return `<li class="${r.night ? "so-night" : ""}${r.late ? " so-late" : ""}">
      <time>${r.t ? hm(r.t) : "—"}${other ? `<small>${other}</small>` : ""}</time>
      <span><b>${esc(r.label)}</b>${r.sub ? `<small>${esc(r.sub)}</small>` : ""}</span>
    </li>`;
  }).join("");
}

// Eau : ce qu'on sait, sinon « inconnue » — jamais un silence qui rassure.
function paintWater(run) {
  waterLine(trail).then((html) => {
    if (run !== seq) return;
    el("#dp-water").innerHTML = html || statusLine({ ic: "drop", level: "unknown", title: "Eau inconnue",
      sub: hasPack(trail.id) ? "Aucun point connu sur le tracé" : "Avec la carte hors ligne" });
    summarize();
  });
}

// Garder la sortie dans « Mes randos », avec ses étapes et sa note.
function paintOuting() {
  const o = outingId && getOuting(outingId);
  const date = o?.date
    ? new Date(`${o.date}T00:00`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }) : "";
  const button = (id, label) => `<button type="button" class="btn st-btn" id="${id}">${label}</button>`;
  el("#dp-outing").innerHTML = o
    ? statusLine({ ic: "calendar", title: "Dans mes sorties", sub: [date, o.note].filter(Boolean).join(" · "),
        action: button("dp-edit", "Note, étapes") })
    : statusLine({ ic: "calendar", title: "Pas encore enregistrée", action: button("dp-keep", "Enregistrer") });
  el("#dp-keep")?.addEventListener("click", () => {
    ensureSavedCopy(trail).catch(() => {}); // la sortie garde son tracé, même catalogue vidé
    outingId = saveOuting({ trailId: trail.id, date: localDay(depart.getTime()), time: localTime(depart.getTime()) }).id;
    paintOuting();
  });
  el("#dp-edit")?.addEventListener("click", () => {
    const tid = trail.id;
    openOutingForm(trail, { existing: getOuting(outingId) }).then((rec) => {
      if (!isDepartOpen() || trail.id !== tid) return;
      // Date changée ou sortie supprimée dans le formulaire : l'écran se relit.
      openDepart(tid, rec ? null : { depart: depart.getTime(), retour: retour?.getTime() ?? null, retourEdited, prepared });
    });
  });
}

function paint() {
  const run = ++seq;
  paintPack();
  paintDay();
  paintWater(run);
  paintOuting();
  paintContact();
  paintWatch();
  summarize();
  weatherLine(trail, depart).then((html) => {
    if (run !== seq) return;
    el("#dp-weather").innerHTML = html;
    summarize();
  });
  paintBattery(run);
}

function paintPack() {
  el("#dp-pack").innerHTML = offlineLine(trail, "dp-offline");
  el("#dp-offline")?.addEventListener("click", () =>
    downloadPack(trail, trail.id, {
      buttonId: "dp-offline",
      onDone: () => { if (!panel.classList.contains("hidden")) { paintPack(); paintWater(seq); summarize(); } },
    }));
}

// Contact. L'appli ne sait pas si le message est parti : elle dit « préparé », jamais « prévenu ».
function paintContact() {
  const done = prepared?.key === planKey();
  const links = state.contacts.map((c) =>
    `<a class="btn st-btn" data-contact="${esc(c.id)}" target="_blank" rel="noopener" href="#">${esc(c.name)}</a>`).join("");
  const actions = !retour ? ""
    : (links || `<button type="button" class="btn st-btn" id="dp-add-contact">Ajouter un contact</button>`)
      + (navigator.share ? `<button type="button" class="btn st-btn" id="dp-share">${state.contacts.length ? "Autre…" : "Partager…"}</button>` : "");
  el("#dp-contact").innerHTML = statusLine(done
      ? { ic: "check", title: "Plan de marche préparé", sub: `${prepared.name ? `${prepared.name} · ` : ""}envoi non vérifié` }
      : { ic: "share", level: retour ? "todo" : "unknown", title: retour ? "Plan de marche à envoyer" : "Heure de retour inconnue",
          sub: retour && !state.contacts.length ? "Aucun contact" : "" })
    + `<div class="st-actions">${actions}</div>`;

  // Le message est bâti tout de suite : les liens sont prêts avant le clic, et le
  // partage système part dans le geste, sans attente.
  const msg = retour ? preparePlan(trail.id, retour, depart) : "";
  const mark = (name) => {
    prepared = { key: planKey(), name };
    setTimeout(() => { paintContact(); summarize(); }, 0);
  };
  panel.querySelectorAll("[data-contact]").forEach((a) => {
    const c = state.contacts.find((x) => x.id === a.dataset.contact);
    a.href = contactHref(c, msg);
    a.addEventListener("click", () => mark(c.name));
  });
  el("#dp-share")?.addEventListener("click", () => {
    navigator.share({ title: "Plan de marche", text: msg }).then(() => mark("")).catch(() => {});
  });
  el("#dp-add-contact")?.addEventListener("click", () => {
    closeDetail();
    switchTab("securite");
    document.getElementById("contact-name")?.focus();
  });
}

function paintWatch() {
  const w = getWatch();
  const on = !!w?.armed;
  const here = on && (w.trailId ? w.trailId === trail.id : w.trailName === trail.name);
  const current = here && (!retour || w.retour === retour.getTime());
  const limits = "Active seulement appli ouverte et réseau";
  const button = (label) => `<button type="button" class="btn st-btn" id="dp-arm">${label}</button>`;
  el("#dp-watch").innerHTML = statusLine(current
    ? { ic: "lifebuoy", title: `Veille armée pour ${hourLabel(w.retour)}`,
        sub: `Alerte ${hourLabel(w.retour + ALERT_DELAY_H * 3600000)} · ${limits}` }
    : here
      ? { ic: "lifebuoy", level: "todo", title: `Veille armée pour ${hourLabel(w.retour)}`,
          sub: `Retour modifié · ${limits}`, action: button("Mettre à jour") }
      : on
        ? { ic: "lifebuoy", level: "todo", title: "Veille armée pour une autre randonnée",
            sub: `« ${w.trailName} », retour ${hourLabel(w.retour)}.`, action: retour ? button("Remplacer") : "" }
        : { ic: "lifebuoy", level: retour ? "todo" : "unknown", title: "Veille non armée",
            sub: limits, action: retour ? button("Armer") : "" });
  el("#dp-arm")?.addEventListener("click", () => {
    if (on && !here && !confirm(`Une veille est armée pour « ${w.trailName} » (retour ${hourLabel(w.retour)}). La remplacer par celle-ci ?`)) return;
    preparePlan(trail.id, retour, depart);
    armWatch();
    paintWatch(); summarize();
  });
}

// « 18 h », « 18 h 30 » ; avec le jour si ce n'est pas aujourd'hui.
function hourLabel(ms) {
  const d = new Date(ms);
  const day = d.toDateString() === new Date().toDateString() ? "" : `${d.toLocaleDateString("fr-FR", { weekday: "short" })} `;
  return `${day}${d.getHours()} h${d.getMinutes() ? ` ${String(d.getMinutes()).padStart(2, "0")}` : ""}`;
}

// Batterie : ligne présente seulement là où le navigateur la donne.
function paintBattery(run) {
  navigator.getBattery?.().then((b) => {
    if (run !== seq) return;
    const pct = Math.round(b.level * 100);
    const low = pct < 50 && !b.charging;
    el("#dp-battery").innerHTML = statusLine({ ic: "battery", level: low ? "todo" : "ok", title: `Batterie ${pct} %`,
      sub: b.charging ? "En charge" : "" });
    summarize();
  }).catch(() => {});
}
