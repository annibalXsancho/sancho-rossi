# Sancho Rossi

Outil de randonnée personnel (mono-utilisateur, pas de social) : découvrir et préparer des itinéraires partout en Europe depuis le Mac, puis naviguer sur le terrain au téléphone — itinéraire téléchargé, carte hors-ligne, GPS, veille sécurité. Sans compte, sans abonnement, sans serveur applicatif. Le bivouac 2 jours est un filtre parmi d'autres ; la liberté de choix est le principe directeur.

**Périmètre étendu au voyage *(31/07/2026, section V3 du ROADMAP)*** : l'outil centralise aussi transport et planification de voyage — trains (horaires, correspondances, porte-à-porte via Transitous/MOTIS), comparaison train ↔ voiture, roadtrips multi-jours. **La rando reste le cœur ; le transport la sert** (rejoindre un départ de sentier, étaler un massif sur plusieurs jours). **Tranché, ne pas re-proposer** : navigation turn-by-turn véhicule (abandonnée — pas de trafic sans clé), trafic routier temps réel, heatmap Strava, SCAN 25 IGN et tarifs SNCF (tous sous clé).

## Contraintes machine (non négociables)
- **Pas de Node/npm/Homebrew.** App 100 % statique HTML/CSS/JS. Libs via CDN, modules ES natifs. Vérifier `which npm` avant de proposer un build — ne pas proposer de scaffold Node/React.
- Serveur dev : `python3 -m http.server` (config `.claude/launch.json`). Preview via **127.0.0.1**, pas localhost (échec IPv6).
- Python 3.14 dispo, sans Pillow ni certificats SSL (utiliser `curl` pour le HTTP dans les scripts).
- Déploiement : GitHub Pages via `git push` (HTTPS requis pour géoloc et wake-lock).

