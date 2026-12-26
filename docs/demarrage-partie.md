# Démarrage conditionné, cohérence HUD et reprise — Tap-Man

Ce document décrit le cycle de vie de la partie introduit pour corriger le démarrage prématuré de la simulation avant l'entrée du joueur VR et l'incohérence d'affichage entre le HUD et l'overlay de fin de partie.

---

## 1. Machine à états de la simulation (`src/sim/types.ts`, `src/sim/engine.ts`)

Le type `GameStatus` distingue explicitement cinq états :

| État | Rôle | Simulation (`stepSimulation`) | Doigt (`handleFingerCommand`) | Pose VR (`applyRemotePlayerPose`) |
| :--- | :--- | :--- | :--- | :--- |
| `waiting` | Attente initiale ou pause suite à déconnexion/inactivité VR | **Gelée** (`tick`, `elapsedTime`, fantômes, dégâts, pastilles, sortie, énergie, surchauffe) | Refusé (`null`) | Ignorée |
| `ready` | Client VR connecté et synchronisé, en attente de confirmation (`vr_ready`) | **Gelée** (identique à `waiting`) | Refusé (`null`) | Ignorée |
| `playing` | Partie active après réception de `vr_ready` | Active (pas fixe 60 Hz) | Actif | Appliquée |
| `victory` | Sortie atteinte après collecte complète des pastilles | Arrêtée | Refusé (`null`) | Ignorée |
| `defeat` | `0` vie restante | Arrêtée | Refusé (`null`) | Ignorée |

### Transitions autorisées

| Fonction / événement | État source | État cible | Effets |
| :--- | :--- | :--- | :--- |
| `createSimState(seed, roundId)` | — | `waiting` | Crée la partie figée à `tick = 0` avec un identifiant `roundId` |
| `markVrConnected(state)` | `waiting` | `ready` | Sans effet sur `playing`, `victory`, `defeat` |
| `markVrReady(state)` | `waiting`, `ready` | `playing` | Démarre ou reprend la partie sans réinitialiser la progression |
| `pauseSimForVrDisconnect(state)` | `playing`, `ready` | `waiting` | Relâche le doigt (`telegraph`/`active` → `idle`) **sans** perdre `energy` ; conserve `tick`, `elapsedTime`, `pellets`, `exitUnlocked`, `player`, `ghosts`, `overheated` |
| Fin de partie (`stepSimulation`) | `playing` | `victory` / `defeat` | Émet `game_over` avec le statut final |
| `restartGame()` (hôte mobile) | tout état | `waiting` (ou `ready` si VR déjà connecté) | Incrémente `roundId`, crée un nouveau labyrinthe, diffuse `restart_evt` avec snapshot complet |

---

## 2. Protocole et messages échangés (`src/net/protocol.ts`)

### Identifiant de manche (`roundId`)
Chaque partie possède un entier strictement croissant `roundId` (≥ 1). Il figure dans :
- `HostSnapshotPacket` (`t: 's'`)
- `welcome`
- `restart_evt`
- `vr_ready`
- `vr_inactive`
- `gameover_evt`

Tout message ou snapshot portant un `roundId` différent de la manche active est ignoré.

### Snapshot complet (`HostSnapshotPacket`)
En plus des champs existants (`tick`, `status`, `paused`, `finger`, `ghosts`, `pelletsMask`, `pelletsTotal`, `exitUnlocked`, `lives`, `invincibleRemaining`, `hostTimeMs`), chaque snapshot inclut désormais :
- `roundId`
- `player` (`x`, `z`, `y`, `yaw`, `standingHeight`, `crouching`)

### Séquence de connexion et de démarrage

```text
Mobile (Hôte)                                Client VR / Sim
  createSimState(seed, roundId=1)
  status = 'waiting' (gelé)
         <---------- hello { role, code } ---------
  markVrConnected() -> status = 'ready' (gelé)
         --- welcome { seed, roundId, paused, snapshot } --->
                                             Reconstruit le labyrinthe
                                             Applique immédiatement snapshot (vies, pastilles, positions)
                                             Masque #join-overlay
                                             Affiche #vr-ready-overlay (« Entrer en VR » / « Calibrer et démarrer »)
         <--- vr_ready { roundId, trigger } -------
  markVrReady() -> status = 'playing'
  reset FixedStepRunner
         --- snapshot { status: 'playing', ... } -->
                                             Masque #vr-ready-overlay
                                             Active déplacement local & envoi poses 30 Hz
```

### Messages fiables liés au cycle de vie
- `welcome` : `{ v, t: 'welcome', seed, code, roundId, paused, snapshot }`
- `restart_evt` : `{ v, t: 'restart_evt', seed, roundId, snapshot }`
- `vr_ready` : `{ v, t: 'vr_ready', roundId, trigger: 'enter_vr' | 'calibrate' | 'manual' }`
- `vr_inactive` : `{ v, t: 'vr_inactive', roundId, reason: 'hidden' | 'pagehide' | 'xr_ended' }`
- `gameover_evt` : `{ v, t: 'gameover_evt', roundId, status: 'victory' | 'defeat', lives }`

