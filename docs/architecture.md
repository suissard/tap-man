# Architecture technique — Tap-Man

## 1. Vue d'ensemble & séparation des responsabilités

L'application est **100 % statique** (aucun backend dédié) et repose sur une séparation stricte entre logique métier, réseau et rendu :

```text
src/
├── sim/        # Cœur de simulation pur, déterministe (ZÉRO Three.js, ZÉRO DOM, ZÉRO Math.random)
├── net/        # Protocole binaire/JSON typé + session P2P WebRTC double canal (Trystero)
├── mobile/     # Hôte mobile autoritaire (boucle fixe 60 Hz + rendu Canvas 2D + doigt tactile)
├── ingame/     # Vue du coureur Three.js : casque WebXR, clavier-souris, tactile (?mode=play)
└── main.ts     # Routeur par paramètres d'URL (?mode=mobile | ?mode=play)
```

Des règles ESLint dans `eslint.config.js` interdisent explicitement `Math.random` et tout import de `three` dans `src/sim/`.

---

## 2. Autorité hôte mobile vs mouvement local VR

| Responsabilité | Appareil | Justification |
| :--- | :--- | :--- |
| Boucle de simulation à pas fixe (`60 Hz`) | **Mobile (Hôte)** | Rendu 2D léger ; centralise la vérité de jeu sans serveur |
| IA des fantômes, colonnes de lumière, bonus | **Mobile (Hôte)** | Cohérence unique entre la vue 2D et la vue VR |
| Doigt géant, énergie, surchauffe (`4 s`) | **Mobile (Hôte)** | Réactivité tactile et autorité anti-désync |
| Ramassage pastilles, déblocage sortie, vies, fin de partie | **Mobile (Hôte)** | Arbitrage autoritaire des événements critiques |
| Déplacement joueur + état d'accroupissement | **Coureur (Client)** | **Zéro latence locale** (indispensable contre la cinétose) |

### Une seule logique, plusieurs moyens de contrôle

```text
appareil ──► PlayerInputFrame ──► PlayerInteractions ──► InGameApp ──► hôte (arbitre)
 (input/)      (intentions)        (règles, pur)         (envoi, affichage)
```

- **`src/ingame/input/`** traduit chaque appareil en `PlayerInputFrame` (avancer, regarder, `firePressed`, `actionPressed`, `actionHeld`…), sans rien connaître du jeu :
  - `WebXrInputAdapter` (`webxr.ts`) : casque, manettes et suivi des mains ;
  - `KeyboardMouseDevice` (`keyboardMouse.ts`) : clic gauche pour tirer, clic droit pour l'action ;
  - `TouchDevice` (`touch.ts`) : deux manches, boutons de tir, d'action et d'accroupissement ;
  - `ScreenInput` (`screen.ts`) cumule clavier-souris et tactile, et tient orientation et posture ;
  - `PlayerInput` (`playerInput.ts`) donne la main au casque pendant la session immersive, à l'écran sinon.
- **`src/ingame/PlayerInteractions.ts`** décide de l'effet des intentions : mécanisme regardé ou saisi, objet tenu, tir, munitions. Aucun autre fichier ne porte ces règles.
- **`src/ingame/controlHints.ts`** regroupe les textes qui dépendent de l'appareil.
- Le déplacement passe toujours par `stepPlayerMovement()` (`src/sim/player.ts`).

Pour ajouter un moyen de contrôle (manette de jeu, par exemple), il suffit d'écrire un `ScreenDevice` et de l'ajouter dans `PlayerInput`.

---

## 3. Réseau P2P WebRTC double canal (Trystero)

Bibliothèque retenue : **`trystero@0.27.0`** (signalisation décentralisée par relais **Nostr** publics).

- `identity: 'none'` est activé pour permettre à **deux onglets d'un même profil navigateur** (Mobile + Simulateur VR) de se découvrir et de jouer ensemble.
- `maxUsers: 2` limite chaque salle au binôme Mobile / VR.
- Serveurs STUN configurés : `stun:stun.l.google.com:19302` et `stun:stun1.l.google.com:19302`.
- Code de salle à 4 caractères issu de l'alphabet sans ambiguïté `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (converti en salon `room-<CODE>`).

### Double canal
1. **Canal fiable** (`room.makeAction<Uint8Array>('reliable')`) :
   transporte tous les événements critiques et la poignée de main (`hello`, `welcome`, `finger_evt`, `pellet_evt`, `damage_evt`, `exit_evt`, `gameover_evt`, `host_status`, `restart_evt`, `ping`, `pong`).
