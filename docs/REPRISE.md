# Reprise — état au 31/12/2026

À lire en début de session, avec `CLAUDE.md` et `docs/CDC.md`.

## En ligne
https://annibalxsancho.github.io/sancho-rossi/ (GitHub Pages depuis `main`).
Mise en page harmonisée et écran carte épuré : PR 2, fusionnée le 24/12/2026.
Corrections de défauts par-dessus : PR 3, fusionnée le 24/12/2026.
Sauvegarde des photos, plans et traces : fusionnée le 31/12/2026 (coquille v149).
Douze défauts graves corrigés : PR 4, fusionnée le 31/12/2026 (coquille v150).
`claude/refonte-pro` est abandonnée : ne pas la fusionner.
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

**Corrections du 24/12/2026** (essayées au doigt dans Chromium, téléphone debout et couché) :
- « Créer » ne dépend plus du serveur : tracé en moins d'une seconde, hors réseau dans une zone déjà vue ;
  chiffres, annuler et enregistrer toujours visibles ; double toucher = zoom ; « Boucle », recalage GPX
  et liens de partage utilisent le même calcul.
- Recherche de lieu : lisible clavier ouvert, lieux proches d'abord, commune affichée sous le nom, touche
  Entrée du clavier prise en compte (gares comprises).
- Le retour du téléphone ferme l'écran ouvert, il ne quitte plus l'appli ; rafraîchir ramène au même
  endroit, volet et brouillon compris (Créer, Boucle, Trains, aperçu, lieu, Calques, Filtres, Urgence).
- Rien ne se couvre : aperçu, liste des gares, « Urgence · 112 », point touché en bas de carte.
- Téléphone couché : volets à gauche, carte libre à droite (Créer, navigation, plein écran).
- Punaises et position au bon endroit, relief 3D cadré, tracé effacé après « Terminer ».

**Sauvegarde du 30/12/2026** (essayée entre plusieurs téléphones simulés et un faux GitHub, jamais avec
le vrai coffre) :
- Photos, plans et traces partent dans le coffre, un fichier chacun, l'un après l'autre : reprise là où ça
  s'est arrêté, rien pendant une navigation, rien vers un dépôt public. Un téléphone neuf récupère tout.
  L'état est dans Paramètres, sous la connexion au coffre.
- « Mes données » : un seul ZIP avec tout, lisible sans l'appli ; l'import complète sans rien écraser et
  accepte les anciennes sauvegardes `.json`.
- Les itinéraires antérieurs à la synchro, et ceux déjà envoyés à un autre coffre, n'étaient jamais
  envoyés : corrigé.

