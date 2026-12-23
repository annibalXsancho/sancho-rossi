// Sancho Rossi — « Avant de partir » : chaque point est prêt, à régler ou inconnu.
// Le bouton « Démarrer » reste toujours actif : l'écran informe, il ne retient personne.
import { icon } from "./icons.js";
import { esc } from "./escape.js";
import { state, getTrail } from "./state.js";
import { statusLine, lightLine, lightInfo, weatherLine, offlineLine } from "./ready.js";
import { getDepartChosen, setDepartShared } from "./hikeweather.js";
import { preparePlan, contactHref, armWatch, getWatch, ALERT_DELAY_H } from "./security.js";
import { downloadPack, closeDetail, selfBack } from "./detail.js";
import { initNav, startNavigation } from "./nav.js";
import { switchTab } from "./ui.js";

let panel = null;
let trail = null;
let depart = null;      // Date
let retour = null;      // Date | null
let retourEdited = false;
let prepared = null;    // à qui le plan a été préparé : { key, name }
let seq = 0;

const localInput = (d) => {
  if (!d) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const planKey = () => `${trail.id}|${retour?.getTime()}`;
const el = (sel) => panel.querySelector(sel);

// Retour proposé : arrivée estimée + 1 h, arrondie aux 5 minutes. Vide si la durée est inconnue.
function suggestRetour() {
  const { arrival } = lightInfo(trail, depart);
  return arrival ? new Date(Math.ceil((arrival.getTime() + 3600000) / 300000) * 300000) : null;
}

export function departState() {
  if (!isDepartOpen()) return null;
  return { depart: depart.getTime(), retour: retour?.getTime() ?? null, retourEdited, prepared };
}

export function openDepart(id, restore = null) {
  trail = getTrail(id);
  if (!trail) return;
  // Départ choisi sur la fiche s'il est à venir, sinon maintenant.
  const chosen = getDepartChosen();
  depart = chosen && new Date(chosen) > new Date() ? new Date(chosen) : new Date();
  retourEdited = false;
  retour = suggestRetour();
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
  panel.innerHTML = `
    <div class="detail-page">
      <div class="detail-topbar">
        <button type="button" class="icon-btn" id="dp-back" aria-label="Retour">${icon("back")}</button>
        <span class="dp-name">${esc(trail.name)}</span>
      </div>
      <h1 class="dp-title">Avant de partir</h1>
      <p class="fiche-sub" id="dp-summary" aria-live="polite">Vérification…</p>
      <label class="st-depart">Départ
        <input type="datetime-local" id="dp-depart" value="${localInput(depart)}" />
      </label>
      <div class="st-list">
        <div id="dp-pack"></div>
        <div id="dp-weather">${statusLine({ ic: "cloud", level: "unknown", title: "Météo", sub: "Chargement…" })}</div>
        <div id="dp-light"></div>
        <div id="dp-contact"></div>
        <div id="dp-watch"></div>
        <div id="dp-battery"></div>
      </div>
      <div class="fiche-cta">
        <button type="button" class="btn btn-primary" id="dp-start">Démarrer</button>
        <p class="dp-note">Vous pouvez démarrer même avec un point à régler.</p>
      </div>
    </div>`;
  panel.classList.remove("hidden");
  panel.scrollTop = 0;
  // Entrée d'historique propre : le retour matériel referme cet écran, pas la fiche.
  if (!(restore && history.state?.srDepart)) history.pushState({ srDetail: true, srDepart: true }, "");
  el("#dp-back").addEventListener("click", () => closeDepart());
  el("#dp-depart").addEventListener("change", (e) => {
    const d = new Date(e.target.value);
    if (isNaN(d)) return;
    depart = d;
    setDepartShared(e.target.value);
    if (!retourEdited) retour = suggestRetour();
    paint();
  });
  el("#dp-start").addEventListener("click", () => {
    const tid = trail.id;
    const back = retour?.getTime() ?? null;
    closeDetail();
    initNav();
    startNavigation(tid, { retour: back });
  });
  paint();
}

export const isDepartOpen = () => !!panel && !panel.classList.contains("hidden");

export function closeDepart(fromPopstate = false) {
  if (!isDepartOpen()) return;
  panel.classList.add("hidden");
  seq++;
  if (!fromPopstate && history.state?.srDepart) selfBack();
}

// Résumé recompté à partir des lignes affichées : jamais de « tout est prêt » sur une inconnue.
function summarize() {
  const n = (c) => panel.querySelectorAll(`.st-list .st-${c}`).length;
  const ok = n("ok"), todo = n("todo"), unknown = n("unknown");
  el("#dp-summary").textContent = [
    `${ok} point${ok > 1 ? "s" : ""} prêt${ok > 1 ? "s" : ""}`,
    todo ? `${todo} à régler` : "",
    unknown ? `${unknown} inconnu${unknown > 1 ? "s" : ""}` : "",
  ].filter(Boolean).join(", ");
}

function paint() {
  const run = ++seq;
  paintPack();
  el("#dp-light").innerHTML = lightLine(trail, depart);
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
      onDone: () => { if (!panel.classList.contains("hidden")) { paintPack(); summarize(); } },
    }));
}

