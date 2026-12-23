// Tout texte venu d'ailleurs (OpenStreetMap, lien de partage, GPX, synchro, saisie)
// passe par esc() avant d'entrer dans du HTML.
export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
