# Compte-rendu — Phase D : locomotion physique (room-scale), accroupissement réel et recentrage

**Date :** 22 décembre 2026  
**Branche :** `feat/locomotion-roomscale` (depuis `main` = `af38324`)  
**Objet :** Corriger l'annulation du déplacement physique room-scale, fonder l'accroupissement et le passage sous le doigt géant sur la hauteur réelle (avec hystérésis, confirmation temporelle, mode assis et validation honnête de calibration), et ajouter le recentrage utilisateur ainsi que la prise en compte de l'événement `XRReferenceSpace` `'reset'`.

---

## 1. Défauts corrigés

### Défaut 1 — Le room-scale était annulé (`src/vr/VrScene.ts:334-338` d'origine)
- *Cause :* la position du rig était recalculée de façon absolue à chaque frame (`rig.position = player - camPos`), compensant à 100 % chaque pas physique dans la pièce et utilisant la pose de la frame précédente (glissement perceptible en stéréo).
- *Correction :*
  - Ajout du module pur [`src/vr/locomotion.ts`](../../src/vr/locomotion.ts) intégrant le **delta** horizontal de `XRViewerPose` courante (`src/vr/input.ts`), pivoté selon `rigYawOffset` et borné à `MAX_PHYSICAL_DELTA_PER_FRAME_M = 0,25 m` (`< PLAYER_RADIUS = 0,35 m`).
  - Injection de `(physicalDeltaX, physicalDeltaZ)` dans `stepPlayerMovement` (`src/sim/player.ts`) qui réutilise **l'unique** `resolveCircleWallCollision` de `src/sim/maze.ts` (aucun second résolveur, `maze.ts` inchangé).
  - Gestion du décalage résiduel borné (`MAX_RESIDUAL_OFFSET_M = 0,12 m`), décroissant exponentiellement (`4,0 → 14,0 s⁻¹`) et ramené strictement à `0` aux limites de la zone physique (`boundsGeometry`, repli `2,0 m`).
  - Suppression de la compensation absolue dans `VrScene.updateCameraPose` : en espace libre, le rig reste immobile pendant la marche physique.
  - Soustraction du déplacement physique dans le calcul de vitesse de `ComfortVignette` (`src/vr/VrApp.ts`) pour éviter tout vignettage artificiel pendant la marche réelle.
  - Recentrage sur l'axe du couloir de départ (`computeInitialCorridorYaw`, clic stick `buttons[3]`, touche `R`, bouton `#btn-recenter`) sans déplacer `(player.x, player.z)`, et écoute de l'événement système `XRReferenceSpace` `'reset'`.

### Défaut 2 — L'accroupissement et le passage sous le doigt étaient faux dans cinq cas réels
- *Causes :* seuil binaire sans hystérésis ni confirmation temporelle (`src/sim/player.ts:13-16`), critère booléen `crouching` face au doigt (`src/sim/player.ts:110`), repli silencieux sous `0,25 m` (`src/vr/input.ts:211`), calibration acceptée dès `> 0,7 m` affichant la valeur de repli et lancée juste après `await setSession` avant la pose XR (`src/vr/VrApp.ts:595`).
- *Correction :*
  - Création du module pur [`src/sim/crouch.ts`](../../src/sim/crouch.ts) :
    1. **Hystérésis `±3 cm`** et **confirmation temporelle `80 ms`** (`computeCrouchState`) : supprime le battement à 90 Hz.
    2. **Passage sous le doigt par la hauteur réelle** (`canPassUnderFinger`, marge `5 cm` sous `FINGER_CLEARANCE_Y = 1,25 m`, soit `≤ 1,20 m`) : un joueur de `1,95 m` accroupi à `1,32 m` est ralenti (`-40 %`) mais reste bloqué par le doigt actif.
    3. **Mode assis** (`seated`, `SEATED_CROUCH_RATIO = 0,82`, plage `[0,85 ; 1,45 m]`, bouton `#btn-seated`, touche `M`, préférence locale `tapman.vr.seatedMode`).
    4. **Casque posé explicite** (`≤ 0,60 m`, `≤ 0`, `NaN`) : `WebXrInputAdapter` ne replie plus silencieusement sur `standingHeight` sous `0,25 m` ; `headsetResting = true`, `crouching = false`, badge HUD « Casque posé ».
    5. **Calibration honnête et différée** (`validateCalibrationHeight`, plage debout `[0,90 ; 2,20 m]`, avertissement si `≤ 1,25 m`, affichage exclusif de la valeur mesurée, refus hors plage et report de la calibration automatique de **2 frames XR valides** après `setSession`).

---

## 2. Mesures avant / après

