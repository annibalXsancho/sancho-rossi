// Sancho Rossi — sécurité : veille automatique ntfy, contacts, position, plan de marche
// Indissociables : planMessage/showPrealert lisent watchTopic + state.contacts.
import { esc } from "./escape.js";
import { state, storedJSON, BASE_TRAILS as TRAILS, catalogTrails, getTrail, trackOf, gainOf, estDurationH, outingsFor } from "./state.js";
import { timeline, planText, splitNight } from "./planmarch.js";
import { cumulative, pointAt } from "./navgeo.js";
import { localDay } from "./sortie.js";
import { cumulativeKm } from "./metrics.js";
import { fetchRetry } from "./net.js";
import { toast } from "./toast.js";
import { touchPrefs } from "./sync.js";
import { emergencyHtml } from "./emergency.js";
import { openOverlay, closeOverlay } from "./overlay.js";
import { betterFix, sosText, smsLink } from "./sos.js";

// ---------- Veille : alerte si le retour n'est pas confirmé ----------
// Elle ne se lève QUE sur un geste explicite (« Je suis rentré » / « Je vais bien ») :
// être actif après l'heure de retour ne prouve pas qu'on est rentré. Elle ne tourne que
// tant que l'appli est ouverte sur un téléphone allumé (aucun serveur).
let watchTopic = localStorage.getItem("sr-topic");
if (!watchTopic) {
  watchTopic = "sancho-" + Math.random().toString(36).slice(2, 10);
  localStorage.setItem("sr-topic", watchTopic);
}
let watch = storedJSON("sr-watch");

const ALERT_DELAY_H = 5;    // alerte 5 h après l'heure de retour prévue
const PREWARN_MIN = 30;     // pré-alerte adressée à l'utilisateur 30 min avant

// Renvoie la Response, ou null si le réseau n'a pas répondu — l'appelant vérifie `ok`.
function ntfyPush(title, body, priority = "default") {
  // Alerte sécurité : un 5xx/timeout transitoire ne doit pas perdre un SOS → retries généreux.
  // Title percent-encodé : les en-têtes HTTP n'acceptent que ISO-8859-1, `fetch()` lève sinon
  // une TypeError sur nos titres à emoji (🛡/🚨/⚠/🆘) — ntfy décode le pourcentage côté serveur.
  return fetchRetry(`https://ntfy.sh/${watchTopic}`, {
    method: "POST",
    body,
    headers: { Title: encodeURIComponent(title), Priority: priority, Tags: "sos,mountain" },
    timeout: 12000,
    retries: 4,
  }).catch(() => null);
}

function saveWatch() {
  localStorage.setItem("sr-watch", JSON.stringify(watch));
  renderWatchStatus();
}

export function armWatch() {
  const t = getTrail(document.getElementById("plan-trail").value);
  const date = document.getElementById("plan-date").value;
  const retour = document.getElementById("plan-retour").value;
  if (!t || !date || !retour) { toast("Itinéraire, date et retour requis.", { type: "error" }); return; }
  const retourMs = new Date(`${date}T${retour}`).getTime();
  if (!(retourMs > Date.now())) { toast("Retour déjà passé.", { type: "error" }); return; }
  watch = {
    armed: true,
    trailId: t.id,
    trailName: t.name,
    retour: retourMs,
    deadline: retourMs + ALERT_DELAY_H * 3600000,
    prewarned: false,
    alertSent: false,
  };
  saveWatch();
  ntfyPush("🛡 Veille armée — Sancho Rossi",
    `${t.name} — retour prévu ${new Date(retourMs).toLocaleString("fr-FR")}. ` +
    `Sans confirmation de retour, alerte le ${new Date(watch.deadline).toLocaleString("fr-FR")} ` +
    `(seulement si l'appli reste ouverte, téléphone allumé).`)
    .then((res) => {
      if (!res?.ok) toast("Canal d'alerte injoignable : proches non prévenus.", { type: "error" });
    });
}