Si la partie est déjà en `victory` ou `defeat` lors d'une reconnexion, l'hôte envoie `welcome` (avec le snapshot final) suivi immédiatement de `gameover_evt` pour ce même `roundId`.

---

## 3. Cohérence HUD / overlay (`src/ingame/hudState.ts`)

Le client VR s'appuie sur un reducer pur et une projection unique `deriveVrHudView(state)` qui pilotent à la fois :
- le compteur de cœurs (`#vr-lives`),
- le compteur de pastilles (`#vr-pellets`),
- le badge de statut (`#vr-game-status`),
- l'overlay de confirmation d'entrée (`#vr-ready-overlay`),
- l'overlay de fin de partie (`#vr-gameover-overlay`).

Règles garanties :
1. **Avant le premier snapshot** : `livesText = '—'`, `pelletsText = 'Pastilles : —'`, aucun overlay `Défaite` (fini le faux `❤️❤️❤️` initial).
2. **Source unique autoritaire** : vies, pastilles, positions, énergie et statut proviennent de l'état de l'hôte (`welcome`, `restart_evt`, snapshots `t: 's'`, événements fiables `pellet_evt` / `damage_evt` / `gameover_evt`).
3. **Verrou de fin de partie** : l'overlay `Victoire` / `Défaite` ne s'affiche **que** si un `gameover_evt` a été reçu pour le `roundId` courant. Un snapshot isolé portant `status: 'defeat'` ou un `gameover_evt` d'un ancien `roundId` ne déclenche jamais l'overlay.
4. **Atomicité en défaite** : à réception de `gameover_evt` (`status: 'defeat'`), `status` et `lives = 0` sont appliqués dans la même transition (`🖤🖤🖤` + `Défaite`).
5. **Reconnexion propre** : à `onPeerConnected`, l'état HUD est réinitialisé en attente d'un nouveau snapshot complet frais.

---

## 4. Déconnexion, inactivité et reprise

Trois mécanismes déclenchent la mise en pause côté hôte (`pauseSimForVrDisconnect`) :
1. **Signal explicite du client VR** : message fiable `vr_inactive` émis sur `visibilitychange` (`document.hidden`), `pagehide`, ou fermeture de la session WebXR (`xrSession` `'end'`).
2. **Perte du pair WebRTC** : callback `onPeerDisconnected` de `PeerSession`.
3. **Watchdog d'inactivité côté hôte** : si la partie est en `playing` et qu'aucun message VR (pose ou message fiable) n'est reçu depuis plus de **`2 500 ms`**, l'hôte met la simulation en pause.

**Comportement à la reprise :**
- L'hôte conserve intégralement la progression (pastilles collectées, sortie déverrouillée, vies, invincibilité, positions joueur/fantômes, énergie, état de surchauffe, `tick`).
- À la reconnexion, `welcome` renvoie ce snapshot exact ; le client VR affiche `Partie en pause` avec le bouton **« Reprendre la partie »**.
- La simulation ne redémarre qu'au clic / calibrage (`vr_ready`), sans réinitialisation.

---

## 5. Sécurité de placement BFS (`src/sim/constants.ts`, `src/sim/maze.ts`)

- Constante explicite : `MIN_GHOST_SPAWN_BFS_DISTANCE = 8`.
- `generateMaze` filtre les candidats de spawn des deux fantômes (*Traqueur* et *Timide*) sur `dist >= Math.min(MIN_GHOST_SPAWN_BFS_DISTANCE, maxDist)` depuis `playerSpawn` (distance BFS sur la grille praticable).
- Vérifié sur les graines `1..50` : distance BFS ≥ 8 pour les deux fantômes et aucun dégât subi pendant au moins `3 s` (`180` pas à 60 Hz) pour un joueur immobile après `vr_ready`.

---

## 6. Ce qui n'a pas pu être garanti

- **Coupure silencieuse sans événement navigateur/WebRTC** : en cas de gel brutal d'onglet ou perte réseau muette, l'hôte dépend du watchdog d'inactivité (`2 500 ms`). Pendant cette fenêtre maximale, la simulation continue avant de se mettre en pause.
- **Fermeture ou rechargement de l'onglet hôte mobile** : l'architecture étant 100 % P2P sans backend, l'état autoritaire vit en mémoire dans le navigateur hôte ; sa fermeture met fin à la partie (aucune persistance serveur).
- **Matériel réel non testé** : la session `immersive-vr` sur casque Meta Quest et le comportement exact de `visibilitychange` / `pagehide` / `Wake Lock` sur iOS Safari et Android Chrome n'ont pas pu être testés sur appareils physiques dans cet environnement.
- **Course réseau au rechargement d'une partie** : la validation par `roundId` protège contre les anciens paquets, mais l'absence de test automatisé WebRTC inter-onglets en navigateur réel laisse la validation de bout en bout à effectuer manuellement.