| Indicateur | Avant (`main` = `af38324`) | Après (`feat/locomotion-roomscale`) | Écart |
| :--- | ---: | ---: | ---: |
| Fichiers de test | 18 | **21** | **+3** |
| Tests réussis | 86 | **109** | **+23** |
| **Global — Instructions (Stmts)** | 56,54 % (1723/3047) | **61,97 % (2120/3421)** | **+5,43 pts** |
| **Global — Branches** | 51,24 % (843/1645) | **57,65 % (1115/1934)** | **+6,41 pts** |
| **Global — Fonctions** | 62,60 % (226/361) | **68,62 % (269/392)** | **+6,02 pts** |
| **Global — Lignes** | 57,63 % (1646/2856) | **62,96 % (2025/3216)** | **+5,33 pts** |
| `src/sim` — Lignes | 91,45 % | **92,18 %** | **+0,73 pt** |
| `src/vr` — Lignes | 33,63 % | **47,73 %** | **+14,10 pts** |

Détail des modules créés ou renforcés :
- `src/sim/crouch.ts` : **98,43 % lignes** / 98,43 % stmts / 85,36 % branches / 100 % funcs
- `src/vr/input.ts` : **97,89 % lignes** / 96,58 % stmts / 88,88 % branches / 95 % funcs
- `src/vr/locomotion.ts` : **94,57 % lignes** / 92,75 % stmts / 81,25 % branches / 100 % funcs
- `src/sim/player.ts` : **83,58 % lignes** / 83,82 % stmts / 83,33 % branches / 100 % funcs

### Sortie complète `npm run test:coverage`

```text
 Test Files  21 passed (21)
      Tests  109 passed (109)

 % Coverage report from v8
-------------------|---------|----------|---------|---------|-------------------
File               | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s 
-------------------|---------|----------|---------|---------|-------------------
All files          |   61.97 |    57.65 |   68.62 |   62.96 |                   
 src               |   68.18 |     62.5 |   81.25 |   70.07 |                   
  main.ts          |       0 |        0 |       0 |       0 | 7-116             
  sessionPolicy.ts |   94.73 |     86.2 |   89.65 |   94.68 | ...62,207,266,283 
 src/mobile        |    79.8 |    61.35 |   86.74 |   81.01 |                   
  MobileApp.ts     |   75.24 |    44.06 |   78.84 |   77.31 | ...26,648-661,680 
  ...leRenderer.ts |    73.8 |    57.81 |     100 |   73.78 | ...06-210,233-263 
  ...Controller.ts |   96.22 |    88.88 |     100 |     100 | 100-102,120-129   
 src/net           |   32.94 |    50.31 |   43.07 |   34.18 |                   
  peerSession.ts   |       0 |        0 |       0 |       0 | 38-428            
  protocol.ts      |   84.32 |     80.2 |     100 |   89.16 | ...50,562,568-572 
 src/sim           |   90.77 |     81.4 |   98.46 |   92.18 |                   
  crouch.ts        |   98.43 |    85.36 |     100 |   98.43 | 109               
  engine.ts        |    82.3 |    76.92 |     100 |   84.31 | ...91-192,197-202 
  finger.ts        |   97.82 |    83.33 |     100 |   97.82 | 55                
  ghosts.ts        |   95.23 |    92.85 |     100 |   95.12 | 40-41             
  maze.ts          |   88.42 |    76.35 |     100 |      90 | ...16,319,367-382 
  pathfinding.ts   |   94.33 |    84.61 |     100 |   94.11 | 20,67,90          
  player.ts        |   83.82 |    83.33 |     100 |   83.58 | ...23-129,135-136 
  ...Validation.ts |   97.29 |    95.23 |     100 |   97.14 | 49                
  rng.ts           |    92.3 |       50 |   83.33 |   95.65 | 48                
  vision.ts        |   91.22 |    88.23 |     100 |   97.91 | 97                
 src/vr            |   46.91 |    46.46 |   53.74 |   47.73 |                   
  ...rtVignette.ts |     100 |       50 |     100 |     100 | 24                
  VrApp.ts         |       0 |        0 |       0 |       0 | 37-1174           
  VrScene.ts       |       0 |        0 |       0 |       0 | 37-478            
  XrHudOverlay.ts  |   97.95 |    76.92 |     100 |   97.95 | 39                
  comfort.ts       |   95.55 |    88.88 |     100 |     100 | 151,173-182,196   
  hudState.ts      |   94.73 |    85.48 |     100 |   98.18 | 87                
  input.ts         |   96.58 |    88.88 |      95 |   97.89 | 173,229-230,237   
  locomotion.ts    |   92.75 |    81.25 |     100 |   94.57 | ...91,212,312-314 
  xrHudModel.ts    |     100 |    93.91 |     100 |     100 | ...36-237,322,593 
-------------------|---------|----------|---------|---------|-------------------

=============================== Coverage summary ===============================
Statements   : 61.97% ( 2120/3421 )
Branches     : 57.65% ( 1115/1934 )
Functions    : 68.62% ( 269/392 )
Lines        : 62.96% ( 2025/3216 )
================================================================================
```

