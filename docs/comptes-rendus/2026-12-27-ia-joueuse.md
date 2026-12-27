# IA joueuse : jouer seul et tester les cartes

## Ce qui change

- **Jouer seul** : une IA prend le rôle du coureur ou celui de la main (accueil, salon, ou `?ai=novice|normal|expert`), sans réseau.
- **Tester les cartes en masse** : `npm run maps` fait jouer deux IA sans affichage et note chaque carte.
- **Rejouer une carte précise** : `?seed=N`.

L'IA passe par les fonctions du jeu (déplacement, tir, mécanismes, doigt, codes) : une règle modifiée s'applique aussitôt à elle. Détails dans [`docs/architecture.md`](../architecture.md).

## Premières mesures

> Mesures faites avec les anciens niveaux fixes. Depuis, la graine décide de tout le niveau : voir [`2026-12-27-niveaux-proceduraux.md`](2026-12-27-niveaux-proceduraux.md).

60 cartes (graines 1 à 60), 5 niveaux, 5 parties chacune, réglages par défaut, IA « Normal » des deux côtés : 1 500 parties, 63 h de jeu, 47 s de calcul. Toutes se terminent.

| Niveau | Difficulté | Victoires | Durée médiane |
| :--- | :--- | :--- | :--- |
| 1 | 7 | 99 % | 2:17 |
| 2 | 11 | 93 % | 2:24 |
| 3 | 11 | 92 % | 2:25 |
| 4 | 8 | 97 % | 2:27 |
| 5 | 15 | 88 % | 2:25 |

- **La progression n'est pas régulière** : le niveau 4 est plus facile que les niveaux 2 et 3. Avec l'IA « Débutant » (40 cartes, 3 parties), le niveau 2 est le plus dur de tous : 26 % de victoires, contre 57 % au niveau 4 et 29 % au niveau 5.
- **La carte compte plus que le niveau** : sur 40 parties par niveau, la graine 35 ne donne que 60 % de victoires au niveau 2, alors que la graine 25 en donne 100 % au niveau 5.
- **Il faut vraiment être deux** : au niveau 1, sur 40 cartes, le coureur « Normal » gagne 40 fois avec une main et 10 fois sans. Au niveau 4 : 38 fois contre 5.

Avec 5 parties par carte, le classement des cartes reste approximatif (la graine 35 au niveau 2 passait pour gagnée à 20 %) : relancer les cartes suspectes avec `--seeds … --runs 40`.

## Vérifications

- Suite Vitest (dont `tests/ai.test.ts` et `tests/aiPartner.test.ts`), lint, types, découpage du bundle.
- Navigateur : parties réelles dans les deux rôles, écran de fin et relance comprises.
- **Non vérifié** : casque réel, téléphone physique, partie complète gagnée par un humain avec l'IA.

## Limites

- Les notes comparent des cartes entre elles ; elles ne prédisent pas le taux de réussite de vrais joueurs.
- La main IA n'utilise pas les murs coulissants.
- Quand l'écran de la main IA se verrouille, elle le déverrouille seule après quelques secondes : le coureur humain n'a rien à dicter.
