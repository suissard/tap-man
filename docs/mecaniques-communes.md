# Mécaniques communes — Carte de référence (Phase A)

Ce document recense la **source de vérité unique** pour chaque mécanique partagée entre l'hôte mobile, le client VR (WebXR ou simulateur bureau `?mode=play`) et la simulation pure (`src/sim/`). Il sert de référence pour les phases ultérieures de refonte.

---

## 1. Tableau de correspondance

| Mécanique | Module source unique | Consommateurs (hôte mobile / client VR / simulation) | Statut |
| :--- | :--- | :--- | :--- |
| **Collisions et murs** | `src/sim/maze.ts` (`isWallAtCell`, `isWallAtWorld`, `clampToPlayableArea`, `resolveCircleWallCollision`) | Hôte mobile (`MobileRenderer.ts`, `MobileApp.ts` via `viewTransform.ts` et `engine.ts`), client VR (`InGameScene.ts`, `InGameApp.ts` via `stepPlayerMovement`), simulation (`player.ts`, `ghosts.ts`, `poseValidation.ts`, `vision.ts`) | **Déjà partagée** (encadrée Phase A par `clampToPlayableArea` dans `resolveCircleWallCollision` pour corriger les positions hors carte) |
| **Grille et conversions (monde↔grille, écran↔monde)** | `src/sim/maze.ts` (`gridToWorld`, `worldToGrid`, `cellIndex`) et `src/mobile/viewTransform.ts` (`computeViewTransform`, `worldToScreen`, `screenToWorld`, `screenToWalkableWorld`) | Monde↔grille : hôte mobile (`MobileRenderer.ts`), client VR (`InGameScene.ts`), simulation (`engine.ts`, `ghosts.ts`, `pathfinding.ts`, `poseValidation.ts`). Écran↔monde : hôte mobile (`MobileRenderer.ts`, `MobileApp.ts`) | **Monde↔grille déjà partagée** ; **Écran↔monde factorisée Phase A** (module pur sans DOM, rejet des taps sur murs et letterbox) |
| **Vision et cône** | `src/sim/vision.ts` (`normalizeAngle`, `getForwardVector`, `getRightVector`, `hasLineOfSight`, `isPointInVisionCone`, `computeVisionConePolygon`) | Hôte mobile (`MobileRenderer.ts`), client VR (`src/ingame/input/`), simulation (`player.ts`, `ghosts.ts`, `poseValidation.ts`) | **Déjà partagée** |
| **Accroupissement** | `src/sim/player.ts` (`computeCrouchState`) | Client VR (via `stepPlayerMovement`), simulation (`player.ts`, `poseValidation.ts` / `applyRemotePlayerPose`) | **Déjà partagée**, désormais **imposée côté hôte** (Phase A : recalcul systématique à partir de `y` et `standingHeight` clampé, sans recopier le booléen client) |
| **Mouvement du joueur et validation autoritaire de pose** | `src/sim/player.ts` (`stepPlayerMovement`, `stepPlayerKnockback`) et `src/sim/poseValidation.ts` (`acceptRemotePose`, `segmentCrossesWall`, `clampToPlayableArea`) | Client VR (`InGameApp.ts` : intégration zéro latence via `stepPlayerMovement`), hôte mobile (`MobileApp.ts` → `engine.ts` : `applyRemotePlayerPose` via `acceptRemotePose`), simulation (`engine.ts` : `stepPlayerKnockback` sans `localInput`) | **Factorisée Phase A** (validation complète côté hôte + extraction unique de `stepPlayerKnockback` pour supprimer le recul dupliqué dans `engine.ts`) |
| **Doigt géant** | `src/sim/finger.ts` (`createInitialFingerState`, `applyFingerCommand`, `stepFingerAndEnergy`, `rechargeEnergyFromPellet`) + `src/sim/player.ts` (`resolveCircleFingerCollision`, `isFingerBlockedByPlayer`) + `src/sim/ghosts.ts` (`crushGhostsUnderFinger`) | Hôte mobile (`MobileApp.ts` → `engine.ts:handleFingerCommand` avec garde `isWallAtCell`), simulation (`engine.ts`, `ghosts.ts`, `player.ts`), client VR (rendu à partir du snapshot autoritaire `s` dans `InGameScene.ts`) | **Déjà partagée** (durcie Phase A : rejet des appuis/déplacements `down`/`move` dans les cellules mur côté `MobileRenderer` et `handleFingerCommand`) |
| **Fusil laser** | `src/sim/laser.ts` (`castLaser`, `constrainLaserOrigin`, `fireLaser`) ; réglages dans `src/sim/constants.ts` (`AMMO_PER_PELLET`, `LASER_*`) | Hôte mobile (`MobileApp.ts` : arbitre le message `fire`, décompte la munition, immobilise), client VR (`InGameApp.ts` : mire et éclair immédiats, `aim.ts`, `LaserGun.ts`) | **Partagée** : même calcul d'impact des deux côtés, seul le résultat de l'hôte compte |
| **Mécanismes, pannes et prise unifiée VR** | `src/sim/gadgets.ts` (règles), `src/sim/gadgetLayout.ts` (placement, `applyGadgetCells`), `src/sim/noise.ts` (bruits), `src/ingame/handTracking.ts` (pincement/poing WebXR), `src/ingame/gadgetInteraction.ts` (`GadgetInteraction`, `isHandGrabbing`, `dispatchGrabUseAction`) | Hôte mobile (`MobileApp.ts` : arbitre `interact`, `LockScreen.ts`, `WallSlideGesture.ts`, `gadgetPainter.ts`), client VR (`input.ts`, `XrHands.ts`, `GadgetView.ts`, `InGameApp.ts`) | **Partagée & unifiée** : placement déduit de la graine, état porté par le snapshot ; `squeeze` manette et poing en suivi des mains alimentent la même prise (`HandPose.grip`/`grab`, `GadgetInteraction`, `dispatchGrabUseAction`) |
| **Gestes tactiles** | `src/mobile/PointerGestureController.ts` (`PointerGestureController`, `DEFAULT_STALE_POINTER_TIMEOUT_MS`) | Hôte mobile (`MobileApp.ts` via `resetGestureState()` et callbacks `onFingerDown` / `onFingerMove` / `onFingerUp` / `onFingerCancel`), tests (`tests/pointerGesture.test.ts`, `tests/mobileAppGestures.test.ts`) | **Factorisée Phase B** (sans DOM hors événements ; gère `lostpointercapture`, `pointercancel`, garde-fou 10 s avec `console.warn` unique et `releasePointerCapture` sur tous les chemins de sortie) |
| **Réglages de partie (`Tuning`)** | `src/sim/tuning.ts` (`Tuning`, `GhostSpeedTuning`, `DEFAULT_TUNING`, `sanitizeTuning`, `isValidTuning`, `getSimTuning`, `scaleSpeedByRatio`, `loadTuning`, `saveTuning`, `TUNING_STORAGE_KEY = 'tapman.tuning.v1'`) | Hôte mobile (`MobileApp.ts`, `TuningPanel.ts`, `hostPersistence.ts`), simulation (`engine.ts`, `finger.ts`, `extras.ts`, `player.ts`, `poseValidation.ts`, `poseGate.ts`, `ghosts.ts`), réseau (`protocol.ts` : champ `tuning` du snapshot `HostSnapshotPacket`), client VR (`InGameApp.ts`, `hudState.ts`, `xrHudModel.ts`, `InGameScene.ts`) | **Ajoutée** : `DEFAULT_TUNING` dérivé des constantes de `src/sim/constants.ts`, porté par `SimState.tuning`, persisté côté hôte seul et transmis de façon autoritaire dans le snapshot |
| **HUD (réducteur d'état)** | `src/ingame/hudState.ts` (`createInitialVrHudState`, `applyAuthoritativeWelcome`, `applySnapshotUpdate`, `applyDamageEvent`, `applyPelletEvent`, `applyGameOverEvent`, `deriveVrHudView`) | Client VR (`InGameApp.ts`) et tests unitaires (`tests/startup.test.ts`, `tests/tuning.test.ts`) | **Déjà partagée** (source unique pour le HUD et les overlays VR ; borne désormais les vies d'après `snapshot.tuning.lives`) |
| **Protocole réseau** | `src/net/protocol.ts` (types nommés, constantes de bornes `MAX_PROTOCOL_*`, fabriques `createWelcomeMessage`, `createRestartEvent`, `createPelletEvent`, `createDamageEvent`, `createFingerEvent`, `createHostStatus`, `createGameOverEvent`, `createExitEvent`, `buildHostSnapshot`, `applyHostSnapshot`, `encodeProtocolMessage`, `decodeProtocolMessage`, `SequenceGuard`, `RETIRED_HOST_EVENT_TYPES`) | Hôte mobile (`MobileApp.ts`), client VR (`InGameApp.ts`), transport (`src/net/peerSession.ts`), tests (`tests/protocol.test.ts`, `tests/protocolContract.test.ts`, `tests/helloAuth.test.ts`, `tests/peerSessionHardening.test.ts`) | **Factorisée Phase A & durcie Phase E** (fabriques typées + bornes sémantiques + authentification `hello` + rattachement au pair actif + garde `disposed` + contre-pression 64 Ko + timeout de reconnexion 30 s) |