function disarmWatch(reason) {
  if (!watch) return;
  watch.armed = false;
  watch.clearing = reason; // gardé jusqu'à ce que le canal l'ait reçu
  saveWatch();
  document.getElementById("prealert").classList.add("hidden");
  sendClearance().then((sent) => {
    if (!sent) toast("Veille levée ici, proches non prévenus : nouvel essai, appli ouverte.", { type: "error" });
  });
}

// « Tout va bien » non parti (pas de réseau au parking) : redemandé chaque minute, sinon les
// proches resteraient sur une alerte.
let clearing = false;
async function sendClearance() {
  const w = watch;
  if (!w?.clearing || clearing) return true;
  clearing = true;
  const res = await ntfyPush("✓ Veille levée — Sancho Rossi", w.clearing);
  clearing = false;
  if (!res?.ok) return false;
  if (watch === w) { delete w.clearing; saveWatch(); }
  return true;
}

// Envois en vol (évite les doublons entre le tick, le retour au premier plan et `online`).
const sending = new Set();

// Le drapeau `flag` n'est posé qu'APRÈS un envoi accepté : un échec se retente au tick
// suivant (60 s) et au retour du réseau.
async function sendOnce(w, flag, title, body, priority) {
  if (w[flag] || sending.has(flag)) return;
  sending.add(flag);
  const res = await ntfyPush(title, body, priority);
  sending.delete(flag);
  if (watch !== w) return; // veille réarmée entre-temps
  if (res?.ok) {
    w[flag] = true;
    saveWatch();
    // Levée pendant l'envoi : l'alerte est partie après le « tout va bien », on le redit.
    if (!w.armed) ntfyPush("✓ Veille levée — Sancho Rossi", "Retour confirmé : ignorez le message précédent.");
    // Après « Plus tard », l'écran ne revient pas : l'envoi se signale une fois, sans rien couvrir.
    else if (flag === "alertSent" && w.snoozed) toast("Alerte envoyée à vos proches.", { type: "info" });
  } else {
    renderWatchStatus();
  }
  if (w.armed) showPrealert(!res?.ok);
}

export function checkWatch() {
  if (watch?.clearing) sendClearance();
  if (!watch?.armed) return;
  const w = watch;
  const now = Date.now();
  if (now >= w.deadline) {
    showPrealert();
    const pos = state.lastPos
      ? `Dernière position connue : https://maps.google.com/?q=${state.lastPos.lat.toFixed(5)},${state.lastPos.lon.toFixed(5)} (${new Date(state.lastPos.ts).toLocaleString("fr-FR")})`
      : "Dernière position inconnue.";
    sendOnce(w, "alertSent", "🚨 ALERTE — Sancho Rossi",
      `Retour non confirmé ${ALERT_DELAY_H} h après l'heure prévue.\n` +
      `Itinéraire : ${w.trailName}\nRetour prévu : ${new Date(w.retour).toLocaleString("fr-FR")}\n${pos}\n` +
      `Secours : 112.`, "urgent");
  } else if (now >= w.deadline - PREWARN_MIN * 60000) {
    if (!w.prewarned && !sending.has("prewarned")) navigator.vibrate?.([300, 100, 300, 100, 300]);
    showPrealert();
    sendOnce(w, "prewarned", "⚠ Pré-alerte — Sancho Rossi",
      `Retour non confirmé. Sans réponse dans les ${PREWARN_MIN} min, l'alerte sera envoyée.`, "high");
  }
}

// « Plus tard » (mémorisé avec la veille) ferme l'écran sans rien désarmer. Jamais par-dessus
// le panneau d'urgence.
function showPrealert(failed = false) {
  if (watch.snoozed || !document.getElementById("sos-panel").classList.contains("hidden")) return;
  const hm = (ms) => new Date(ms).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const due = Date.now() >= watch.deadline;
  document.getElementById("prealert-text").textContent = watch.alertSent
    ? `Alerte envoyée sur ntfy.sh/${watchTopic}.`
    : due
      ? (failed
        ? "Alerte NON envoyée : réseau. Nouvel essai chaque minute, appli ouverte."
        : "Envoi de l'alerte…")
      : `Retour ${hm(watch.retour)} non confirmé · alerte à ${hm(watch.deadline)}.`;
  document.getElementById("prealert-links").innerHTML = due
    ? state.contacts.map((c) => {
        const head = watch.alertSent ? "FAUSSE ALERTE ou besoin d'aide" : "Retour non confirmé";
        const href = contactHref(c, `${head} — ${watch.trailName}. ${planMessage()}`, head);
        return `<a class="btn" href="${esc(href)}" target="_blank" rel="noopener">${esc(c.name)}</a>`;
      }).join("")
    : "";
  document.getElementById("prealert").classList.remove("hidden");
}

