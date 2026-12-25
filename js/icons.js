// Sancho Rossi — pictogrammes au trait (S-UI-V3).
//
// Pourquoi un module : l'interface mélangeait des emojis (🧭, 🥾, 🎲, 🛟, 📍, 🆘) et des
// SVG écrits à la main. Un emoji est dessiné par le système d'exploitation — couleur,
// graisse et style échappent à la charte, et sur fond noir il se lit comme une vignette
// collée sur l'écran. Tous les pictogrammes VISIBLES passent donc par ici : même grille
// 24, même graisse de trait, `currentColor` pour suivre la couleur du texte.
//
// Les emojis des messages SORTANTS (SMS, WhatsApp, notification ntfy de security.js) ne
// sont pas concernés : là, ils sont lus par un autre appareil et servent de repère
// visuel dans un fil de discussion.

const STROKE =
  'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';

const PATHS = {
  // Feuillets superposés — choix du fond de carte
  layers: '<path d="m12 4 8.5 4.4L12 12.8 3.5 8.4z"/><path d="m3.5 12.6 8.5 4.4 8.5-4.4"/><path d="m3.5 16.6 8.5 4.4 8.5-4.4"/>',
  // Boussole — écrans vides de découverte
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.2 8.8-1.9 4.5-4.5 1.9 1.9-4.5z"/>',
  // Poteau de balisage — écrans vides de liste d'itinéraires
  signpost: '<path d="M12 3v18"/><path d="M12 5.6h6.4l1.8 2.4-1.8 2.4H12z"/><path d="M12 13H5.6l-1.8 2.4L5.6 17.8H12z"/>',
  // Reprise — « autre sélection »
  refresh: '<path d="M19.6 11.2A7.8 7.8 0 1 0 18.9 15"/><path d="M19.9 4.8v6.4h-6.4"/>',
  // Bouée — section Sécurité
  lifebuoy: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.6"/><path d="m5.6 5.6 3.9 3.9M14.5 14.5l3.9 3.9M18.4 5.6l-3.9 3.9M9.5 14.5l-3.9 3.9"/>',
  // Punaise — position, lieu
  pin: '<path d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11z"/><circle cx="12" cy="10" r="2.6"/>',
  // Émission — partage de position en urgence
  broadcast: '<circle cx="12" cy="12" r="2.4"/><path d="M8.1 8.1a5.5 5.5 0 0 0 0 7.8M15.9 15.9a5.5 5.5 0 0 0 0-7.8"/><path d="M5.3 5.3a9.5 9.5 0 0 0 0 13.4M18.7 18.7a9.5 9.5 0 0 0 0-13.4"/>',
  // Import de fichier
  upload: '<path d="M12 16V4"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M4.5 15v3.5A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5V15"/>',
  // Cœur — itinéraires enregistrés
  heart: '<path d="M12 20s-7.2-4.4-7.2-9.3A4.1 4.1 0 0 1 12 8a4.1 4.1 0 0 1 7.2 2.7C19.2 15.6 12 20 12 20z"/>',
  // Carte dépliée — « voir sur la carte »
  map: '<path d="m9 5-5 2v12l5-2 6 2 5-2V5l-5 2z"/><path d="M9 5v12M15 7v12"/>',
  // Presse-papier avec trace — plan de marche
  route: '<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8.2 17.2c3.4-.6 3.6-3 1.6-4.2s-1.6-3.6 1.8-4.3l4.2-1"/>',
  play: '<path d="M8 5.5v13l10-6.5z" fill="currentColor"/>',
  pause: '<path d="M9 5.5v13M15 5.5v13"/>',
  heartFull: '<path d="M12 20s-7.2-4.4-7.2-9.3A4.1 4.1 0 0 1 12 8a4.1 4.1 0 0 1 7.2 2.7C19.2 15.6 12 20 12 20z" fill="currentColor"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.500M2.500 12H5M19 12h2.500M5.300 5.300l1.800 1.800M16.900 16.900l1.800 1.800M5.300 18.700l1.800-1.800M16.900 7.100l1.800-1.800"/>',
  cloudSun: '<circle cx="8" cy="8" r="3"/><path d="M8 2.500v1M2.500 8h1M4.200 4.200l.7.7M11.800 4.200l-.7.7"/><path d="M8.500 19h8.500a3.500 3.500 0 0 0 .3-7 5 5 0 0 0-9.500 1.200A3 3 0 0 0 8.500 19z"/>',
  cloud: '<path d="M7 18.500h10a4 4 0 0 0 .4-8 6 6 0 0 0-11.500 1.500A3.300 3.300 0 0 0 7 18.500z"/>',
  fog: '<path d="M4 8.500h16M4 12.500h13M7 16.500h13"/>',
  rain: '<path d="M7 14.500h10a3.700 3.700 0 0 0 .4-7.400 5.600 5.600 0 0 0-10.800 1.400A3 3 0 0 0 7 14.500z"/><path d="m8.500 17.500-1 3M13 17.500l-1 3M17.500 17.500l-1 3"/>',
  snow: '<path d="M12 3v18M4.200 7.500l15.600 9M19.800 7.500l-15.600 9"/>',
  storm: '<path d="M7 14h10a3.700 3.700 0 0 0 .4-7.400 5.600 5.600 0 0 0-10.800 1.400A3 3 0 0 0 7 14z"/><path d="m13 14-3 4.500h3L11 22"/>',
  unknown: '<circle cx="12" cy="12" r="9"/><path d="M9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.7.3-1 .9-1 1.700M12 17h.01"/>',
  drop: '<path d="M12 3.200c3.600 4 5.600 6.800 5.600 9.400a5.600 5.600 0 0 1-11.200 0C6.400 10 8.400 7.200 12 3.200z"/>',
  wind: '<path d="M3 9h11a2.500 2.500 0 1 0-2.500-2.500M3 13h15a2.500 2.500 0 1 1-2.500 2.500M3 17h7"/>',
  tent: '<path d="M3 20h18"/><path d="M13.400 4 4.800 20M10.600 4l8.6 16"/><path d="m9.500 20 2.500-5 2.500 5"/>',
  moon: '<path d="M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10z"/>',
  alert: '<path d="M12 4 2.500 20h19z"/><path d="M12 10v4M12 17h.01"/>',
  cart: '<path d="M3 4h2.500l2 11h10l2-8H6.200"/><circle cx="9" cy="19" r="1.3"/><circle cx="17" cy="19" r="1.3"/>',
  camera: '<path d="M4 8h3l1.500-2.500h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.300"/>',
  note: '<path d="M6 3.500h9l3 3v14H6z"/><path d="M9 10h6M9 13.500h6M9 17h3.500"/>',
  home: '<path d="m3.200 11.200 8.8-7 8.8 7"/><path d="M6 10v9.500h12V10"/><path d="M10.200 19.500V14h3.600v5.500"/>',
  rescue: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.500v7M8.500 12h7"/>',
  calendar: '<rect x="4" y="5.500" width="16" height="15" rx="2.500"/><path d="M4 10h16M8.500 3.500v4M15.500 3.500v4"/>',
  trash: '<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13h10l1-13M10 11v5.500M14 11v5.500"/>',
  pencil: '<path d="M4 20h4L19.500 8.500a2.100 2.100 0 0 0-3-3L5 17z"/><path d="m14.500 6.500 3 3"/>',
  expand: '<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>',
  download: '<path d="M12 4v11"/><path d="m7.500 11 4.500 4.500L16.500 11"/><path d="M4.500 20h15"/>',
  share: '<path d="M7 17 17 7M9 7h8v8"/>',
  check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>',
  sync: '<path d="M19.600 11.200A7.800 7.800 0 0 0 5.800 7.500M4.400 12.800a7.800 7.800 0 0 0 13.800 3.7"/><path d="M5.400 3.500v4.300h4.3M18.600 20.500v-4.300h-4.300"/>',
  road: '<path d="M7 4 4 20M17 4l3 16M12 5v2.500M12 11v2.500M12 17v2.500"/>',
  thermometer: '<path d="M10 14V5a2 2 0 1 1 4 0v9a4 4 0 1 1-4 0z"/><path d="M12 9v8"/>',
  mud: '<path d="M7 4h6v9l5 2a3 3 0 0 1 2 3v2H7z"/><path d="M7 16h13"/>',
  leaf: '<path d="M5 19c0-9 6-14 14-14 0 9-5 14-12 14z"/><path d="M5 19l7-7"/>',
  gear: '<line x1="4" y1="8" x2="20" y2="8"/><line x1="4" y1="16" x2="20" y2="16"/><circle cx="9" cy="8" r="2.400"/><circle cx="15" cy="16" r="2.400"/>',
  more: '<circle cx="5" cy="12" r="1.500" fill="currentColor"/><circle cx="12" cy="12" r="1.500" fill="currentColor"/><circle cx="19" cy="12" r="1.500" fill="currentColor"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  battery: '<rect x="3" y="8" width="16" height="9" rx="2"/><path d="M21.500 11v3M6 11v3M9 11v3"/>',
  phone: '<path d="M6 4h3l1.500 4-2 1.500a10 10 0 0 0 6 6l1.500-2 4 1.500v3a2 2 0 0 1-2 2A15 15 0 0 1 4 6a2 2 0 0 1 2-2z"/>',
  bus: '<rect x="5" y="3.500" width="14" height="14" rx="3"/><path d="M5 11h14M8 17.500V20M16 17.500V20M8.500 14.200h.01M15.500 14.200h.01"/>',
  train: '<rect x="6" y="3" width="12" height="13" rx="3.500"/><path d="M6 10h12M9 13h.01M15 13h.01M8.500 16 6 21M15.500 16l2.500 5M8 19h8"/>',
  view: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="3"/>',
  peak: '<path d="M3 19.500 10 6l4 7.500 2.200-3.500L21 19.500z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.500h.01"/>',
};

/** Tracés bruts, pour les dessins SVG composés (profil altimétrique). */
export const iconPaths = (name) => PATHS[name] || "";

/** Renvoie le balisage SVG d'un pictogramme. `cls` sert à le dimensionner en CSS. */
export function icon(name, cls = "ic") {
  const d = PATHS[name];
  if (!d) return "";
  return `<svg class="${cls}" viewBox="0 0 24 24" ${STROKE} aria-hidden="true">${d}</svg>`;
}

/** Écran vide : un pictogramme dans son disque tonal + une phrase. */
export function emptyState(name, text) {
  return `<div class="empty-state"><div class="empty-icon">${icon(name)}</div><p>${text}</p></div>`;
}
