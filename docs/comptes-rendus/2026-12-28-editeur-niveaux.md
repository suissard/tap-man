# Éditeur de niveaux

## Ce qui change

- **Éditeur** (`?mode=edit`, carte « Éditeur de niveaux » de l'accueil) : murs, pastilles, fantômes, départ, sortie, tous les mécanismes et les pannes possibles, à la souris ou au doigt. Annuler et rétablir, contrôle en direct des cases inaccessibles.
- **Calque sur une graine** : on part d'une carte existante et seules les modifications sont enregistrées. Trois cases ouvertes tiennent en 118 octets ; un niveau complet de 13 × 13 cases vides, en 384.
- **JSON** : niveaux du joueur dans `localStorage` (`tapman.levels.v1`), export et import de fichiers, et dossier `src/levels/game/` embarqué dans le jeu.
- **Jouer** : seul avec une IA dans les deux rôles, ou à deux. Le coureur reçoit le niveau par le réseau.

Détails dans [`docs/architecture.md`](../architecture.md), § 14.

## Vérifications

- Tests : 300 graines reposées case par case à l'identique ; suites d'outils tirées au hasard sur 40 cartes, relues sans perte par le JSON ; réseau, reprise de partie, IA, interface de l'éditeur.
- Navigateur : édition, rechargement, brouillon bloqué puis réparé, partie dans les deux rôles avec une IA, partie à deux onglets, page blanche, affichage téléphone (375 × 812).

## Compatibilité

- `PROTOCOL_VERSION` passe à 8 : les deux appareils doivent recharger la page.

## Limites

- Un niveau fourni se choisit dans « Mes niveaux » : il ne remplace pas la carte de même numéro dans la progression. C'est désormais un choix confirmé : voir [le menu des niveaux](2026-12-28-menu-niveaux.md).
- Un calque ne vaut que pour cette version du générateur ; l'éditeur prévient si elle a changé.
- La difficulté est estimée, pas mesurée : `npm run maps` ne lit que des graines.
- **Non vérifié** : casque réel, téléphone physique.