function renderWatchStatus() {
  const statusEl = document.getElementById("watch-status");
  const btn = document.getElementById("btn-arm-watch");
  const link = document.getElementById("watch-topic-link");
  link.textContent = `ntfy.sh/${watchTopic}`;
  link.href = `https://ntfy.sh/${watchTopic}`;
  if (watch?.armed) {
    const when = new Date(watch.deadline).toLocaleString("fr-FR", { weekday: "short", hour: "2-digit", minute: "2-digit" });
    statusEl.innerHTML = watch.alertSent
      ? `<strong>Alerte envoyée</strong> — ${esc(watch.trailName)}`
      : Date.now() >= watch.deadline
        ? `<strong>Alerte non envoyée</strong> — nouvel essai, appli ouverte`
        : `<strong>Veille armée</strong> — ${esc(watch.trailName)}, alerte ${when}`;
    btn.textContent = "Je suis rentré";
  } else {
    statusEl.textContent = watch?.alertSent ? "Alerte envoyée, veille levée." : "Veille désarmée.";
    btn.textContent = "Armer la veille";
  }
}

// ---------- Sécurité : contacts, position, plan de marche ----------
export function saveContacts() {
  localStorage.setItem("sr-contacts", JSON.stringify(state.contacts));
  touchPrefs();
}

function renderContacts() {
  const el = document.getElementById("contacts-list");
  el.innerHTML = state.contacts.length
    ? state.contacts
        .map(
          (c) => `
      <div class="contact-row">
        <span><strong>${esc(c.name)}</strong> · ${c.channel === "whatsapp" ? "WhatsApp" : c.channel === "sms" ? "SMS" : "E-mail"} · ${esc(c.addr)}</span>
        <button class="btn btn-danger" data-del-contact="${c.id}">✕</button>
      </div>`
        )
        .join("")
    : `<p class="muted">Aucun contact.</p>`;
  el.querySelectorAll("[data-del-contact]").forEach((b) =>
    b.addEventListener("click", () => {
      state.contacts = state.contacts.filter((c) => c.id !== b.dataset.delContact);
      saveContacts();
      renderSafety();
    })
  );
}

// Position
let watchId = null;
let watchSuspended = false; // suivi coupé le temps du primal mode, à rétablir en sortant

function startPosWatch() {
  if (watchId !== null || !navigator.geolocation) return false;
  watchId = navigator.geolocation.watchPosition(savePos, (err) => {
    const s = document.getElementById("pos-status");
    if (s) s.textContent = `Erreur GPS : ${err.message}`;
  }, { enableHighAccuracy: true, maximumAge: 30000 });
  return true;
}

function stopPosWatch() {
  if (watchId === null) return false;
  navigator.geolocation.clearWatch(watchId);
  watchId = null;
  return true;
}

function renderPosWatch() {
  const btn = document.getElementById("btn-track-pos");
  const status = document.getElementById("pos-status");
  if (btn) btn.textContent = watchId !== null ? "Désactiver le suivi" : "Activer le suivi";
  if (status) {
    status.textContent = watchId !== null
      ? "Suivi GPS actif."
      : watchSuspended
        ? "Suivi GPS en pause (primal mode)."
        : "Suivi GPS désactivé.";
  }
}