---

## 3. Commits sur `feat/locomotion-roomscale`

- `e11ca56` — `fix(vr): intégrer le déplacement physique room-scale sans compensation absolue`
- `0cb5c53` — `feat(vr): fonder l'accroupissement et le passage sous le doigt sur la hauteur réelle`
- `8dc23f4` — `feat(vr): ajouter le recentrage sur le couloir de départ et la gestion du reset XR`
- `1768761` — `test(vr): couvrir l'accroupissement réel, le passage sous le doigt, le room-scale et le recentrage`
- *(commit docs courant)* — `docs(vr): documenter la locomotion room-scale, l'accroupissement et le compte-rendu Phase D`

---

## 4. Ce qui ne peut pas être vérifié sans casque physique

Les tests automatisés valident les calculs purs, les collisions, les bornes et la lecture des entrées XR, mais **ne peuvent pas vérifier** :

1. **Sensation réelle de room-scale** : correspondance perceptive entre un pas physique d'un mètre dans la pièce et le défilement visuel du labyrinthe.
2. **Absence de glissement stéréo en mouvement de tête** : stabilité du décor à 72/90 Hz lors de rotations rapides de la tête grâce à la lecture directe de `XRViewerPose` de la frame courante.
3. **Cinétose et confort du vignettage** : vérification qu'un déplacement physique pur ne déclenche pas de vignettage noir, alors que la translation au joystick et le snap-turn restent confortables.
4. **Confort du décalage résiduel contre un mur et aux limites Guardian** : naturel du rappel lorsque l'on s'avance physiquement dans un mur ou près de la bordure de la zone de jeu.
5. **Ergonomie du mode assis et déclenchement matériel de l'événement Guardian `'reset'`** : comportement réel de la hauteur mesurée sur chaise, et absence de téléportation lors d'un recentrage système Meta Quest (appui long bouton Oculus/Meta).

---

## 5. Procédure de test sur Meta Quest

1. **Préparation** : servir l'application en HTTPS, ouvrir sur **Meta Quest Browser** (zone Guardian `local-floor` / `bounded-floor` définie) et appairer un smartphone hôte.
2. **Calibration initiale** : rester debout naturellement puis cliquer sur **Entrer en VR**. Vérifier qu'aucun message de calibration ne s'affiche avant la stabilisation de la pose XR, puis que la taille affichée correspond à votre vraie taille (pas une valeur de repli).
3. **Marche physique room-scale** : sans toucher aux joysticks, faire 2 pas (~1,5 m) dans un couloir dégagé. Confirmer que le joueur avance réellement dans le labyrinthe (visible sur la carte mobile) et que le vignettage de confort reste à `0`.
4. **Collision murale physique** : marcher lentement vers un mur latéral puis longer le mur. Confirmer l'absence de traversée, la fluidité du glissement le long du mur et l'absence de saccade brutale.
5. **Recentrage manuel et système** :
   - Tourner la tête de 90°, puis cliquer sur le stick (`buttons[3]`) : vérifier que le regard se réaligne dans l'axe du couloir de départ sans téléporter le joueur sur la carte mobile.
   - Effectuer un recentrage système Meta (appui long bouton Meta) : vérifier qu'il ne déclenche aucun saut de position dans le labyrinthe.
6. **Accroupissement réel et doigt géant** :
   - Faire poser le doigt actif par le joueur mobile. S'accroupir à mi-hauteur (> 1,20 m) : vérifier l'apparition de la teinte cyan si sous le seuil personnel mais le **blocage** face au doigt. Descendre sous `1,20 m` : vérifier le passage sous le doigt.
   - Rester près du seuil pendant quelques secondes : confirmer l'absence de clignotement de la teinte cyan.
7. **Casque posé et mode assis** :
   - Poser le casque sur une table basse (0,3–0,6 m) : vérifier que l'état affiché est « Casque posé » (et non « Accroupi ») et qu'une calibration déclenchée est refusée avec la valeur mesurée.
   - Basculer en mode assis (`#btn-seated` hors XR avant d'entrer) et recalibrer : vérifier qu'une posture assise normale ou légèrement affaissée ne déclenche pas l'état accroupi, et qu'un penchement net vers le bas l'active.
