# Tap-Man

Jeu coopératif asymétrique en Web App : **VR (WebXR)** côté « Coureur », **mobile (Canvas 2D)** côté « Main », reliés **en P2P WebRTC** — **sans serveur de jeu** (build 100 % statique).

Le cahier des charges complet est dans [`docs/cahier-des-charges.md`](docs/cahier-des-charges.md).
L'architecture technique détaillée est dans [`docs/architecture.md`](docs/architecture.md).
Le démarrage conditionné et la reprise sont décrits dans [`docs/demarrage-partie.md`](docs/demarrage-partie.md).
Le mode session de bureau (`?desktop=1`) est détaillé dans [`docs/session-bureau.md`](docs/session-bureau.md).
La pause d'inactivité VR et la différence casque / simulateur sont documentées dans [`docs/inactivite-pause.md`](docs/inactivite-pause.md).
Les comptes-rendus sont dans :
- [`docs/comptes-rendus/2026-12-21-jalons-1-2.md`](docs/comptes-rendus/2026-12-21-jalons-1-2.md)
- [`docs/comptes-rendus/2026-12-21-fix-demarrage.md`](docs/comptes-rendus/2026-12-21-fix-demarrage.md)
- [`docs/comptes-rendus/2026-12-21-test-deux-onglets.md`](docs/comptes-rendus/2026-12-21-test-deux-onglets.md)
- [`docs/comptes-rendus/2026-12-21-fix-inactivite.md`](docs/comptes-rendus/2026-12-21-fix-inactivite.md)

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

- **Node.js** >= 22.12 (voir `.nvmrc`) et **npm**.

```bash
npm install      # Installer les dépendances
npm run dev      # Lancer le serveur de développement Vite
npm run lint     # Vérifier le code avec ESLint (règles strictes + interdiction Math.random/Three.js dans src/sim)
npm test         # Exécuter la suite Vitest (10 fichiers, 34 tests unitaires)
npm run build    # Vérifier les types (tsc --noEmit) et générer le build 100 % statique dans dist/
npm run preview  # Prévisualiser le build statique dist/
```

## Tester sans casque VR (deux onglets sur un seul écran)

Le mode `?mode=sim` utilise **exactement le même code de simulation et le même réseau P2P** que le mode WebXR ; seul l'adaptateur d'entrée (`SimInputAdapter`) remplace le casque et les manettes.

Sur un seul écran, un navigateur passe l'onglet inactif à `document.visibilityState = 'hidden'`. Sans exemption explicite, l'hôte mobile se met en pause pour protéger un vrai smartphone (écran verrouillé / arrière-plan), et le client VR signale `vr_inactive`. Pour tester dans deux onglets d'un même navigateur, il faut donc activer **explicitement** le mode **session de bureau** avec `?desktop=1` (ou la case à cocher sur l'écran d'accueil).

> Le détail technique de ce drapeau et les raisons pour lesquelles il n'est jamais déduit automatiquement sont documentés dans [`docs/session-bureau.md`](docs/session-bureau.md).

### Procédure exacte étape par étape

1. Lancer le serveur de développement :
   ```bash
   npm run dev
   ```
2. **Onglet 1 — Mobile (Hôte)** : ouvrir `http://localhost:5173/?mode=mobile&desktop=1`
   *(ou ouvrir `http://localhost:5173/`, cocher **Mode session de bureau (`?desktop=1`)**, puis cliquer sur **« Créer la partie (Mobile) »**)*.
   - **À l'écran** :
     - Bandeau discret en haut : **`Session de bureau — pause d’arrière-plan désactivée`**.
     - **Code de salle à 4 caractères** (ex. `F8K2`) en haut à gauche.
     - Badge **`En attente du joueur VR`** et bannière d'attente (aucun fantôme ne bouge).
     - `❤️❤️❤️` et `Pastilles : 0/<N>`.