// Le primal mode relève la position à cadence espacée (S-V2-CAVEMAN). Un watchPosition
// continu resté ouvert depuis Réglages garderait la puce GPS allumée en permanence et
// annulerait TOUTE l'économie du duty-cycle : on le met en pause, on le rétablit en
// sortant. L'utilisateur n'a rien à faire, et son réglage n'est pas perdu.
export function suspendPosWatch() {
  watchSuspended = stopPosWatch();
  if (watchSuspended) renderPosWatch();
  return watchSuspended;
}

export function resumePosWatch() {
  if (!watchSuspended) return;
  watchSuspended = false;
  startPosWatch();
  renderPosWatch();
}

export function savePos(pos) {
  const now = Date.now(), ts = pos.timestamp;
  state.lastPos = betterFix(state.lastPos, {
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    acc: Math.round(pos.coords.accuracy),
    alt: pos.coords.altitude != null ? Math.round(pos.coords.altitude) : null,
    ts: ts > now - 86400000 && ts <= now ? ts : now, // heure du relevé, pas celle de sa lecture
  });
  try { localStorage.setItem("sr-lastpos", JSON.stringify(state.lastPos)); } catch { /* stockage plein */ }
  renderPos();
  renderPlanPreview();
}

function renderPos() {
  const el = document.getElementById("last-pos");
  if (!state.lastPos) { el.textContent = "Aucune position enregistrée."; return; }
  const d = new Date(state.lastPos.ts);
  el.innerHTML = `Dernière position : <strong>${state.lastPos.lat.toFixed(5)}, ${state.lastPos.lon.toFixed(5)}</strong>
    (±${state.lastPos.acc} m) à ${d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
}

// ---------- SOS : partager ma position sans data (S-V2-SOS) ----------
// Le SMS passe en GSM là où la data est morte — c'est le canal principal, il doit
// toujours être tenté. ntfy (data/wifi) est un complément : direct si le réseau
// répond, mis en file sinon (pas de Background Sync API dans cette PWA — un
// listener `online` + le tick de la veille suffisent, l'app doit rester ouverte).
let sosQueue = storedJSON("sr-sos-queue", []);

function saveSosQueue() {
  localStorage.setItem("sr-sos-queue", JSON.stringify(sosQueue));
  renderSosStatus();
}

function renderSosStatus() {
  const el = document.getElementById("sos-queue-status");
  if (!el) return;
  el.classList.toggle("hidden", sosQueue.length === 0);
  if (sosQueue.length) {
    el.textContent = `${sosQueue.length} position${sosQueue.length > 1 ? "s" : ""} en attente d'envoi (réseau)`;
  }
}

// Écoute le GPS jusqu'à un bon point (±30 m) ou `maxMs`, puis rend le meilleur connu : le
// premier relevé d'un téléphone sorti du sac est souvent à plusieurs centaines de mètres.
const GOOD_M = 30;
function freshPosition(maxMs = 45000) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) { resolve(state.lastPos); return; }
    const finish = () => { clearTimeout(timer); navigator.geolocation.clearWatch(id); resolve(state.lastPos); };
    const timer = setTimeout(finish, maxMs);
    const id = navigator.geolocation.watchPosition(
      (pos) => { savePos(pos); if (pos.coords.accuracy <= GOOD_M) finish(); },
      (err) => { if (err.code === 1) finish(); },
      { enableHighAccuracy: true, maximumAge: 0 }
    );
  });
}

const ownerName = () => localStorage.getItem("sr-my-name") || "";

// La rando en cours et le kilomètre atteint : de quoi lancer des recherches sans coordonnées.
function currentRoute() {
  const nav = storedJSON("sr-nav"), t = nav && getTrail(nav.id);
  return t ? { name: t.name, km: nav.match?.along ?? null, total: t.distance } : null;
}
const sosMessage = (p, urgent = true) => sosText(p, { name: ownerName(), route: currentRoute(), urgent });
const smsHref = (addr, msg) => smsLink(addr, msg, navigator.userAgent, navigator.maxTouchPoints);

