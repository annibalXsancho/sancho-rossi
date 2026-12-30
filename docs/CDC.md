# Cahier des charges — version 1 (23/12/2026, rédigé par le propriétaire)

Objectif : un ensemble simple, intuitif et fonctionnel. Le fonctionnel prime.

## Planifier une sortie
- Utiliser ou créer une boucle ; connaître ses métriques (distance, temps, D+, D-) — **existe**
- Météo sur place sur plusieurs jours et sur la route pour y arriver — **existe**
- Visualiser gares et arrêts de bus, premier aperçu des transports — trains **existe**, arrêts sur la carte **codé**
- Contexte : eau potable, secours, refuges — **existe** ; numéros d'urgence **codé**
- Modèle 3D et visualisation animée du parcours ; ensoleillement et ombres selon l'heure — **existe**
- Contacts d'urgence, message avec dernière position, trajet, chronologie, étapes — **codé**
  (envoi automatique impossible sans serveur si le téléphone est éteint)
- Annoter les cartes et trajets — **existe**
- Propositions de rando selon filtres — filtres **existe** ; agent IA : demande un serveur et une clé (à décider)
- Se nourrir des communautés (AllTrails, Komoot…) — pas d'accès public ; passer par leurs exports GPX et OpenStreetMap
- Importer traces (**existe**, GPX), plans et photos **codé**

## Naviguer en direct
- Enregistrer en local les informations de navigation — **codé**
- Vue normale avec tableau de bord ; mode primal économe — **existe**
- Points d'intérêt (eau, secours, refuges, panoramas) — partiel, panoramas **codé**
- Boussole plein écran : coordonnées et partage de position — **codé**
- Fonctionnement écran éteint — **impossible en application web** ; demande une application native (à décider)

## Après la rando
- Résumé chiffré de la sortie, ajout d'images et de notes — **codé**

## Choix retenus
Rouge réservé au secours et au danger ; thème clair le jour, sombre la nuit ;
photos, plans et traces parcourues sauvegardés dans le coffre privé et dans « Mes données »
(30/12/2026 ; auparavant gardés sur le seul appareil).

« Codé » = vérifié dans Chromium avec GPS simulé, pas encore sur téléphone.
