# Compte-rendu — Doigt au sol, chemin de lumière, éclair et géant (26 décembre 2026)

**`PROTOCOL_VERSION` passe à 5** : les deux appareils doivent recharger la page.

## Doigt géant

- Il touche le sol et barre le passage à tous les fantômes et au joueur, même accroupi. `FINGER_CLEARANCE_Y` et `canPassUnderFinger` disparaissent.
- `crushGhostsUnderFinger` tue tout fantôme dont le centre est sous le doigt posé, à l'impact comme en glissant. Retour après 4 s (3 s pour le Gonflé).
- L'Électrique meurt aussi, mais coupe le tactile 3 s. Le premier jumeau tué fait gonfler l'autre.
- **Le doigt n'écrase jamais le joueur** : il plane au-dessus (anneau rouge sur mobile) jusqu'à ce que la place soit libre.

## Colonnes de lumière

- `extras.lights` remplace `extras.beacon` : 24 cases au plus, 5 s chacune.
- Glisser de plus de 0,7 m avant l'impact transforme l'appui en tracé : pas de doigt, énergie rendue.
- Chaque case attire l'Aveugle, comme l'ancien tap.

## Éclair et géant (VR)

- `LightningBolt` : ligne brisée ramifiée, fine près du canon pour ne pas masquer la vue. Le fantôme touché tremble, parcouru d'arcs.
- `SkyGiant` : un plan et un shader ; le flou est calculé, sans passe de rendu supplémentaire. Le regard suit le doigt ou la dernière case éclairée.
- `ImpactEffects` : poussière, onde au sol, éclats des fantômes tués. Aucune secousse de caméra.

## Règle de retour croisé

Notée au § 1.2 du cahier des charges, avec le tableau des actions au § 6.1.

Captures (états mis en scène) : `captures/2026-12-26-vr-geant-eclair-doigt.png`, `captures/2026-12-26-chemin-lumiere-mobile.png`.