export async function drainSosQueue() {
  if (!sosQueue.length || !navigator.onLine) return;
  const remaining = [];
  let sent = 0;
  for (const item of sosQueue) {
    const res = await fetchRetry(`https://ntfy.sh/${watchTopic}`, {
      method: "POST",
      body: sosMessage(item, item.urgent !== false),
      headers: { Title: encodeURIComponent("🆘 Position partagée — Sancho Rossi"), Priority: "high", Tags: "sos,mountain" },
      timeout: 12000,
      retries: 2,
    }).catch(() => null);
    if (res?.ok) sent++; else remaining.push(item);
  }
  sosQueue = remaining;
  saveSosQueue();
  if (sent) toast(`Position${sent > 1 ? "s" : ""} envoyée${sent > 1 ? "s" : ""} (réseau rétabli).`, { type: "success" });
}

// Le composeur SMS s'ouvre DANS le geste, avec la position déjà connue (son heure est
// écrite dans le message) : attendre le GPS, parfois des dizaines de secondes en fond de
// vallée, c'est laisser croire que le bouton ne marche pas. Le relevé neuf part ensuite
// sur ntfy.
export async function shareSosPosition({ urgent = true } = {}) {
  const msg = sosMessage(state.lastPos, urgent);
  location.href = smsHref("", msg);
  navigator.clipboard?.writeText(msg).catch(() => {});
  return sendPosition(urgent);
}

async function sendPosition(urgent) {
  const p = await freshPosition();
  if (!p) return;
  const queue = () => {
    sosQueue.push({ lat: p.lat, lon: p.lon, acc: p.acc, alt: p.alt, ts: p.ts, urgent });
    saveSosQueue();
  };
  if (!navigator.onLine) {
    queue();
    toast("Position copiée. ntfy en attente de réseau, appli ouverte.", { type: "info" });
    return;
  }
  const res = await ntfyPush(`${urgent ? "🆘 " : ""}Position partagée — Sancho Rossi`, sosMessage(p, urgent), "high");
  if (res?.ok) {
    toast("Position copiée et envoyée sur ntfy. SMS non vérifié.", { type: "success" });
  } else {
    queue();
    toast("Position copiée. ntfy en échec : nouvel essai, appli ouverte.", { type: "info" });
  }
}

// ---------- Panneau d'urgence ----------
let sosTimer = null;
let sosWatch = null;   // GPS écouté tant que le panneau est ouvert
let sosGpsError = "";

export function fmtAge(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
  return `${Math.floor(s / 86400)} j`;
}

// Position connue, sinon l'itinéraire en cours de navigation : de quoi choisir le pays.
function emergencyPoints() {
  if (state.lastPos) return [[state.lastPos.lat, state.lastPos.lon]];
  let t = null;
  try { t = getTrail(JSON.parse(localStorage.getItem("sr-nav"))?.id); } catch {}
  return t ? [trackOf(t)[0]] : [];
}

