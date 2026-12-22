# Locomotion physique (room-scale), accroupissement et recentrage

Ce document décrit le fonctionnement exact des mécaniques de déplacement room-scale, de recentrage et d'accroupissement en WebXR (`immersive-vr`) et dans le simulateur bureau (`?mode=sim`).

---

## 1. Intégration du pas physique room-scale

### Problème corrigé
Auparavant, `VrScene.updateCameraPose` compensait absolument la position locale de la caméra (`rig.position = player - camPos`), ce qui annulait à 100 % tout déplacement physique dans la pièce et introduisait un décalage d'une frame en stéréo (lecture de la pose précédente).

### Chaîne de traitement actuelle
1. **Pose de la frame courante (`src/vr/input.ts`)** : `WebXrInputAdapter.sample` lit directement `xrFrame.getViewerPose(refSpace)` (et non plus uniquement `renderer.xr.getCamera()`), afin de récupérer `camLocalX`, `camLocalZ`, `headHeight` et `headLocalYaw` de la frame courante. Si `viewerPose` est `null`, un repli propre est effectué sur `xr.getCamera()` avec `hasValidXrPose = false`.
2. **Delta dans le repère du rig (`src/vr/locomotion.ts`)** : `computeRoomScaleDelta(state, camLocalX, camLocalZ)` calcule le déplacement horizontal entre la frame précédente et la frame courante (`localDelta = camLocal - prevCamLocal`), puis le pivote dans le repère monde via `rotateLocalToWorld(localDx, localDz, rigYawOffset)`.
   - À la toute première frame (ou juste après une réinitialisation), la référence `prevCamLocal` est simplement initialisée avec un delta nul (`worldDx = 0`, `worldDz = 0`).
3. **Clamp de sécurité par frame (`MAX_PHYSICAL_DELTA_PER_FRAME_M`)** : le delta monde est borné à **`0,25 m`** par frame (strictement inférieur à `PLAYER_RADIUS = 0,35 m`). Toute valeur non finie est rejetée à `{ x: 0, z: 0 }`. Ce plafond empêche un saut de tracking ou un recentrage système non annoncé de téléporter le joueur à travers un mur.
4. **Résolveur de collision unique (`src/sim/player.ts` + `src/sim/maze.ts`)** : le delta `(physicalDeltaX, physicalDeltaZ)` est transmis à `stepPlayerMovement`, borné à nouveau par `MAX_PHYSICAL_DELTA_PER_FRAME_M`, additionné au déplacement joystick, puis résolu par l'unique fonction existante `resolveCircleWallCollision` (aucun second résolveur n'est créé).
5. **Positionnement du rig (`src/vr/VrScene.ts`)** : en mode XR, `rig.rotation.y = rigYawOffset` et `rig.position.set(rigX, 0, rigZ)` sont fournis directement par `updateRoomScaleRig`. En espace libre (aucune collision ni décalage résiduel), `rig` reste **immobile** pendant que le joueur marche physiquement.
6. **Confort anti-cinétose (`src/vr/VrApp.ts`)** : le déplacement physique réel `(appliedPhysDx, appliedPhysDz)` est soustrait du calcul de vitesse horizontale transmis à `ComfortVignette`, afin que marcher réellement dans sa pièce ne déclenche pas de vignettage artificiel.

---

## 2. Décalage résiduel et limites de la zone physique

Lorsqu'un pas physique rencontre un mur ou le doigt géant actif, la position simulée `playerAfter` est bloquée alors que la tête physique continue momentanément. Pour éviter un recalage brutal du monde tout en empêchant de passer la caméra dans un mur, `updateRoomScaleRig` maintient un **décalage résiduel** `(residualX, residualZ)` :

### Formules
- **Accumulation (uniquement si `!wasClamped` et `|physDelta| > 1e-6`)** :
  ```text
  rawUnmet = (playerBefore + joystickDelta + physDelta) - playerAfter
  unmet    = rawUnmet borné à la norme |physDelta|
  residual += unmet
  ```
  Borner `unmet` à `|physDelta|` empêche la poussée continue du joystick contre un mur de gonfler le résiduel.