---

## 2. Architecture d'autorité sur le joueur

- **Client VR (`src/ingame/InGameApp.ts`)** : reste maître de son intégration locale à zéro latence via `stepPlayerMovement` (déplacement, collisions locales murs/doigt, calcul de l'accroupissement). Il transmet ses poses sur le canal non fiable à 30 Hz (`t: 'p'`).
- **Hôte mobile (`src/mobile/MobileApp.ts` → `src/sim/engine.ts`)** :
  - Valide chaque pose entrante par `acceptRemotePose` dans cet ordre strict :
    1. Rejet des coordonnées non finies (`NaN`, `±Infinity`) ou `dtSeconds < 0`.
    2. Clamp dans la zone jouable (`clampToPlayableArea`, exception explicite si une cellule de sortie praticable se trouve sur une bordure).
    3. Plafond de distance fourni par `RemotePoseGate` (vitesse de marche × `1.5`, avec rattrapage limité à `3,5 m` après une coupure ; voir `docs/architecture.md` §7).
    4. Balayage anti-téléportation `segmentCrossesWall` (pas de `PLAYER_RADIUS * 0.5 = 0,175 m` s'appuyant sur `isWallAtWorld`) suivi de `resolveCircleWallCollision`.
    5. Recalcul serveur de `crouching` par `computeCrouchState(clampedY, clampedStandingHeight)` avec `y ∈ [0.2, 2.6]` et `standingHeight ∈ [0.8, 2.4]`.
  - En cas de refus, conserve la dernière position valide ; après `400 ms` de refus continus, impose sa position au client via `poseEpoch`.
  - Fait avancer la minuterie d'invincibilité et le recul post-impact via `stepPlayerKnockback` (source unique partagée avec `stepPlayerMovement`), sans dupliquer l'intégration de déplacement joueur.

---

## 3. Décision sur le trafic mort (`finger_evt` et `exit_evt`)

**Constat :** l'hôte émettait `finger_evt` et `exit_evt` sur le canal fiable (`MobileApp.ts`), mais `InGameApp.ts` ne les traitait pas (`handleReliableMessage` ne gère que `welcome`, `restart_evt`, `pellet_evt`, `damage_evt`, `host_status`, `gameover_evt`).

**Option retenue : supprimer l'émission côté hôte** (et conserver les types, fabriques et décodeurs dans `src/net/protocol.ts` pour la compatibilité filaire et la couverture des tests protocole existants).

**Justification :**
- Le snapshot autoritaire `HostSnapshotPacket` (`t: 's'`) transporte déjà l'état complet et idempotent du doigt (`phase`, `x`, `z`, `telegraphElapsed`, `overheatRemaining`, `energy`) et de la sortie (`exitUnlocked`) à 30 Hz.
- `MobileApp.ts` déclenche déjà un envoi immédiat (`sendSnapshotNow()`) lors de `pointerdown`, `pointerup`, et désormais lors de `exit_unlocked`.
- `finger_evt` ne contient ni `telegraphElapsed`, ni `overheatRemaining`, ni `energy` : l'appliquer côté client VR risquerait d'introduire des états transitoires incohérents avec le snapshot pour un gain nul.
- La liste `RETIRED_HOST_EVENT_TYPES = ['finger_evt', 'exit_evt'] as const` dans `src/net/protocol.ts` documente explicitement ce retrait, et `tests/protocolContract.test.ts` garantit automatiquement qu'aucun message émis par `MobileApp.ts` n'est silencieusement ignoré par `InGameApp.ts`.

---

## 4. Règles de garde pour les phases suivantes

1. Ne jamais créer un second résolveur de collision : `resolveCircleWallCollision` reste l'unique implémentation.
2. Ne jamais construire un message protocole à la main dans `MobileApp.ts` : passer exclusivement par les fabriques de `src/net/protocol.ts`.
3. Ne jamais recopier un booléen de posture ou une position brute issue du client VR côté hôte : passer par `acceptRemotePose`.
4. Tout nouveau type de message émis par `MobileApp.ts` doit être géré dans `InGameApp.ts` (vérifié par `tests/protocolContract.test.ts`).
5. Tout paquet reçu par `decodeProtocolMessage` doit respecter les bornes `MAX_PROTOCOL_*` (ex. `MAX_PROTOCOL_GHOSTS = 16`, `MAX_PROTOCOL_PELLETS = 4096`, `pelletsMask.length <= ceil(pelletsTotal / 4)`, `pelletIndex` entier dans `[0, totalCount)`, `seq` entier dans `[0, MAX_PROTOCOL_SEQ]`, `|yaw| <= 2π`). Tout paquet hors bornes est rejeté (`null`) sans lever.
6. Côté hôte, `hello` exige `code === roomCode`, `role ∈ {'vr', 'sim'}`, et l'absence d'un autre pair actif ; `PeerSession` ignore tout message ou `onPeerJoin` étranger au pair actif, bloque les callbacks après `leave()`, applique une contre-pression à 64 Ko sur `RTCDataChannel`, et réarme un timeout de reconnexion de 30 s sur `waiting_peer`.
7. `scripts/check-bundle-split.mjs` doit passer après chaque build (`InGameApp` / `three.js` absents du chemin critique mobile).
8. Les réglages d'équilibrage ne passent **jamais** par une variable globale mutable : ils sont portés par `SimState.tuning` (initialisé par `createSimState`), transmis dans le champ `tuning` du snapshot `HostSnapshotPacket`, et consommés côté simulation et VR sans jamais relire directement `MAX_LIVES`, `FINGER_RADIUS`, `PLAYER_WALK_SPEED` ou les vitesses de fantômes de `constants.ts` pour la logique de partie.
