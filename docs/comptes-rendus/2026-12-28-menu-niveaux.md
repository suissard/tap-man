# Menu des niveaux personnalisés

## Ce qui change

- **Accueil** : la carte « Éditeur de niveaux » devient « Niveaux personnalisés », avec deux boutons : **« Mes niveaux »** (`?mode=levels`) et **« Créer un niveau »**. Elle indique combien de niveaux sont disponibles.
- **Menu « Mes niveaux »** : d'abord les niveaux créés sur l'appareil (du plus récent au plus ancien, avec leur date), puis ceux de `src/levels/game/`. Pour chacun : jouable ou brouillon (avec le premier problème à corriger), calque ou niveau complet, difficulté estimée, et un avertissement si la carte d'origine a changé.
- **Actions** : tenir la carte ou courir avec une IA (niveau d'IA choisi en haut du menu), créer la partie à deux, éditer (« Copier dans l'éditeur » pour un niveau du jeu), exporter en JSON, supprimer (deuxième appui pour confirmer). **« Importer des JSON »** accepte plusieurs fichiers ; chaque fichier refusé est signalé avec sa raison.
- **Progression intacte** : le menu ne produit que des liens `?custom=ID`. Aucune carte du jeu n'est remplacée, et les cartes numérotées comme « Niveau suivant » restent les mêmes.
- **Éditeur** : un bouton « Mes niveaux » dans la barre du haut ramène au menu.
- **Lien invalide** : un `?custom=` inconnu ou injouable ouvre le menu avec un message, plus l'accueil.
- La liste déroulante « Mes niveaux » de la carte « Jouer sans partenaire » est retirée : le menu la remplace. Celle du salon du mobile reste.

Détails dans [`docs/architecture.md`](../architecture.md), § 14.

## Décision

Pas de remplacement automatique d'une carte par sa version retouchée : les niveaux personnalisés se choisissent dans un menu dédié (choix du 28/12).

## Vérifications

- `npx vitest run` : 398 tests réussis sur 398, dont 13 nouveaux dans `tests/levelsApp.test.ts` (et `?mode=levels` ajouté à `tests/sessionPolicy.test.ts`) : tri, résumé d'un niveau, liens de lancement (jamais de `seed`), niveau d'IA, brouillon, niveau du jeu non supprimable, suppression confirmée, export, import multiple avec refus, aucune autre clé écrite dans le stockage, message d'un lien invalide.
- `npm run build` (types compris) et `npm run lint` passent ; le menu est chargé à la demande (5,5 ko).

## Limites

- **Non vérifié** dans un vrai navigateur ni sur téléphone : aucun outil de navigation automatique n'était disponible.
- Rien n'est échangé par le réseau à cette étape : le menu n'est qu'un point de départ ; le salon et la partie restent ceux de l'éditeur (protocole 8 inchangé).
