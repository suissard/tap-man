# Tap-Man

Jeu coopératif asymétrique en Web App : **VR (WebXR)** côté « Coureur », **mobile (Canvas 2D)** côté « Main », reliés **en P2P WebRTC** — sans serveur de jeu.

Le cahier des charges complet est dans [`docs/cahier-des-charges.md`](docs/cahier-des-charges.md).

## État

Jalons 1 et 2 en cours : appairage P2P, labyrinthe synchronisé, cône de vision, doigt géant, accroupissement, pastilles, jauge d'énergie, vies, deux fantômes (Traqueur, Timide).

## Pourquoi ce dépôt

Prototype technique : prouver que la boucle asymétrique tient **sans backend**, avec une autorité de simulation côté mobile et un rendu VR à faible latence côté casque.