// Réécrit seulement si la liste change : le panneau se redessine chaque seconde, et un
// bouton d'appel ne doit pas disparaître sous le doigt.
function paintNumbers(id, html) {
  const el = document.getElementById(id);
  if (el && el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
}

function renderSosPanel() {
  const p = state.lastPos;
  paintNumbers("sos-numbers", emergencyHtml(emergencyPoints(), { without112: true }));
  // Contacts enregistrés, SMS d'abord (il passe sans données) ; seul le lien se met à jour,
  // jamais le bouton sous le doigt.
  const contacts = [...state.contacts].sort((a, b) => (b.channel === "sms") - (a.channel === "sms")).slice(0, 3);
  paintNumbers("sos-contacts", contacts.map((c) =>
    `<a class="sos-action" data-sos-contact="${esc(c.id)}" target="_blank" rel="noopener">Prévenir ${esc(c.name)}</a>`).join(""));
  const text = sosMessage(p);
  for (const a of document.querySelectorAll("[data-sos-contact]")) {
    const c = contacts.find((x) => x.id === a.dataset.sosContact);
    if (c) a.href = contactHref(c, text, "SOS");
  }
  const set = (id, v) => { document.getElementById(id).textContent = v; };
  const age = document.getElementById("sos-age");
  if (!p) {
    set("sos-coords", "inconnue");
    set("sos-alt", "Altitude inconnue");
    age.textContent = sosGpsError || "Recherche du signal GPS…";
    age.classList.remove("is-old");
    return;
  }
  set("sos-coords", `${p.lat.toFixed(5)}\n${p.lon.toFixed(5)}`);
  set("sos-alt", p.alt != null ? `Altitude ${p.alt.toLocaleString("fr-FR")} m` : "Altitude inconnue");
  const old = Date.now() - p.ts > 120000;
  age.textContent = `${old ? "Point ancien" : "Point relevé"} il y a ${fmtAge(Date.now() - p.ts)} · ±${p.acc} m`;
  age.classList.toggle("is-old", old);
}

export function openSosPanel() {
  document.getElementById("sos-panel").classList.remove("hidden");
  document.getElementById("prealert").classList.add("hidden");
  openOverlay("urgence", () => {
    clearInterval(sosTimer);
    if (sosWatch != null) navigator.geolocation.clearWatch(sosWatch);
    sosWatch = null;
    document.getElementById("sos-panel").classList.add("hidden");
  });
  renderSosPanel();
  clearInterval(sosTimer);
  sosTimer = setInterval(renderSosPanel, 1000);
  sosGpsError = navigator.geolocation ? "" : "GPS indisponible";
  if (sosWatch == null && navigator.geolocation) {
    sosWatch = navigator.geolocation.watchPosition(
      (pos) => { sosGpsError = ""; savePos(pos); renderSosPanel(); },
      (err) => { sosGpsError = err.code === 1 ? "Position refusée dans les réglages du téléphone" : "Signal GPS introuvable, recherche en cours…"; },
      { enableHighAccuracy: true, maximumAge: 0 });
  }
}

const closeSosPanel = () => closeOverlay("urgence");

// ---------- Fin de sortie ----------
let afterReturned = null;
let returnedKey = null; // sortie dont le bilan attend la réponse (gardée par session.js)
export const pendingReturned = () => returnedKey;
export function offerReturned(then, key = null) {
  if (!watch?.armed) { then?.(); return; }
  afterReturned = then || null;
  returnedKey = key;
  document.getElementById("returned-text").textContent =
    `Veille armée : « ${watch.trailName} »`;
  document.getElementById("returned-sheet").classList.remove("hidden");
  // Fermer sans répondre vaut « Plus tard » : la veille reste armée.
  openOverlay("retour", () => {
    document.getElementById("returned-sheet").classList.add("hidden");
    const next = afterReturned;
    afterReturned = null;
    returnedKey = null;
    next?.();
  });
}

// Plan de marche
export const getWatch = () => watch;
export { ALERT_DELAY_H };

export function contactHref(c, text, subject = "Plan de marche — Sancho Rossi") {
  const msg = encodeURIComponent(text);
  return c.channel === "whatsapp" ? `https://wa.me/${c.addr.replace(/[^\d]/g, "")}?text=${msg}`
    : c.channel === "sms" ? smsHref(c.addr, text)
    : `mailto:${c.addr}?subject=${encodeURIComponent(subject)}&body=${msg}`;
}

// Remplit le plan de marche (mêmes champs que l'onglet Sécurité) et renvoie le message.
let planDepart = null; // départ complet (jour et heure) venu d'« Avant de partir »

let planNight;         // nuit de l'écran « Sortie » (null = aucune) ; undefined : celle de la sortie enregistrée

export function preparePlan(trailId, retour, depart = null, night = undefined) {
  renderSafety(); // peuple la liste des itinéraires
  const sel = document.getElementById("plan-trail");
  if (![...sel.options].some((o) => o.value === trailId)) sel.add(new Option(getTrail(trailId)?.name, trailId));
  sel.value = trailId;
  const p = (n) => String(n).padStart(2, "0");
  document.getElementById("plan-date").value = `${retour.getFullYear()}-${p(retour.getMonth() + 1)}-${p(retour.getDate())}`;
  document.getElementById("plan-retour").value = `${p(retour.getHours())}:${p(retour.getMinutes())}`;
  planDepart = depart?.getTime() ?? null;
  planNight = night;
  if (depart) document.getElementById("plan-depart").value = `${p(depart.getHours())}:${p(depart.getMinutes())}`;
  renderPlanPreview();
  return document.getElementById("plan-preview").value;
}

// Altitudes placées en km : celles du tracé s'il les porte point par point, sinon le profil
// relevé (échantillons réguliers en distance).
export function profileOf(t) {
  const track = trackOf(t);
  if (t.eles?.length === track.length) return cumulativeKm(track).map((km, i) => ({ km, ele: t.eles[i] }));
  const eles = state.elev[t.id]?.eles;
  return eles?.length > 1 ? eles.map((ele, i) => ({ km: (t.distance * i) / (eles.length - 1), ele })) : null;
}

/** Position au kilomètre annoncé (la distance de la fiche, pas celle de la ligne dessinée). */
export function pointAtKm(t, km) {
  const line = t.mainline || trackOf(t), cum = cumulative(line);
  return pointAt(line, cum, (km / (t.distance || cum.at(-1))) * cum.at(-1));
}

function planMessage() {
  const t = getTrail(document.getElementById("plan-trail").value);
  if (!t) return "";
  const date = document.getElementById("plan-date").value;
  const at = (id) => {
    const v = document.getElementById(id).value;
    return date && v ? new Date(`${date}T${v}`).getTime() : null;
  };
  const retourMs = at("plan-retour");
  let departMs = planDepart ?? at("plan-depart");
  if (departMs && retourMs && departMs > retourMs) departMs -= 86400000; // parti la veille
  const gain = gainOf(t);
  const hours = t.distance > 0 ? estDurationH(t) : 0;
  const steps = outingsFor(t.id).find((o) => o.steps?.length)?.steps;
  const night = planNight !== undefined ? planNight : outingsFor(t.id)[0]?.night || null;
  if (night && planDepart == null && departMs && localDay(departMs) === localDay(retourMs)) departMs -= 86400000;
  const walk = { departMs, totalKm: t.distance, hours, profile: profileOf(t), night };
  return planText({
    trail: t, gain, hours, departMs, retourMs,
    steps: timeline({ ...walk, steps }),
    camp: splitNight(walk) && pointAtKm(t, night.km),
    start: trackOf(t)[0],
    lastPos: state.lastPos,
    topic: watchTopic,
    alertH: ALERT_DELAY_H,
  });
}

function renderPlanPreview() {
  const planned = getTrail(document.getElementById("plan-trail").value);
  paintNumbers("safety-numbers", emergencyHtml([
    ...(state.lastPos ? [[state.lastPos.lat, state.lastPos.lon]] : []),
    ...(planned ? trackOf(planned) : []),
  ]));
  const preview = document.getElementById("plan-preview");
  preview.value = planMessage();
  const btns = document.getElementById("plan-share-buttons");
  const canNative = !!navigator.share;
  btns.innerHTML =
    state.contacts
      .map((c) => {
        const href = contactHref(c, preview.value);
        return `<a class="btn btn-primary" href="${esc(href)}" target="_blank" rel="noopener">${esc(c.name)}</a>`;
      })
      .join("") +
    (canNative ? `<button class="btn" id="btn-native-share">Partager…</button>` : "") +
    `<button class="btn" id="btn-copy-plan">Copier</button>`;
  document.getElementById("btn-native-share")?.addEventListener("click", () =>
    navigator.share({ title: "Plan de marche", text: preview.value }).catch(() => {})
  );
  document.getElementById("btn-copy-plan").addEventListener("click", async () => {
    await navigator.clipboard.writeText(preview.value);
    document.getElementById("btn-copy-plan").textContent = "✓ Copié";
  });
}

export function renderSafety() {
  renderContacts();
  renderPos();
  renderSosStatus();
  renderWatchStatus();
  const sel = document.getElementById("plan-trail");
  const current = sel.value;
  const opts = [...state.imported, ...TRAILS, ...catalogTrails()];
  const favs = opts.filter((t) => state.favorites.has(t.id));
  const rest = opts.filter((t) => !state.favorites.has(t.id));
  sel.innerHTML =
    (favs.length ? `<optgroup label="♥ Enregistrés">${favs.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</optgroup>` : "") +
    `<optgroup label="Tous les itinéraires">${rest.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</optgroup>`;
  if (current && getTrail(current)) sel.value = current;
  if (!document.getElementById("plan-date").value) {
    document.getElementById("plan-date").value = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  }
  renderPlanPreview();
}

export function initSecurity() {
  document.getElementById("prealert-ok").addEventListener("click", () => {
    disarmWatch("Confirmation « je vais bien » reçue.");
  });

  document.getElementById("prealert-sos").addEventListener("click", openSosPanel);
  document.getElementById("prealert-later").addEventListener("click", () => {
    if (watch) { watch.snoozed = true; saveWatch(); }
    document.getElementById("prealert").classList.add("hidden");
  });

  document.getElementById("btn-arm-watch").addEventListener("click", () => {
    if (watch?.armed) disarmWatch("Retour confirmé : je suis rentré.");
    else armWatch();
  });

  document.getElementById("btn-copy-topic").addEventListener("click", async (e) => {
    await navigator.clipboard.writeText(`https://ntfy.sh/${watchTopic}`);
    e.target.textContent = "✓ Copié";
    setTimeout(() => (e.target.textContent = "Copier le lien"), 1600);
  });

  setInterval(() => { checkWatch(); drainSosQueue(); }, 60000);
  document.addEventListener("visibilitychange", checkWatch);
  window.addEventListener("online", () => { checkWatch(); drainSosQueue(); });

  document.getElementById("btn-sos-position").addEventListener("click", () => shareSosPosition({ urgent: false }));
  document.getElementById("nav-sos").addEventListener("click", openSosPanel);
  document.getElementById("primal-sos").addEventListener("click", openSosPanel);
  document.getElementById("sos-close").addEventListener("click", closeSosPanel);
  document.getElementById("sos-share").addEventListener("click", () => shareSosPosition());
  document.getElementById("sos-contacts").addEventListener("click", (e) => {
    if (e.target.closest("[data-sos-contact]")) sendPosition(true);
  });
  const nameEl = document.getElementById("my-name");
  nameEl.value = ownerName();
  nameEl.addEventListener("input", () => localStorage.setItem("sr-my-name", nameEl.value.trim()));

  document.getElementById("returned-later").addEventListener("click", () => closeOverlay("retour"));
  document.getElementById("returned-ok").addEventListener("click", () => {
    disarmWatch("Retour confirmé : je suis rentré.");
    closeOverlay("retour");
    toast("Veille levée.", { type: "success" });
  });

  document.getElementById("btn-add-contact").addEventListener("click", () => {
    const name = document.getElementById("contact-name").value.trim();
    const channel = document.getElementById("contact-channel").value;
    const addr = document.getElementById("contact-addr").value.trim();
    if (!name || !addr) { toast("Nom et numéro ou e-mail requis.", { type: "error" }); return; }
    state.contacts.push({ id: Math.random().toString(36).slice(2, 9), name, channel, addr });
    saveContacts();
    document.getElementById("contact-name").value = "";
    document.getElementById("contact-addr").value = "";
    renderSafety();
  });

  document.getElementById("btn-track-pos").addEventListener("click", () => {
    if (!navigator.geolocation) {
      document.getElementById("pos-status").textContent = "Géolocalisation non supportée.";
      return;
    }
    watchSuspended = false; // un geste explicite prime sur la mise en pause du primal mode
    if (watchId !== null) stopPosWatch(); else startPosWatch();
    renderPosWatch();
  });

  document.getElementById("btn-refresh-pos").addEventListener("click", () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(savePos, (err) =>
      (document.getElementById("pos-status").textContent = `Erreur GPS : ${err.message}`),
      { enableHighAccuracy: true });
  });

  ["plan-trail", "plan-date", "plan-depart", "plan-retour"].forEach((id) =>
    document.getElementById(id).addEventListener("change", () => {
      planNight = undefined;
      planDepart = null; // une saisie ici prime sur le départ préparé ailleurs
      renderPlanPreview();
    })
  );
}
