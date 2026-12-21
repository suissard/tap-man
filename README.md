# Tap-Man

Jeu coopératif asymétrique en Web App : **VR (WebXR)** côté « Coureur », **mobile (Canvas 2D)** côté « Main », reliés **en P2P WebRTC** — **sans serveur de jeu** (build 100 % statique).

Le cahier des charges complet est dans [`docs/cahier-des-charges.md`](docs/cahier-des-charges.md).
L'architecture technique détaillée est dans [`docs/architecture.md`](docs/architecture.md).
Le compte-rendu des jalons 1 et 2 est dans [`docs/comptes-rendus/2026-12-21-jalons-1-2.md`](docs/comptes-rendus/2026-12-21-jalons-1-2.md).

## État (Jalons 1 et 2)

Fonctionnalités implémentées dans ce périmètre :
- Appairage P2P sans backend via **Trystero** (relais Nostr publics) avec **code de salle à 4 caractères**.
- Double canal WebRTC : canal non ordonné/non fiable (`ordered: false, maxRetransmits: 0`) à **30 Hz** + canal fiable pour les événements critiques (repli automatique documenté).
- Labyrinthe déterministe synchronisé par graine partagée (Rendu **Three.js + WebXR** côté VR, **Canvas 2D** vue de dessus côté mobile).
- **Cône de vision** dynamique du joueur VR affiché en temps réel sur l'écran mobile.
- **Doigt géant** (préavis ombre au sol de `0,4 s` → barrage/écrasement).
- **Accroupissement** (calibrage debout, seuil à `70 %`, vitesse réduite de `40 %`, passage sous le doigt actif).
- **Pastilles** synchronisées + déblocage de la sortie après collecte complète.
- **Jauge d'énergie mobile** (consommation au maintien, recharge par pastille + recharge très lente au repos, surchauffe de `4 s`).
- **Vies** (`3` vies, invincibilité `2 s` et recul au contact d'un fantôme).
- **Deux fantômes** : **Le Traqueur** (poursuite par plus court chemin BFS, bloqué par le doigt) et **Le Timide** (très rapide hors cône, figé dès qu'il est observé, insensible au doigt tant qu'il est figé).

Hors périmètre (réservés au jalon 3, points d'extension préparés dans `src/sim/types.ts`) : Rampant, Électrique, Spectre, bonus, malus (encre, glu, brouillage), audio spatialisé, chat vocal, niveaux multiples.

## Prérequis et commandes

- **Node.js** >= 20 et **npm**.

```bash
npm install      # Installer les dépendances
npm run dev      # Lancer le serveur de développement Vite
npm run lint     # Vérifier le code avec ESLint (règles strictes + interdiction Math.random/Three.js dans src/sim)
npm test         # Exécuter la suite Vitest (7 fichiers, 20 tests unitaires)
npm run build    # Vérifier les types (tsc --noEmit) et générer le build 100 % statique dans dist/
npm run preview  # Prévisualiser le build statique dist/
```

## Tester sans casque VR (mode simulateur bureau)

Le mode `?mode=sim` utilise **exactement le même code de simulation et le même réseau P2P** que le mode WebXR ; seul l'adaptateur d'entrée (`SimInputAdapter`) remplace le casque et les manettes.

1. Lancer le serveur de développement :
   ```bash
   npm run dev
   ```
2. Ouvrir **l'onglet 1 (Mobile / Hôte)** sur l'URL affichée par Vite (ex. `http://localhost:5173/?mode=mobile`).
   Un **code de salle à 4 caractères** (ex. `F8K2`) s'affiche en haut à gauche.
3. Ouvrir **l'onglet 2 (VR simulé / Client)** de l'une des deux façons :
   - Cliquer directement sur le bouton **« Ouvrir simulateur VR »** dans la barre du haut de l'onglet mobile (le code est pré-rempli et la connexion démarre automatiquement).
   - Ou ouvrir manuellement `http://localhost:5173/?mode=sim` et saisir le code à 4 caractères affiché sur l'onglet mobile.
4. Attendre que le badge passe au vert (**« VR connecté »** / **« Connecté »**).
   *(Note : la signalisation utilise les relais Nostr publics via Trystero. Si aucun relais ne répond, un message d'erreur explicite s'affiche au bout de 10 s.)*

### Contrôles du simulateur (`?mode=sim`)
- **Déplacement** : `WASD` (QWERTY) ou `ZQSD` (AZERTY) — basé sur `event.code` — ou flèches haut/bas.
- **Regarder** : cliquer dans la scène (verrouillage souris / PointerLock) ou cliquer-glisser. Les flèches `←` / `→` pivotent également la vue en secours.
- **S'accroupir / se relever** : touche `C` (seuil simulé sous `70 %`, permet de passer sous le doigt géant avec vitesse `-40 %`).
- **Recalibrer** : touche `K`.
- **Côté mobile (onglet 1)** : maintenir appuyé (souris ou tactile) sur la carte 2D pour faire descendre le doigt géant.

## Tester sur Meta Quest (WebXR réel)

WebXR et l'API Screen Wake Lock exigent un contexte sécurisé (**HTTPS**).

1. Générer le build statique :
   ```bash
   npm run build
   ```
2. Déployer le dossier `dist/` sur un hébergement statique HTTPS (GitHub Pages, Netlify, Vercel, Cloudflare Pages) — aucun serveur Node n'est nécessaire en production.
   *(En test local, un tunnel HTTPS pointant vers `npm run preview` fonctionne aussi.)*
3. Sur le **smartphone**, ouvrir `https://<votre-url>/?mode=mobile` et noter le code à 4 caractères.
4. Sur **Meta Quest Browser**, ouvrir `https://<votre-url>/?mode=vr`, saisir le code, puis cliquer sur **« Entrer en VR »**.
5. Se tenir droit et appuyer sur la **gâchette** (ou le bouton **Calibrer**) pour enregistrer la taille de référence debout.
