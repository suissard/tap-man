# Compte-rendu — Correctif démarrage prématuré et cohérence HUD

**Date :** 21 décembre 2026  
**Branche :** `fix/demarrage-partie` (depuis `main` = `c967a83`)  
**Objet :** Corriger la partie qui démarre et tue le joueur VR avant son entrée, ainsi que l'incohérence entre les cœurs du HUD et l'overlay de défaite.

---

## 1. Reproduction et causes racines (avant correctif)

Lors d'un test réel :
1. L'hôte mobile (`?mode=mobile`) crée une salle et affiche le code (ex. `76VQ`).
2. `createSimState()` initialisait la simulation directement en `status: 'playing'`. La boucle `MobileApp` faisait donc avancer les fantômes pendant que le joueur VR saisissait le code (~60 s).
3. Les fantômes atteignaient le joueur immobile et lui retiraient ses 3 vies (`status: 'defeat'`).
4. À la connexion du client VR (`?mode=sim&code=76VQ`), `initWorldFromSeed()` réinitialisait localement `this.player.lives = MAX_LIVES` (affichage `❤️❤️❤️`), tandis que le premier snapshot ou `gameover_evt` déclenchait immédiatement l'overlay **« Défaite — Vous avez perdu vos 3 vies »**.

Deux défauts distincts :
- **Absence de gating de démarrage** : la simulation tournait sans attendre la connexion et la confirmation explicite du joueur VR.
- **Sources de vérité désynchronisées** : l'overlay de fin de partie était piloté directement par `gameover_evt` alors que les cœurs affichaient des valeurs par défaut locales avant/indépendamment de l'état autoritaire.

En complément, la distance BFS minimale des fantômes au spawn joueur n'était pas imposée comme contrainte dure dans `generateMaze`.

---

## 2. Correctifs apportés

### Commit 1 — `fix(sim)` (`6154463`)
- `src/sim/constants.ts` : ajout de `MIN_GHOST_SPAWN_BFS_DISTANCE = 8`.
- `src/sim/types.ts` : `GameStatus` passe à `'waiting' | 'ready' | 'playing' | 'victory' | 'defeat'` ; ajout de `roundId` dans `SimState`.
- `src/sim/maze.ts` : contrainte BFS explicite (`>= 8` cases depuis `playerSpawn`) pour les deux fantômes.
- `src/sim/engine.ts` :
  - `createSimState(seed, roundId = 1)` démarre désormais en `status: 'waiting'`.
  - Ajout des transitions explicites `markVrConnected`, `markVrReady` et `pauseSimForVrDisconnect` (qui relâche le doigt sans perdre l'énergie et sans réinitialiser aucune progression).
  - `applyRemotePlayerPose` ignore toute pose hors `status === 'playing'`.
  - `stepSimulation` et `handleFingerCommand` gèlent intégralement la simulation et tous ses effets hors `playing`.

### Commit 2 — `fix(ui)` (`95a5ab1`)
- `src/net/protocol.ts` :
  - Ajout de `roundId` et `player` dans `HostSnapshotPacket` et `ClientSyncedState`.
  - Enrichissement de `welcome` et `restart_evt` avec le snapshot autoritaire complet.
  - Ajout des messages fiables `vr_ready` et `vr_inactive`.
  - Ajout de `roundId` et `lives` dans `gameover_evt`.
  - Validation stricte via `isValidHostSnapshot`, `isValidVrReadyTrigger`, `isValidVrInactiveReason`.
- `src/vr/hudState.ts` (nouveau module pur) :
  - Source de vérité unique pour le HUD (`lives`, `pellets`, badge de statut) et les overlays (`#vr-ready-overlay`, `#vr-gameover-overlay`).
  - Affiche `—` avant le premier snapshot (plus de faux `❤️❤️❤️`).
  - N'affiche jamais `Défaite` sans `gameover_evt` correspondant au `roundId` courant, et force `lives = 0` atomiquement en défaite.
- `src/mobile/MobileApp.ts` :
  - Démarre en attente avec badge et bannière explicites (`En attente du joueur VR`).
  - Transitionne `waiting -> ready` à la connexion/hello et envoie `welcome` avec snapshot complet.
  - Ne démarre/reprend la simulation qu'à réception de `vr_ready`.
  - Met en pause sans réinitialisation sur `onPeerDisconnected`, `vr_inactive`, ou timeout d'inactivité (`2 500 ms`).
  - Incrémente `roundId` à chaque nouvelle partie.
- `src/vr/VrApp.ts` :
  - Intègre `src/vr/hudState.ts` comme source unique d'affichage.
  - Ajoute l'overlay d'entrée / reprise (`#vr-ready-overlay`) qui envoie `vr_ready`.
  - Envoie `vr_inactive` sur `visibilitychange`, `pagehide` et fin de session WebXR.
  - Bloque le déplacement local et l'envoi de poses tant que l'état autoritaire n'est pas `playing`.
  - Filtre les snapshots et événements par `roundId`.

### Commit 3 — `test(sim)` (`b52aabc`)
- Mise à jour des tests existants (`tests/lives.test.ts`, `tests/finger.test.ts`, `tests/shyGhost.test.ts`, `tests/protocol.test.ts`) avec `roundId`, `markVrConnected`/`markVrReady` et validation des nouveaux messages réseau.
- Nouveau fichier `tests/startup.test.ts` couvrant :
  1. Gel complet en `waiting` et `ready` sur 300 pas (fantômes, vies, pastilles, énergie, `tick`, doigt, pose).
  2. Démarrage des fantômes exactement au passage `vr_ready -> playing`.
  3. Déconnexion → pause sans dégâts → reconnexion → reprise à l'identique sans réinitialisation.
  4. Cohérence HUD/overlay dans tous les états (avant snapshot, attente, en cours, rejet sans `gameover_evt` ou mauvais `roundId`, défaite atomique, redémarrage).
  5. Distance BFS ≥ 8 sur 50 graines et absence de dégât pendant au moins `3 s` (`180` pas) joueur immobile.

---

## 3. Résultats des vérifications

Exécutées sur la branche `fix/demarrage-partie` après les trois commits de code et tests :
- `npm run lint` (`eslint src tests`) : **OK** (0 erreur, 0 avertissement).
- `npm test` (`vitest run`) : **OK** — **8 fichiers, 26/26 tests passés** (dont les 20 tests initiaux conservés).
- `npm run build` (`tsc --noEmit && vite build`) : **OK** (`dist/` généré en `303 ms`).

---

## 4. Limites connues

- **Aucun test manuel sur casque Meta Quest ni smartphone physique** dans cet environnement (voir section 6 de `docs/demarrage-partie.md`).
- **Pas de test E2E WebRTC inter-onglets automatisé** : la simulation, le protocole et le reducer HUD sont testés sous Vitest, pas l'orchestration complète Trystero/DOM dans deux navigateurs.
- **Watchdog d'inactivité (`2 500 ms`)** : en cas de coupure réseau silencieuse sans événement WebRTC ni `vr_inactive`, la partie continue jusqu'à 2,5 s avant de se figer.
- **Absence de backend** : la fermeture de l'onglet hôte mobile met fin à la partie sans reprise possible.