2. **Canal temps réel non ordonné / non fiable (30 Hz)** :
   à l'événement `onPeerJoin`, `PeerSession` récupère `room.getPeers()[peerId]?.connection` (`RTCPeerConnection`) et ouvre un `RTCDataChannel` négocié :
   ```ts
   pc.createDataChannel('tapman-realtime', {
     negotiated: true,
     id: 100,
     ordered: false,
     maxRetransmits: 0,
   });
   ```
   Si le canal direct ne s'ouvre pas sous 3 s (ou n'est pas exposé), `PeerSession` bascule proprement sur une seconde action Trystero dédiée (`realtime-fb`). Le mode actif (`DC non fiable` ou `repli Trystero`) est affiché dans le pied de page mobile.

### États de connexion et erreurs
Machine à états explicite : `idle` → `connecting_relay` → `waiting_peer` → `handshaking` → `connected` (ou `error`).
- Délai d'attente relais : **10 s** (message explicite si aucun relais Nostr public ne répond).
- Délai de recherche de l'hôte côté client : **18 s** (message explicite si le code de salle est introuvable).

---

## 4. Fréquences et structure des messages (`src/net/protocol.ts`)

- **Simulation hôte** : pas fixe `FIXED_DT = 1/60 s` (60 Hz), clamp `MAX_FRAME_DT = 0.1 s` via `FixedStepRunner`.
- **Synchronisation réseau** : `NETWORK_SYNC_HZ = 30 Hz` (`1/30 s`) dans les deux sens.
- **Version de protocole** : `PROTOCOL_VERSION = 4` (tout paquet d'une autre version ou malformé est rejeté par `decodeProtocolMessage`).
- **Encodage** : JSON compact sérialisé en UTF-8 (`Uint8Array`).

### Canal non fiable (30 Hz)
- **`VrPosePacket` (`t: 'p'`) — VR → Hôte** :
  `{ v, t: 'p', seq, x, z, y, yaw, standingHeight, crouching, epoch }`
- **`HostSnapshotPacket` (`t: 's'`) — Hôte → VR** :
  `{ v, t: 's', seq, roundId, level, tick, status, paused, poseEpoch, extras: { lights: [[x, z, remaining]], … }, player: { x, z, y, yaw, standingHeight, crouching }, finger: { phase, x, z, telegraphElapsed, overheatRemaining, energy }, ghosts: [{ id, kind, x, z, pinned, frozen, mood? }], gadgets, movedPellets: [[index, x, z]], pelletsMask, pelletsTotal, exitUnlocked, lives, invincibleRemaining, hostTimeMs }`
  - `status` vaut `'waiting' | 'ready' | 'playing' | 'victory' | 'defeat'` (détails dans `docs/demarrage-partie.md`).
  - `pelletsMask` est un **bitmask hexadécimal** compact (`1` bit par pastille).
  - Un snapshot complet étant envoyé à chaque cycle, la perte d'un paquet ne crée aucune dérive durable : le snapshot suivant resynchronise l'intégralité de l'état.
- **`SequenceGuard`** filtre les paquets dupliqués ou reçus dans le désordre (`seq <= lastSeq`) et compte les écarts estimés comme perdus.

### Canal fiable (événements critiques)
- `hello` (`role: 'vr' | 'sim'` : casque ou écran, `code`) / `welcome` (`seed`, `code`, `roundId`, `paused`, `snapshot`)
- `vr_ready` (`roundId`, `trigger: 'enter_vr' | 'calibrate' | 'manual'`)
- `vr_inactive` (`roundId`, `reason: 'hidden' | 'pagehide' | 'xr_ended'`)
- `finger_evt` (`cmd: 'down' | 'move' | 'up'`, `phase`, `x`, `z`)
- `pellet_evt` (`pelletIndex`, `collectedCount`, `totalCount`, `energy`)
- `damage_evt` (`lives`, `knockbackVx`, `knockbackVz`, `duration`, `invincibleSeconds`)
- `exit_evt`
- `gameover_evt` (`roundId`, `status: 'victory' | 'defeat'`, `lives`)
- `host_status` (`paused`, `reason?: 'background' | 'manual'`)
- `restart_evt` (`seed`, `roundId`, `snapshot`)
- `use_item` (`roundId`, `yaw`) — VR → Hôte : objet tenu (leurre, téléporteur)
- `fire` (`roundId`, origine `x/y/z`, direction `dx/dy/dz`) — VR → Hôte : tir laser, arbitré par l'hôte (munition, murs, fantôme touché)
- `interact` (`roundId`, `device: 'crank' | 'breaker' | 'keypad' | 'lever'`, `value`) — VR → Hôte : geste sur un mécanisme, arbitré par l'hôte (portée, vitesse maximale)
- `ping` / `pong` (mesure du RTT toutes les `2 s`)

---

## 5. Déterminisme

- Générateur pseudo-aléatoire **Mulberry32** (`createRng(seed)` dans `src/sim/rng.ts`).
- `generateMaze(seed)` produit un labyrinthe impair connexe (DFS itératif + ~18 % d'ouvertures de boucles tactiques), le spawn joueur, la sortie (BFS le plus éloigné), les spawns des deux fantômes et 36 pastilles de façon strictement déterministe.
- Seule la graine initiale de session côté UI (`MobileApp.ts`) utilise `crypto.getRandomValues` ; à partir de cette graine partagée, le mobile et le casque reconstruisent exactement le même labyrinthe.

### Mécanismes et murs mobiles

- `computeGadgetLayout` place manivelle, disjoncteurs, portes et murs coulissants à partir du labyrinthe seul : `maze.gadgets` est donc identique des deux côtés, sans rien transmettre. Aucune position des murs ne coupe le labyrinthe en deux.
- `applyGadgetCells(maze, état)` reporte portes et murs dans `maze.cells`, chez l'hôte comme chez le client (à chaque snapshot). Collisions, vision, chemins et laser en tiennent compte sans code particulier.
- Le code de la porte n'est jamais envoyé au casque.
- `src/ingame/gadgetInteraction.ts` (pur, testé) traduit les gestes en messages `interact` ; `src/ingame/GadgetView.ts` les affiche.

---

## 6. Protection contre la mise en arrière-plan mobile

Sur smartphone, si l'onglet mobile est masqué ou l'écran verrouillé, le navigateur fige `requestAnimationFrame`. Pour éviter une partie silencieusement gelée :
- `MobileApp` écoute `visibilitychange` et `pagehide`.
- Dès le passage en arrière-plan : pause de la simulation, relâchement forcé du doigt géant, réinitialisation de `FixedStepRunner` (évite tout saut temporel au retour), envoi de `host_status { paused: true, reason: 'background' }`.
- Au retour au premier plan : bannière d'avertissement explicite avec bouton **« Reprendre la partie »** qui envoie `host_status { paused: false }`.
- Demande silencieuse de `navigator.wakeLock.request('screen')` si le navigateur le supporte (contexte HTTPS).
- Côté client VR (`InGameApp`), un **watchdog** alerte le joueur si aucun snapshot de l'hôte n'est reçu pendant plus de **`1,6 s`**.

---

## 7. Resynchronisation de la position (`poseEpoch`)

Le client est maître de son mouvement ; l'hôte valide. `RemotePoseGate` (`src/sim/poseGate.ts`) garantit que les deux finissent toujours d'accord :

1. **Budget de distance** : il se recharge à la vitesse de marche tolérée, dans la limite de `POSE_BURST_METERS` (`3,5 m`). Une coupure ou un paquet perdu est donc rattrapé sans correction, virages compris.
2. **Correction** : après `POSE_CORRECTION_AFTER_MS` (`400 ms`) de refus continus, l'hôte incrémente `poseEpoch`. Le client recopie alors la position de l'hôte et renvoie l'époque dans ses poses ; les poses d'une ancienne époque sont ignorées.
3. L'époque voyage dans **chaque snapshot** : la perte d'un paquet est sans effet. Le téléporteur utilise le même mécanisme.

## 8. Repères VR

- Le yaw transmis est l'orientation physique du casque **plus** le décalage des rotations par paliers.
- Un pas réel déplace le joueur dans le labyrinthe, collisions comprises (`src/ingame/locomotion.ts`, voir `docs/locomotion.md`) ; le rig reste fixe en espace libre.
- La posture (taille calibrée, accroupissement) appartient au client et n'est jamais écrasée par un snapshot.
- `deriveXrPrompt` choisit l'unique message affiché dans le casque (connexion, pause, calibrage, fin de partie, bonus).

## 9. Reste à faire

- Malus (encre, glu, brouillage) : seul le type `FutureMalusKind` est déclaré dans `src/sim/types.ts`.
- Chat vocal.
