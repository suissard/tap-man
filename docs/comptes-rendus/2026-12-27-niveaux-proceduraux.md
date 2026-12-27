# Niveaux procéduraux et catalogue de graines

## Ce qui change

- **Une graine décrit un niveau complet** : dimensions, ouverture des murs, pastilles, fantômes, mécanismes et pannes. Avant, elle ne décidait que des murs et des emplacements ; les fantômes et les pannes étaient fixés par niveau.
- **Le niveau (1 à 5) est une difficulté mesurée** : `src/sim/seedCatalog.ts` classe 190 graines, jouées par l'IA. « Niveau suivant » en tire une du palier d'après.
- **Choisir une carte** : niveau ou numéro dans le salon du mobile, numéro sur l'accueil pour jouer avec une IA, ou `?seed=N`. Le coureur voit le numéro et le niveau avant de partir.

Détails dans [`docs/architecture.md`](../architecture.md), § 11.

## Mesures

Graines 1 à 800, plus les graines sans mécanisme complexe jusqu'à 3000, soit 1 028 graines triées avec 6 parties par niveau d'IA (2 parties non terminées) ; 190 retenues puis mesurées avec 40 parties neuves chacune (20 Débutant, 20 Normal), en 508 s sur 16 cœurs.

| Niveau | Graines | Difficulté | Victoires Débutant | Victoires Normal |
| :--- | :--- | :--- | :--- | :--- |
| 1 | 27 | 0–7 | 99 % | 100 % |
| 2 | 51 | 0–17 | 91 % | 100 % |
| 3 | 36 | 18–29 | 47 % | 96 % |
| 4 | 46 | 30–44 | 16 % | 79 % |
| 5 | 30 | 45–67 | 4 % | 40 % |

Répartition des 1 028 graines au tri : 53 au niveau 1, 398 au 2, 270 au 3, 217 au 4, 90 au 5.

La progression est régulière, contrairement aux anciens niveaux fixes (le 4 était plus facile que les 2 et 3).

**Graines hors catalogue** : leur difficulté est estimée d'après leur composition. Sur des graines qui n'ont pas servi au réglage, l'écart moyen est de 7 points ; le niveau est exact dans 54 % des cas et juste à un niveau près dans 96 %. Le jeu affiche « estimé ».

**Mécanismes complexes** : une carte avec murs coulissants ou double interrupteur est classée au niveau 2 au moins, même si elle est facile. C'est pourquoi le niveau 2 commence aussi bas que le niveau 1.

## Défaut corrigé

Le Spectre traverse les murs, mais sa distance de départ se comptait par les couloirs : il pouvait apparaître à 4 m du coureur et le toucher en 2,5 s, sans être visible sur la carte (12 graines sur 2 000). Les fantômes autres que le Traqueur et le Timide partent désormais à 5 cases au moins à vol d'oiseau.

## Compatibilité

- `PROTOCOL_VERSION` passe à 6 : les deux appareils doivent recharger la page.
- Une partie en cours sauvegardée avant la mise à jour n'est pas reprise.
- Un numéro de carte ne vaut que pour cette version du générateur : le modifier change toutes les cartes.

## Limites

- Les paliers reflètent l'IA, pas de vrais joueurs. Les seuils sont dans `LEVEL_BOUNDS` (`src/sim/difficulty.ts`).
- L'écran verrouillé et la panne de lampe peuvent apparaître dès le niveau 1.
- **Non vérifié** : casque réel, téléphone physique, partie à deux appareils.
