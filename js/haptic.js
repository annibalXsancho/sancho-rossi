// Sancho Rossi — le petit « tic » au doigt. Android seulement : Safari n'a pas d'API de
// vibration, l'appel est alors sans effet. Les vibrations d'alerte (navigation, veille) ont
// leur propre rythme et ne passent pas par ici.
export const tick = () => navigator.vibrate?.(8);
