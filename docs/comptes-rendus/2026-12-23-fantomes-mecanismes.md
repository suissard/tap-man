# Compte-rendu — Nouveaux fantômes et mécanismes (2026-12-23)

## Réalisé

- Fantômes : Timide qui recule, Gonflé, Aveugle, Mime, Voleur, Jumeaux.
- Mécanismes : manivelle, porte à code, double interrupteur, murs coulissants.
- Pannes : courant, écran verrouillé, lampe.

Les règles sont dans [`cahier-des-charges.md`](../cahier-des-charges.md) (sections 3, 4.3 et 4.4).

## Répartition par niveau

| Niveau | Fantômes | Mécanismes | Pannes |
| :--- | :--- | :--- | :--- |
| 1 | Traqueur, Timide, Gonflé | manivelle, porte à code | courant |
| 2 | Traqueur, Timide, Rampant, Électrique, Mime | + murs coulissants | + écran verrouillé |
| 3 | Traqueur, Aveugle, Spectre, Voleur, Gonflé | + double interrupteur | + lampe |
| 4 | Timide, Jumeaux, Électrique, Aveugle | tous | toutes |
| 5 | Traqueur, Jumeaux, Voleur, Mime, Spectre, Rampant | tous | toutes |

## Choix faits pendant la réalisation

- Fenêtre pour éclater le jumeau gonflé : 4 s.
- Une porte ne bloque jamais la partie : une salle s'ouvre seule si le joueur s'y téléporte.
- Mesure sur 1 000 labyrinthes : 97 % ont une porte à code, 83 % ont aussi le double interrupteur, tous ont manivelle, disjoncteurs et murs coulissants.

## Vérification

- Tests unitaires : `tests/newGhosts.test.ts`, `tests/gadgets.test.ts`.
- Essai dans un navigateur, mobile et simulateur reliés en P2P : manivelle, code de porte, disjoncteur, écran verrouillé, lampe, levier et dalle, mur glissé, jumeau gonflé.
- **À vérifier sur un vrai casque** : gestes au grip, lisibilité du panneau dans le ciel, sons, équilibrage.
