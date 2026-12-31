// Sancho Rossi — jauge à deux bornes, partagée par les itinéraires connus et les filtres de la carte.
const BINS = 36;
export const num = (v) => v.toLocaleString("fr-FR");

// Jauge double : une borne posée au bout de sa course ne filtre plus. Au-dessus, la
// répartition des randos ; les barres retenues sont claires. Renvoie le test, avec ses bornes `from` et `to`.
export function range2(root, unit, values) {
  const [low, high] = root.querySelectorAll("input");
  const min = Number(low.min), max = Number(low.max);
  const [a, b] = [Number(low.value), Number(high.value)].sort((x, y) => x - y);
  const from = a === min ? -Infinity : a;
  const to = b === max ? Infinity : b;
  root.querySelector("b").textContent =
    from === -Infinity && to === Infinity ? "Toutes"
      : from === -Infinity ? `≤ ${num(to)} ${unit}`
        : to === Infinity ? `≥ ${num(from)} ${unit}` : `${num(from)} – ${num(to)} ${unit}`;
  const at = (v) => String((v - min) / (max - min));
  root.style.setProperty("--fa", at(a));
  root.style.setProperty("--fb", at(b));
  // Les deux poignées au bout droit : celle du bas doit rester saisissable.
  low.style.zIndex = Number(low.value) > (min + max) / 2 ? 2 : 1;
  high.style.zIndex = 1;

  const bins = new Array(BINS).fill(0);
  for (const v of values) bins[Math.max(0, Math.min(BINS - 1, Math.floor(((v - min) / (max - min)) * BINS)))] += 1;
  const top = Math.max(1, ...bins);
  root.querySelector(".range2-bars").innerHTML = bins.map((n, i) => {
    const mid = min + ((i + 0.5) / BINS) * (max - min);
    const on = mid >= from && mid <= to ? ' class="on"' : "";
    return `<i${on} style="height:${n ? Math.max(8, (n / top) * 100) : 0}%"></i>`;
  }).join("");
  return Object.assign((v) => v >= from && v <= to, { from, to });
}

/** Pose les bornes ; `null` ou une valeur vide : au bout de la course, donc sans limite. */
export function setRange2(root, from, to) {
  const [low, high] = root.querySelectorAll("input");
  low.value = from || low.min;
  high.value = to || high.max;
}
