# Chat vocal

## Ce qui change

- Les deux joueurs se parlent dans le jeu, en direct d'un appareil à l'autre.
- Chacun a son panneau **« Son et voix »** : micro (avec niveau en direct), push-to-talk, volume de la voix de l'autre, volume du jeu. Les choix sont retenus sur l'appareil.
- On voit qui parle : ondes vertes autour du coureur sur la carte, bouche du géant qui bouge en VR, et un texte des deux côtés.

Les commandes sont dans le [`README`](../../README.md), le fonctionnement dans [`docs/architecture.md`](../architecture.md).

## Commandes modifiées

Avec deux manettes, la manette gauche ne règle plus le confort et ne recentre plus : **X** sert à parler et le clic du stick gauche ouvre « Son et voix ». Le confort (**A**) et le recentrage (clic du stick) restent à droite.

## Vérifié

- Deux navigateurs Chromium avec un micro simulé, par les vrais relais : le son arrive dans les deux sens, couper le micro ou relâcher le push-to-talk donne du silence, le volume s'applique, et le micro n'est jamais demandé avant un geste.
- Mise en page à 390 px, 360 × 600, téléphone couché et tablette. Le bouton « parler » reste accessible pendant la saisie du code de la porte, sans recouvrir la plaque.
- Tests automatiques, types, lint, build, et découpage du code (le téléphone ne charge pas Three.js).

## À vérifier sur de vrais appareils

- La demande d'accès au micro quand on est déjà dans le casque. Dans le doute, activer le micro avec le bouton de l'écran « Prêt à démarrer ».
- Le volume et l'écho sur iPhone et sur le casque.
- Le menu « Son et voix » du casque, le geste de la main devant la bouche et la bouche du géant.
