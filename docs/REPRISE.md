# Reprise — état au 23/12/2026

À lire en début de session, avec `CLAUDE.md` et `docs/CDC.md`.

## En ligne
https://annibalxsancho.github.io/sancho-rossi/ (GitHub Pages depuis `main`).
Branche de travail : `claude/refonte-pro`, alignée sur `main` à la rédaction.
Version précédente de l'appli (avant refonte) : commit `7d97fc2`.

## Attentes du propriétaire (ses mots comptent)
- « Simple, intuitif et fonctionnel », « le fonctionnel prime », niveau pro.
- « Je veux pas de conseils, je veux un outil » : données et actions, aucun texte d'explication.
- Cartes **en couleur**. Interface noir/blanc/gris ; rouge réservé au secours et au danger.
- Rester au même endroit après un rafraîchissement.
- Travail en orchestrateur avec des sous-agents experts ; ne le solliciter que si nécessaire.
- Mise en ligne seulement avec son accord.

## Fait (vérifié dans Chromium, GPS simulé — jamais sur un vrai téléphone)
Faille des liens de partage, veille et pack hors-ligne fiabilisés, écart au tracé, SOS à un geste,
distances/durées (DIN 33466)/cotation, synchro par fusion, démarrage hors-ligne, tests automatiques,
onglets Carte / Mes randos / Sécurité, fiche, « Avant de partir », navigation, sortie + trace
enregistrée + bilan avec photos, boussole plein écran, numéros d'urgence, gares/arrêts/panoramas/
sommets, import de photos et de plans, textes épurés.

## À faire, dans l'ordre
1. **Retours du propriétaire après essai iPhone** : SMS, partage, boussole, wake-lock, mode avion.
2. **Harmonisation de la mise en page** : première étape faite (23/12/2026, `css/ui.css`) — échelle,
   composants, fonds de menus, un volet à la fois. Écran carte épuré à sa demande (« saturé ») : feuille
   réduite à une rangée, liste en lignes, filtres à quatre critères + « Plus de critères », idées du
   week-end retirées. Reste : vider `css/style.css` (couche `legacy`)
   écran par écran, en commençant par ce que `ui.css` remplace déjà.
3. Parcours « sortie » : onglet Sorties, un seul écran de préparation, doublons Sécurité retirés.
4. Heure limite de demi-tour, retour sur ses pas, refuges/échappatoires hors-ligne,
   durées calibrées sur l'allure réelle.

## Défauts connus
- Heure d'arrivée calculée de deux façons (fiche / météo à l'heure de passage) : unifier.
- Urgence non rouverte après rafraîchissement ; boussole masquée quand la feuille de navigation est dépliée.
- Filtres : « Excellent » (bilan) seul sur sa ligne .
- « Sancho Rossinante v2.0.0 » dans les réglages.
- Photos, plans et traces : ni synchronisés ni dans l'export — risque de perte si le téléphone est perdu.

## Impossible sans changer d'architecture (décision du propriétaire)
Suivi écran éteint (appli native) ; alerte si le téléphone est éteint (serveur, ou envoi différé ntfy
à étudier) ; agent IA de recherche (serveur + clé) ; données AllTrails/Komoot (pas d'accès public,
passer par leurs exports GPX).

## Pratique
- Tests : `node --test "tests/*.test.js"` (ou `tests/index.html` dans un navigateur).
- Toute modification d'un fichier de la coquille : incrémenter `SHELL_CACHE` (sw.js) et les `?v=`.
- Après mise en ligne, mettre à jour **tous** les appareils avant de synchroniser.
- Vraies cartes dans une session cloud : environnement « sancho-rossi » ; Chromium avec
  `proxy: {server: process.env.HTTPS_PROXY, bypass: '127.0.0.1'}`.