- **Progression vers les limites de la zone physique (`computeBoundaryProgress`)** :
  ```text
  softRadius       = playAreaRadius * PLAY_AREA_SOFT_RATIO   // 0,65 * R
  boundaryProgress = clamp((hypot(camLocalX, camLocalZ) - softRadius) / (playAreaRadius - softRadius), 0, 1)
  ```
  Le rayon `playAreaRadius` est calculé depuis `XRBoundedReferenceSpace.boundsGeometry` (distance minimale de l'origine aux segments du polygone, bornée dans `[0,80 m ; 5,00 m]`), avec repli par défaut à **`DEFAULT_PLAY_AREA_RADIUS_M = 2,00 m`**.
- **Décroissance exponentielle et plafond dynamique** :
  ```text
  decayRate    = 4,0 + boundaryProgress * (14,0 - 4,0)       // s⁻¹
  residual    *= exp(-decayRate * dt)
  effectiveMax = MAX_RESIDUAL_OFFSET_M * (1 - boundaryProgress) // 0,12 m -> 0,00 m
  ```
  Si `|residual| > effectiveMax`, le vecteur est ramené à `effectiveMax`. Si `effectiveMax <= 1e-4` ou `|residual| < 1e-4`, il est remis strictement à `0`.
- **Pose finale du rig** :
  ```text
  camRot = rotateLocalToWorld(camLocalX, camLocalZ, rigYawOffset)
  rigPos = playerAfter + residual - camRot
  ```

| Constante | Valeur | Rôle |
| :--- | ---: | :--- |
| `MAX_PHYSICAL_DELTA_PER_FRAME_M` | `0,25 m` | Clamp par frame (`< PLAYER_RADIUS = 0,35 m`) |
| `MAX_RESIDUAL_OFFSET_M` | `0,12 m` | Résiduel max (`< PLAYER_RADIUS - CAMERA_NEAR = 0,27 m`) |
| `DEFAULT_PLAY_AREA_RADIUS_M` | `2,00 m` | Rayon de zone physique par défaut |
| `MIN_PLAY_AREA_RADIUS_M` / `MAX_PLAY_AREA_RADIUS_M` | `0,80 m` / `5,00 m` | Bornes de sécurité sur `boundsGeometry` |
| `PLAY_AREA_SOFT_RATIO` | `0,65` | Début du rappel renforcé vers les limites |
| `RESIDUAL_BASE_DECAY_RATE` | `4,0 s⁻¹` | Décroissance au centre de la pièce |
| `RESIDUAL_BOUNDARY_DECAY_RATE` | `14,0 s⁻¹` | Décroissance à la limite de la zone physique |

---

## 3. Recentrage et gestion du `reset` système XR

### Commandes utilisateur
- **Casque WebXR** : clic sur le thumbstick (`gp.buttons[3]`, front montant — les boutons `buttons[1]`/`[4]`/`[5]` restent dédiés au réglage de confort).
- **Simulateur bureau (`?mode=sim`)** : touche `R` (`KeyR`).
- **Barre DOM** : bouton `#btn-recenter` (« Recentrer »).

### Comportement
- À l'initialisation d'une manche (`initWorldFromSnapshot`), `computeInitialCorridorYaw(maze)` inspecte les quatre directions cardinales depuis `maze.playerSpawn` (priorité : Nord `0`, Est `-π/2`, Ouest `+π/2`, Sud `π`) et retient l'axe du couloir de départ le plus ouvert.
- Le recentrage applique :
  ```text
  rigYawOffset = normalizeAngle(initialCorridorYaw - headLocalYaw)
  ```
  et remet `(residualX, residualZ)` à `(0, 0)` sans modifier `prevCamLocal` ni déplacer `(player.x, player.z)` dans le labyrinthe.
- En mode simulateur, `SimInputAdapter.setYaw(initialCorridorYaw)` réaligne le regard horizontal et remet le pitch à `0`.

### Remise à zéro système (`XRReferenceSpace` `'reset'`)
`VrApp` s'abonne à l'événement `'reset'` de l'`XRReferenceSpace` actif (ex. recentrage Guardian). Le gestionnaire appelle `resetRoomScaleReference(this.roomScale)` et recalcule `playAreaRadius` depuis `boundsGeometry`. La frame suivante réinitialise `prevCamLocal` avec un delta nul (`0 m`) : aucun saut de référence système ne peut être interprété comme un déplacement physique.

---

## 4. Accroupissement fondé sur la hauteur réelle (`src/sim/crouch.ts`)

### Seuils, hystérésis et confirmation temporelle
| Paramètre | Constante | Valeur |
| :--- | :--- | ---: |
| Seuil nominal debout | `CROUCH_HEIGHT_RATIO` | `0,70 × standingHeight` |
| Demi-bande d'hystérésis | `CROUCH_HYSTERESIS_M` | `±0,03 m` (`±3 cm`) |
| Confirmation temporelle | `CROUCH_CONFIRMATION_MS` | `80 ms` |
| Hauteur de passage doigt | `FINGER_CLEARANCE_Y` | `1,25 m` |
| Marge de sécurité doigt | `FINGER_PASS_SAFETY_MARGIN_M` | `0,05 m` (`5 cm`) ⇒ passage si **`≤ 1,20 m`** |
| Plage tête debout plausible | `MIN_PLAUSIBLE_HEAD_HEIGHT_M` – `MAX_PLAUSIBLE_HEAD_HEIGHT_M` | `0,90 m` – `2,20 m` |
| Détection casque posé | `HEADSET_RESTING_MAX_HEIGHT_M` | `≤ 0,60 m` (ou `NaN` / `≤ 0`) |

- **Entrée en accroupissement** (depuis debout) : `headHeight <= threshold - 0,03 m` maintenu pendant au moins `80 ms`.
- **Sortie d'accroupissement** (depuis accroupi) : `headHeight >= threshold + 0,03 m` maintenu pendant au moins `80 ms`.
- Toute interruption avant `80 ms` remet le compteur de confirmation à `0` sans basculer l'état.
- L'appel sans `previous` ni `dtMs` reste stateless pour la validation autoritaire côté hôte (`src/sim/poseValidation.ts`).

### Passage sous le doigt géant
`stepPlayerMovement` ne décide plus du passage avec le booléen `crouching`, mais avec **`canPassUnderFinger(input.headHeight)`** :
- `headHeight <= 1,20 m` ⇒ le joueur passe sous le doigt actif.
- `headHeight = 1,25 m` ou `1,26 m` ⇒ **bloqué** (marge de sécurité de `5 cm`).
- Un joueur de `1,95 m` accroupi à `1,32 m` subit bien le ralentissement `-40 %` (`crouching === true`), mais reste bloqué par le doigt tant que sa tête n'est pas descendue à `≤ 1,20 m`.

### Casque posé et suppression du seuil magique `0,25 m`
`WebXrInputAdapter` expose désormais la **hauteur réelle mesurée** (plus de repli silencieux vers `standingHeight` sous `0,25 m`). Lorsque `headHeight <= 0,60 m` (table basse, sol), `<= 0` ou non fini, `headsetResting` vaut `true`, `computeCrouchState` retourne `crouching: false` et le badge HUD affiche explicitement **« Casque posé »**.

### Validation et report de la calibration
- Après `await renderer.xr.setSession(xrSession)`, la calibration automatique n'est **plus** exécutée immédiatement : elle est différée jusqu'à réception d'au moins **2 frames XR valides** (`hasValidXrPose === true`).
- `validateCalibrationHeight` valide la mesure :
  - Casque posé ou invalide (`≤ 0,60 m` / `NaN`) → **refusé** avec message affichant la valeur mesurée.
  - Hors plage debout (`< 0,90 m` ou `> 2,20 m`) → **refusé** avec la valeur **mesurée** (jamais la valeur de repli `1,65 m`).
  - Mesure basse plausible (`0,90 m – 1,25 m`) → acceptée avec **avertissement** invitant à vérifier que le joueur est bien debout ou à activer le mode assis.
  - Mode simulateur hors XR → indique explicitement que la référence est conservée et **non mesurée**.

### Mode assis (`seated`)
- Accessible via le bouton `#btn-seated` (« Mode : Debout » / « Mode : Assis ») et la touche `M` (`KeyM`) en simulateur.
- Préférence strictement locale persistée dans `localStorage` sous la clé `tapman.vr.seatedMode` (jamais dans la seed ni dans le protocole réseau).
- Plage assise plausible : `[0,85 m ; 1,45 m]` (`DEFAULT_SEATED_HEIGHT_M = 1,20 m`).
- Seuil d'accroupissement assis : `seatedRef × SEATED_CROUCH_RATIO` (`0,82`). Sans `seatedHeight` explicite, la référence est dérivée de `standingHeight` (bornée si `≤ 1,45 m`, sinon `clamp(standingHeight × 0,73, 0,85, 1,45)`).