// Contact et heure de retour. L'appli ne sait pas si le message est parti : elle dit
// « préparé », jamais « prévenu ».
function paintContact() {
  const done = prepared?.key === planKey();
  const links = state.contacts.map((c) =>
    `<a class="btn st-btn" data-contact="${esc(c.id)}" target="_blank" rel="noopener" href="#">${esc(c.name)}</a>`).join("");
  const actions = !retour ? ""
    : (links || `<button type="button" class="btn st-btn" id="dp-add-contact">Ajouter un contact</button>`)
      + (navigator.share ? `<button type="button" class="btn st-btn" id="dp-share">${state.contacts.length ? "Autre…" : "Partager…"}</button>` : "");
  el("#dp-contact").innerHTML = `<div class="st-card ${done ? "" : "st-card-todo"}">
    ${statusLine(done
      ? { ic: "check", title: "Plan de marche préparé", sub: `${prepared.name ? `Pour ${prepared.name}. ` : ""}Vérifiez qu'il est bien parti.` }
      : { ic: "share", level: retour ? "todo" : "unknown", title: retour ? "Plan de marche à envoyer" : "Heure de retour inconnue",
          sub: retour ? (state.contacts.length ? "Envoyez l'heure de retour à un proche." : "Aucun contact enregistré.") : "Indiquez-la pour préparer le message." })}
    <label class="st-depart">Retour prévu
      <input type="datetime-local" id="dp-retour" value="${localInput(retour)}" />
    </label>
    <div class="st-actions">${actions}</div>
  </div>`;

  el("#dp-retour").addEventListener("change", (e) => {
    const d = new Date(e.target.value);
    retour = isNaN(d) ? null : d;
    retourEdited = true;
    paintContact(); paintWatch(); summarize();
  });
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
  const limits = "Seulement si le téléphone reste allumé, connecté et l'appli ouverte.";
  const button = (label) => `<button type="button" class="btn st-btn" id="dp-arm">${label}</button>`;
  el("#dp-watch").innerHTML = statusLine(current
    ? { ic: "lifebuoy", title: `Veille armée pour ${hourLabel(w.retour)}`,
        sub: `Alerte ${ALERT_DELAY_H} h après le retour prévu, aux abonnés du canal ntfy. ${limits}` }
    : here
      ? { ic: "lifebuoy", level: "todo", title: `Veille armée pour ${hourLabel(w.retour)}`,
          sub: `L'heure de retour a changé. ${limits}`, action: button("Mettre à jour") }
      : on
        ? { ic: "lifebuoy", level: "todo", title: "Veille armée pour une autre randonnée",
            sub: `« ${w.trailName} », retour ${hourLabel(w.retour)}.`, action: retour ? button("Remplacer") : "" }
        : { ic: "lifebuoy", level: retour ? "todo" : "unknown", title: "Veille non armée",
            sub: `${limits} Elle ne remplace pas un proche qui appelle le 112.`, action: retour ? button("Armer") : "" });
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
      sub: low ? "Rechargez ou emportez une batterie externe." : b.charging ? "En charge" : "" });
    summarize();
  }).catch(() => {});
}