**Évaluation et douze défauts graves, 31/12/2026** (coquille v150,
essayé dans Chromium, réseau coupé ou muet et GPS simulés, jamais sur un vrai téléphone) :
- Heure d'arrivée avec la descente restante ; marche de nuit reconnue ; montée, descente et sens de
  marche des 1 177 randos remesurés ; altitudes lues dans le téléphone (100 points d'API avant).
- Sorties et navigation gardent leur tracé ; GPX abîmé ou à plusieurs tracés ; préférence illisible ;
  chercher un lieu ne vide plus la liste.
- Réseau muet : la carte s'affiche depuis la copie locale au bout de 2,5 s ; police livrée avec l'appli ;
  packs indépendants de la version hebdomadaire des tuiles (les anciens sont convertis au démarrage).
- Météo : une seule règle pour la fiche et « Sortie » (orage, pluie, rafales, neige au sol).
- Urgence : GPS écouté tant que le panneau est ouvert, meilleur relevé gardé, un bouton par contact,
  message avec nom, rando et kilomètre ; veille levée renvoyée tant que le canal n'a pas répondu.

**Sortie de deux jours, 31/12/2026** (coquille v151, en pull request, essayé dans Chromium, GPS et météo
simulés, jamais sur un vrai téléphone) :
- « Sortie » : « Nuit en bivouac » place la nuit sur le tracé (moitié de l'effort, ou un repère « Nuit »
  déjà posé), avec altitude, heure d'arrivée, eau connue la plus proche et heure de reprise. Une carte par
  jour et une pour la nuit, chacune avec sa météo ; retour, veille et message aux proches suivent.
- Navigation : le premier jour, distance et arrivée visent le bivouac, tente sur la carte.
- Filtres de la carte : distance et dénivelé à deux bornes.
- Randos de 20 à 40 km : 670 dans 18 pays, contre 54 (`build_randos.py --longues`, serveur Overpass
  souvent saturé : relancer, ce qui est reçu reste en cache). Le menu range les massifs par pays.

**Deux vues en navigation, 31/12/2026** (coquille v152, en pull request, essayé dans Chromium, GPS et
capteur simulés, jamais sur un vrai téléphone) :
- Au départ, tout le tracé ; la boussole passe à la vue rapprochée, tournée comme le téléphone, et revient.
- Carte déplacée à la main : « Recentrer » reprend la vue en cours, la boussole ramène sur soi.

## À faire, dans l'ordre
0. **Format visé : 20 à 40 km, une nuit de bivouac possible.** Deux jours dans « Sortie » (où dormir,
   reprise au matin, météo et lumière par jour) ; filtre de distance à deux bornes sur la carte ;
   catalogue : 54 randos sur 1 177 font entre 20 et 40 km.
1. **Retours du propriétaire après essai sur son téléphone** : « Créer », SMS, partage, boussole,
   wake-lock, mode avion.
2. **Harmonisation de la mise en page** : première étape faite (23/12/2026, `css/ui.css`) — échelle,
   composants, fonds de menus, un volet à la fois. Écran carte épuré à sa demande (« saturé ») : feuille
   réduite à une rangée, liste en lignes, filtres à quatre critères + « Plus de critères », idées du
   week-end retirées. Reste : vider `css/style.css` (couche `legacy`)
   écran par écran, en commençant par ce que `ui.css` remplace déjà.
3. Parcours « sortie » : onglet Sorties, un seul écran de préparation, doublons Sécurité retirés.
4. Heure limite de demi-tour, retour sur ses pas, refuges/échappatoires hors-ligne,
   durées calibrées sur l'allure réelle.

## Défauts connus
- Navigation, téléphone debout : boutons ronds (calques, repère, boussole) sous la feuille quand elle est dépliée.
- Téléphone couché, clavier ouvert : un ou deux résultats de recherche visibles, la liste défile.
- Bilan : « Excellent » seul sur sa ligne.
- Un itinéraire calculé dans le téléphone peut différer de celui de l'ancien serveur (15 identiques sur 25
  comparés ; les autres suivent aussi de vrais sentiers). La difficulté est estimée d'après la pente
  tant que le serveur n'a pas répondu.
- « Sancho Rossinante v2.0.0 » dans les réglages.
- iPhone : l'enregistrement du ZIP depuis l'appli installée n'a pas pu être essayé.

## Impossible sans changer d'architecture (décision du propriétaire)
Suivi écran éteint (appli native) ; alerte si le téléphone est éteint (serveur, ou envoi différé ntfy
à étudier) ; agent IA de recherche (serveur + clé) ; données AllTrails/Komoot (pas d'accès public,
passer par leurs exports GPX).

## Pratique
- Tests : `node --test "tests/*.test.js"` (ou `tests/index.html` dans un navigateur).
- Toute modification d'un fichier de la coquille : incrémenter `SHELL_CACHE` (sw.js) et les `?v=`.
- Après mise en ligne, mettre à jour **tous** les appareils avant de synchroniser.
- Coffre : `photos/<id>.jpg`, `plans/<itinéraire>/<id>.jpg`, `outings/<sortie>/<id>.jpg` et `track.gpx`,
  suppressions dans `media.json`. Une image supprimée quitte le coffre mais reste dans l'historique du
  dépôt GitHub.
- Essais de la synchro : toujours simuler `api.github.com`, ne jamais toucher au vrai coffre ni au jeton.
- Vraies cartes dans une session cloud : environnement « sancho-rossi » ; Chromium avec
  `proxy: {server: process.env.HTTPS_PROXY, bypass: '127.0.0.1'}`.