## Architecture
- `index.html` — structure, onglets Accueil / Carte / Itinéraires / Réglages + Sécurité.
- `css/ui.css` — **échelle et composants communs** (couche `ui`) : jetons, boutons, champs, lignes, matière des menus, place de chaque volet. L'emporte toujours sur `style.css`, quelle que soit la spécificité. Ne pas y poser `display` sur un composant : cela rouvrirait ce qu'un écran masque.
- `css/style.css` — habillage historique, écran par écran (couche `legacy`) ; MapLibre est en couche `vendor`. Une règle reprise dans `ui.css` se retire de `style.css`.
- `js/` — logique (découpage en modules ES prévu au sprint S1, voir ROADMAP.md).
- `js/map.js` — carte **MapLibre GL JS** (CDN, sans clé) : table de sources `TILE_TEMPLATES`, calques, tracés, POI. Leaflet a été retiré de la carte principale en juillet 2026 ; ne pas proposer d'API Leaflet ici.
- `js/places.js` — **lieux épinglés** : appui long / clic droit → punaise + feuille (nom par géocodage inverse, altitude, coordonnées) → store IndexedDB `places`. Distinct des repères de terrain (`fieldmarks.js`, indexés PAR TRACÉ) et des POI Overpass (donnée publique).
- `js/fiche3d.js` — vue 3D de fiche, **carte MapLibre inclinée** (DEM Terrarium, texture Esri). Remplace l'ancien `viewer3d.js` Three.js, supprimé.
- `js/routing.js` + `js/trailnet.js` — **itinéraires calculés dans le téléphone** (« Créer », recalage GPX, liens) : sentiers lus dans les tuiles vectorielles OpenFreeMap z14, plus court chemin pondéré par le relief (`dem.js`). Un tronçon déjà calculé se rejoue, même hors réseau. Une tuile manquante est une erreur, jamais « pas de sentier » : un tracé faux qui se croit vrai serait pire que rien. Hors sentier = trait droit pointillé, jamais coté.
- `js/files.js` — **photos, plans et traces vus comme des fichiers ordinaires** (JPEG daté et situé, GPX), sous le même chemin dans le coffre (`syncfiles.js`, un fichier après l'autre) et dans la sauvegarde ZIP (`archive.js`). Supprimer une image passe par `dropFile()` : une image absente n'est jamais prise pour une image supprimée. Rien vers un dépôt public.
- `js/overlay.js` — pile des écrans ouverts, reflétée dans l'historique : tout volet, feuille, bulle ou dialogue s'y déclare (`openOverlay` / `closeOverlay`), sinon le retour du téléphone quitte l'appli.
- `js/session.js` — au rafraîchissement on reste où l'on était : tout nouvel écran à restaurer s'y déclare (relevé + reprise), sans pousser une deuxième entrée d'historique.
- Stockage : localStorage clés `sr-*` pour les petites préférences ; **IndexedDB pour tout objet volumineux** (tracés sauvegardés, tuiles offline) — localStorage plafonne à ~5 Mo.
- Données tracés : **chargées toutes seules selon la zone affichée** (zoom ≥ 11), depuis OpenStreetMap (Overpass ; Camptocamp refuse les appels d'une autre origine, ne pas le reproposer), avec cache persistant par cellule. Aucun catalogue embarqué pour la zone affichée. **Exception (demande du propriétaire, 25/12/2026) : les itinéraires connus** (`data/itineraires/`, `js/known.js`) sont livrés avec l'appli, un fichier par itinéraire chargé à la demande. Ils se régénèrent par `python3 scripts/build_itineraires.py` à partir de `scripts/itineraires.json` (relations OSM) — ne pas les éditer à la main ; données OSM sous ODbL, crédit visible obligatoire. Au-delà de 80 km, pas de dénivelé (100 points sauteraient des cols) : les étapes OSM le donnent. Les **randos d'un à deux jours** (`data/randos/`, un fichier par massif, distance et D+ calculés à la fabrication) se régénèrent par `python3 scripts/build_randos.py` à partir de `scripts/massifs.json`. La liste et le compteur « N randos » suivent la carte ; le dénivelé manquant est calculé dans le téléphone (`dem.js`).
- **Filtres** : deux jauges « au plus » (distance, dénivelé), puis des puces (forme, tri), rien à saisir. N'ajouter un critère que si tous les tracés portent la donnée. Pas de vignettes d'aperçu dans les calques.
- **`TILE_TEMPLATES` porte TROIS natures de calque**, pas seulement des tuiles raster : `vector: true` (« noms », S-V3-NOMS) et `field: "<variable>"` (les quatre champs météo, S-V3-METEO — un `<canvas>` peint par `meteomap.js`, posé en source `canvas` et consommé par une couche `raster`). Le prédicat `isTiled(def)` répond à la question partout où elle se pose. Pièges : `paintLayer` doit utiliser `text-opacity` pour le vecteur ; `updateZoomCap` doit EXCLURE vecteur et champs (leur `maxZoom` de 22 ferait sauter le plafond de zoom de toute la carte) ; `buildStyle` doit déclarer `glyphs` au niveau du style dès qu'une couche symbole existe. `PACK_LAYERS` (offline.js) est une liste blanche : rien à y faire.
- **Un groupe de `LAYER_GROUPS` peut être `exclusive: true`** (« Météo ») : allumer un de ses calques éteint les autres. La règle vit dans `applyLayer`, pas dans les écouteurs.
- **Fond par défaut « Rando » (`js/basemap.js`)** : style vectoriel clair dessiné pour l'appli (OpenFreeMap + ombrage Terrarium), drapeau `style: true` dans `TILE_TEMPLATES`. Les fonds raster se posent au-dessus. Sur ce fond les noms passent en encre sombre (`toneNames`). Hors-ligne : entrées `vecteur` et `relief` de `PACK_LAYERS`. La couche « Sentiers balisés » (Waymarked) est retirée, ne pas la remettre. Crédit cartographique dans les Réglages (`.map-credits`, obligatoire : y ajouter tout nouveau fournisseur), aucun ⓘ ni bandeau sur les cartes. « Sombre » (`nuit`) est le même style en encres sombres. Au téléphone, « Créer » est un rond blanc à + noir, à droite. Un seul fond à la fois (rando, sombre, satellite, topo, plan), **sans curseur d'opacité** ; Sombre, Terrain HD et ombrage seul sont retirés. Au téléphone : dock d'onglets flottant, aucun bandeau sous la carte, et il s'efface dès qu'une feuille est ouverte.
- **`DEFAULT_ON` (map.js)** liste les calques allumés à la première ouverture. *(Piège : c'était `on: n === "plan"` en dur — un calque censé être actif d'office restait éteint sans que rien ne le signale.)*

## APIs (toutes gratuites, sans clé, couverture Europe)
- **Overpass** (tracés + POI) : `relation["route"="hiking"](bbox);out geom N;` — jamais `out tags geom` (syntaxe invalide). Miroir kumi.systems + `AbortSignal.timeout(25s)` ; 429 fréquents sur overpass-api.de.
- **Open-Meteo** : météo (daily+hourly), géocodage **de villes** (météo sur la route, `weather.js`), Elevation (**max 100 pts/req**).
- **OpenFreeMap** (tiles.openfreemap.org, sans clé, CORS `*`) : tuiles **vectorielles** du calque « Noms » (schéma OpenMapTiles, `name:fr` disponible). Glyphes : `Noto Sans` **Regular / Bold / Italic seulement** — « Medium » répond 404.
- **Open-Meteo en GRILLE** (`meteomap.js`) : l'API accepte des listes `latitude=`/`longitude=` séparées par des virgules → 108 points en un appel (0,35 s, ~300 Ko sur 72 h et 4 variables), avec l'**altitude réelle par point** (donc une température corrigée du relief). Toujours `timezone=GMT` : en `auto`, chaque point reçoit son fuseau et les tableaux horaires ne sont plus alignés.
- **Nominatim** (nominatim.openstreetmap.org, `format=jsonv2&addressdetails=1`) : géocodage **par lieu** de la recherche carte (`geosearch.js`, S7) et géocodage **inverse** du point épinglé (`places.js`, `zoom=14`). Piège français du reverse : `address.municipality` porte l'**arrondissement** (« Bonneville » pour Chamonix) → lire `city/town/village` d'abord, et `county` (département) avant `state` (région). Choisi contre Open-Meteo qui triait par population et égarait les massifs (« Mont Blanc » → Maurice, « Dolomites » → barrage du Montana). Couvre les reliefs européens + renvoie une `boundingbox` pour cadrer la vue. La recherche transmet la zone affichée (`viewbox`, sans `bounded`) : les lieux proches passent devant leurs homonymes, la commune les départage. Politique ≤ 1 req/s → débounce 500 ms + requête annulée à chaque frappe (mono-utilisateur = OK).
- **BRouter** (brouter.de, `profile=hiking-mountain`) : serveur partagé, 5 à 30 s, souvent en échec → **jamais attendu**. Il prend le relais si les tuiles de sentiers manquent, et complète en arrière-plan la difficulté et le revêtement.
- **OSRM** (router.project-osrm.org) : temps de route voiture.
- **Wikipédia geosearch** : photos de lieux — utiliser `thumbnail.source` tel quel, **jamais d'upscale 640px** (ERR_BLOCKED_BY_ORB). File d'attente 350 ms.
- **RainViewer** : radar pluie (URL horodatée via weather-maps.json).

## Identité graphique & UX — v3 (choix utilisateur, 23/12/2026, ne pas dévier)
Sobre et professionnel, inspiration OpenAI : **noir, blanc, nuances de gris, avec de la texture**. Le thème noir et rouge de la v2 est abandonné.
- **Fond noir travaillé** (#050505) : halos gris larges (`--page-halo`), grain (`assets/grain.svg`) et courbes de niveau (`assets/contours.svg`) sur les pages. Les cartes de contenu sont unies.
- **Menus en fondu noir translucide** *(demande du propriétaire, 23/12/2026)* : `--menu-fade` + `--menu-halo` + grain + flou, la carte se devine dessous. Une seule matière pour tout volet, feuille, bulle et message.
- **Un volet à la fois** : au téléphone, les calques sont une feuille du bas qui remplace l'exploration ; au bureau, le volet tient la gauche, recherche et météo partagent la colonne restante.
- **La carte d'abord** *(demande du propriétaire, 23/12/2026 : « l'écran est saturé »)* : feuille d'exploration réduite = une rangée (Créer, N randos) ; au bureau, un volet a la hauteur de son contenu ; un itinéraire, un critère = une ligne ; un bloc vide ne s'affiche pas ; l'échelle n'apparaît au téléphone que pendant un zoom. Ne rien rajouter à demeure sur la carte.
- **Un outil, pas un conseiller** : données et actions, aucun conseil ni texte d'explication *(demande du propriétaire, 23/12/2026)*.
- **Aucune couleur d'accent** : action primaire = aplat blanc en pilule, texte noir (`--accent` / `--on-accent`) ; alerte = inversion. Seule exception : le rouge `--danger`, réservé au secours et au danger. Pas de vert.
- **Cartes en couleur** *(choix du propriétaire, 23/12/2026)* : fonds d'origine partout (carte, fiche, plein écran, 3D, navigation), quel que soit le thème — ni désaturation, ni inversion, ni bouton gris. Tracé magenta liseré blanc (`TRACK_COLOR`, même teinte que `--trail` pour la position) : seule couleur propre à l'appli, réservée à la carte.
- **Profil d'altitude en couleur** *(demande du propriétaire, 25/12/2026)* : courbe rouge, revêtement coloré. **Fiche** (mini-carte et plein écran) en « Rando sombre » par défaut, fond changeable et retenu (`sr-fiche-base`).
- **Police Inter.** Hiérarchie par nuances et ombres, jamais d'encadré autour d'un contrôle.
- **Une action principale par écran**, recherche visible en haut de la carte, onglets nommés.
- Maquette de référence (4 écrans) : https://claude.ai/artifact/9z1B66stq6nnNB8QqrjLjA
- **Intuitif d'abord** : toute action courante en 1–2 gestes, sans mode d'emploi. Si une fonction a besoin d'être expliquée, c'est le design qui est faux.
- **Fluide** : transitions/micro-animations discrètes (150–250 ms, ease-out), jamais de saut de layout, états de chargement élégants (squelettes, pas de spinners bruts).
- Épuré : chaque écran montre peu ; le secondaire est accessible, pas affiché. En cas de doute, retirer.
- Chaque sprint qui touche l'UI doit livrer à ce niveau — le polish n'est pas une étape « plus tard ».

### Primitives à réutiliser *(posées en S-UI-V3, 01/09/2026 — ne pas réinventer)*
- **Une seule colonne de contenu** : tout ce qui se centre dans une vue (titre, chapô, `.settings-group`, `.cards-grid`) se cale sur `--content-w`. Ne jamais reposer un `max-width` au jugé — c'est ainsi que le titre et les blocs s'étaient désalignés.
- **L'aplat blanc est rare** : un seul par écran (l'action primaire), plus l'état actif et l'alerte.
- **Textes externes** (OSM, lien de partage, GPX, synchro, saisie) : toujours `esc()` de `js/escape.js` avant tout `innerHTML`.
- **Aucun encadré 1px autour d'un contrôle.** Un séparateur INTERNE de liste est permis : filet `--hairline` posé en `box-shadow: inset`, jamais en `border`.
- **Jetons** (tous dans `ui.css`) : `--sp-1…6` (grille de 4), `--ctl|ctl-sm|ctl-lg` (hauteur des contrôles, 48 px au doigt), `--elev-1/2/3` (posé / flottant / modal), `--fs-sm|base|md|lg|xl|2xl|3xl`, `--ease` + `--dur-1|2`, `--safe-t`/`--safe-b` (encoches). Aucune ombre ni taille de texte écrite à la main.
- **Champs et curseurs** : les primitives `:where(select, input…)` et `input[type=range]` habillent tout par défaut, à specificité **zéro** — un composant qui a son propre habillage (recherche de carte, planificateur) le garde sans avoir à surenchérir. *(Piège : en sélecteurs d'éléments, elles gagnaient par ordre et un champ replié à `width: 0` conservait son rembourrage.)*
- **Pictogrammes : `js/icons.js`**, grille 24, `currentColor`, classe `.ic` — jamais d'emoji dans l'interface (le système d'exploitation les dessine, la charte n'a pas la main). Les emojis des messages SORTANTS (SMS, WhatsApp, ntfy) restent. Écran vide = `emptyState(nom, texte)`.

## Méthode de travail
- **`git fetch origin` AVANT de lire ROADMAP.md**, en tout début de session. Le travail se fait depuis plusieurs machines : le ROADMAP local peut être en retard sur `origin/main` et annoncer comme « à faire » un sprint déjà livré. Comparer `git log --oneline main..origin/main` avant d'annoncer le prochain sprint. *(Le 16/07/2026, S8 et S9 étaient faits sur le distant et ont été annoncés comme disponibles ; découvert seulement au push de S-PLAN-A, qui a dû être fusionné après coup.)*
- **1 session = 1 sprint = 1 scope fermé**, défini dans `ROADMAP.md`. Lire ROADMAP.md en début de session ; en fin de sprint : vérifier dans le navigateur, cocher la case, committer.
- Mode Plan avant tout sprint non trivial.
- Cache-buster `?v=` sur les JS modifiés (`http.server` n'envoie pas de headers de cache).
- Ne jamais lire un fichier de données généré en entier (ex-data-osm.js pesait 2 Mo).

## Pièges résolus — ne pas retomber dedans
- Segments des relations OSM **désordonnés** → chaînage `orderSegments()` obligatoire, sinon D+ triplé.
- 3D : UV de texture calés sur la bbox (pas la mosaïque) ; en occlusion la caméra **pivote** autour de la cible — jamais de dézoom. *(Le refus de la **surélévation** portait sur l'ancienne vue 3D **figée** de viewer3d.js. Pour le **survol** de fiche, l'utilisateur a tranché le 01/08/2026 une cascade **pivot → rapprochement → montée en dernier recours** — S-3D-SURVOL. Ne pas la défaire.)*
- **3D : la caméra vit dans l'espace RENDU, pas dans les altitudes vraies.** Le relief est exagéré × `DEM_EXAGGERATION` (1,4) : toute altitude confiée à une caméra ou à un lancer de rayon doit être multipliée par ce facteur (`rendered()` dans fiche3d.js). Mélanger les deux espaces fait voler la caméra 0,4 × altitude trop bas — mesuré : l'œil sous le sol dessiné 28 % du temps sur un franchissement de col.
- 3D : le champ vertical de MapLibre vaut 36,9° (±18,4° autour du centre) et le centre de l'image est le point VISÉ. Un point placé à plus de 18° du centre est **hors cadre** — raisonner en angles avant d'écrire des mètres.
- Géoloc/wake-lock bloqués en HTTP non sécurisé.
- `import()` dynamique dans un script classique se résout par rapport à l'URL du script.
- Mobile ≤700 px : tab-nav en bas, bottom-sheets, aucun bouton flottant en bas d'écran.
- **Téléphone couché** (`min-width: 701px and max-height: 500px`, fin de `ui.css`) : les volets tiennent la gauche et défilent, la carte garde la droite. Vérifier tout nouvel écran à 844×390.
- **Repère MapLibre** : jamais de `position` ni d'animation de `transform` sur l'élément confié à `Marker` (MapLibre s'en sert pour le placer) — habiller un enfant.
- **Clavier** : `interactive-widget=resizes-content` (Android) réduit la page ; sur iPhone il la recouvre, `--kb` (ui.js) dit de combien. Une liste de propositions vit DANS son volet, pas en `absolute` sous le champ.
- **Double toucher sur la carte** : il zoome. Le point posé par le premier appui est retiré (`onZoomTap`, planner.js).
- **Tuiles carto = réponses opaques cross-origin** (fetch `no-cors`) : le script ne peut PAS lire leurs octets → **impossible en IndexedDB** ; seul le **Cache Storage** les détient (packs offline `sr-pack-<id>`). Clé de cache **normalisée** (sous-domaine `{s}` retiré) identique côté page et SW, sinon la carte (sous-domaines a/b/c énumérés dans le tableau `tiles` de MapLibre) rate l'entrée. Taille par tuile inaccessible → jauge via `navigator.storage.estimate()`.