3. **Onglet 2 — VR simulé (Client)** : depuis l'onglet 1, cliquer sur **« Ouvrir simulateur VR »** *(le lien propage automatiquement `&code=<CODE>&desktop=1`)* ; ou ouvrir manuellement `http://localhost:5173/?mode=sim&desktop=1` et saisir le code à 4 caractères.
   - **À l'écran** :
     - Bandeau discret en haut : **`Session de bureau — pause d’arrière-plan désactivée`**.
     - Badge réseau **`Connecté`** (vert), badge de partie **`En attente`**.
     - Overlay **`En attente de démarrage`** avec les boutons **« Entrer en VR / Démarrer »** et **« Calibrer et démarrer »**.
     - `❤️❤️❤️` et `Pastilles : 0/<N>`.
     - L'onglet 1 (mobile) désormais en arrière-plan **ne se met pas en pause** grâce à `?desktop=1`.
   - *(Note : la signalisation utilise les relais Nostr publics via Trystero. Si aucun relais ne répond, un message d'erreur explicite s'affiche au bout de 10 s.)*
4. **Lancer la partie** : dans l'onglet 2, cliquer sur **« Entrer en VR / Démarrer »** (ou **« Calibrer et démarrer »**).
   - **À l'écran** :
     - L'overlay de démarrage disparaît.
     - Le badge passe au vert (**`En cours`** côté VR, **`VR connecté · En cours`** côté mobile).
     - Les fantômes se mettent en mouvement ; se déplacer avec `WASD` / `ZQSD` permet de ramasser les pastilles et de voir le compteur **`Pastilles : k/<N>`** augmenter des deux côtés.
5. **Tester le doigt géant et la vue hôte** : rebasculer sur l'onglet 1 (mobile) et maintenir le clic sur la carte 2D.
   - **À l'écran** :
     - L'onglet 2 (simulateur VR) en arrière-plan **ne met pas la partie en pause** (`vr_inactive` ignoré + keepalive réseau actif en mode bureau).
     - On voit le joueur, son cône de vision, les fantômes, les pastilles restantes, l'ombre de préavis (`0,4 s`) puis le doigt géant et la jauge d'énergie qui diminue.

### Contrôles du simulateur (`?mode=sim&desktop=1`)
- **Déplacement** : `WASD` (QWERTY) ou `ZQSD` (AZERTY) — basé sur `event.code` — ou flèches haut/bas.
- **Regarder** : cliquer dans la scène (verrouillage souris / PointerLock) ou cliquer-glisser. Les flèches `←` / `→` pivotent également la vue en secours.
- **S'accroupir / se relever** : touche `C` (seuil simulé sous `70 %`, permet de passer sous le doigt géant avec vitesse `-40 %`).
- **Recalibrer** : touche `K`.
- **Côté mobile (onglet 1)** : maintenir appuyé (souris ou tactile) sur la carte 2D pour faire descendre le doigt géant.

## Tester sur deux appareils réels (smartphone + casque Meta Quest — référence)

Cette configuration **sans `?desktop=1`** reste la référence : la protection anti-veille est pleinement active sur le téléphone, et le client VR s'appuie sur le cycle de vie de la session WebXR (`visibilitychange` de `XRSession` et événement `end`).

WebXR et l'API Screen Wake Lock exigent un contexte sécurisé (**HTTPS**).

1. Générer le build statique :
   ```bash
   npm run build
   ```
2. Déployer le dossier `dist/` sur un hébergement statique HTTPS (GitHub Pages, Netlify, Vercel, Cloudflare Pages) — aucun serveur Node n'est nécessaire en production.
   *(En test local, un tunnel HTTPS pointant vers `npm run preview` fonctionne aussi.)*
3. Sur le **smartphone**, ouvrir `https://<votre-url>/?mode=mobile` *(sans `?desktop=1`)* et noter le code à 4 caractères.
4. Sur **Meta Quest Browser**, ouvrir `https://<votre-url>/?mode=vr` *(sans `?desktop=1`)*, saisir le code, puis cliquer sur **« Entrer en VR »**.
5. Se tenir droit et appuyer sur la **gâchette** (ou le bouton **Calibrer**) pour enregistrer la taille de référence debout.
6. Vérifications attendues :
   - Vérifier qu'**aucun bandeau « Session de bureau »** n'apparaît.
   - Verrouiller brièvement l'écran du smartphone ⇒ la partie se met bien en pause sur les deux appareils.
   - En session WebXR active, une perte de focus de l'onglet navigateur ne met **pas** la partie en pause ; le retrait/mise en veille du casque (`xrSession.visibilityState === 'hidden'`) ou la sortie de la session VR (`end`) met bien la partie en pause.
