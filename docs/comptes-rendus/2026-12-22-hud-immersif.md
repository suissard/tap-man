# Compte-rendu — Phase C : HUD immersif et confort anti-cinétose

**Date :** 22 décembre 2026  
**Branche :** `feat/hud-immersif` (depuis `main` = `8a24c23`)  
**Objet :** Porter l'information essentielle (vies, pastilles, statut, alerte doigt hors champ, réseau, réglage de confort) et le vignettage anti-cinétose directement dans la scène WebXR `immersive-vr`, sans `dom-overlay`, avec tests automatisés sans WebGL.

---

## 1. Défauts corrigés

1. **Absence totale de HUD en session `immersive-vr` (`src/vr/VrApp.ts:331-332` d'origine)** : la session n'utilisant pas `dom-overlay`, tout le DOM 2D était invisible dans le casque.
   - *Correction :* ajout de [`src/vr/xrHudModel.ts`](../../src/vr/xrHudModel.ts) et [`src/vr/XrHudOverlay.ts`](../../src/vr/XrHudOverlay.ts) (panneau 3D ancré au `rig`, `CanvasTexture` `800×314`, `depthTest: false`, `depthWrite: false`, `toneMapped: false`, `renderOrder: 1000`, suivi tête lissé, hauteur de glyphes `3,23 cm` = `1,16°` et `2,82 cm` = `1,01°` à `1,6 m`).
   - Le DOM reste actif hors XR et est masqué pendant la session via `.vr-shell.xr-active` ([`src/style.css`](../../src/style.css)).
2. **Réécriture HUD à chaque frame (`src/vr/VrApp.ts:691` d'origine)** : ~900 écritures/s.
   - *Correction :* `computeXrHudSignature` empêche tout redessin canvas lorsque les données n'ont pas changé ; `lastDomHudSignature` applique le même filtrage côté DOM.
3. **Absence de vignettage de confort et de snap-turn (`src/style.css:440-454` d'origine)** : seul un `box-shadow` CSS existait pour `crouching` et `damaged`, invisible en XR.
   - *Correction :* module pur [`src/vr/comfort.ts`](../../src/vr/comfort.ts) (`computeVignetteOpacity`), quad stéréo noir neutre [`src/vr/ComfortVignette.ts`](../../src/vr/ComfortVignette.ts) (`renderOrder: 900`), snap-turn `±30°` sur la manette droite dans [`src/vr/input.ts`](../../src/vr/input.ts), et retour d'état séparé `statusTintMesh` (`renderOrder: 950`) dans [`src/vr/VrScene.ts`](../../src/vr/VrScene.ts) pour distinguer `crouching` (cyan) et `damaged` (rouge pulsé) du confort.
4. **Absence d'alerte lorsqu'un doigt géant est actif hors du champ de vision** :
   - *Correction :* `computeFingerAlert` (seuil `35°`, quantification `15°`, projection au bord pour l'arrière, états `telegraph_early` / `telegraph_imminent` / `active`) affichée directement dans le HUD 3D.
5. **Réglage de confort non accessible en casque** :
   - *Correction :* cyclage `off → low → medium → high` via `A/B/X/Y` ou `Grip` en WebXR, `V` en simulateur bureau, et bouton `#btn-comfort` en DOM, persisté dans `localStorage` (`tapman.vr.comfortLevel`), strictement isolé de la seed et du protocole réseau.

---

## 2. Mesures avant / après

| Indicateur | Avant (`main` = `8a24c23`) | Après (`feat/hud-immersif`) | Écart |
| :--- | ---: | ---: | ---: |
| Fichiers de test | 15 | **18** | **+3** |
| Tests réussis | 64 | **86** | **+22** |
| **Global — Instructions (Stmts)** | 53,42 % (1349/2525) | **56,54 % (1723/3047)** | **+3,12 pts** |
| **Global — Branches** | 49,09 % (681/1387) | **51,24 % (843/1645)** | **+2,15 pts** |
| **Global — Fonctions** | 59,50 % (191/321) | **62,60 % (226/361)** | **+3,10 pts** |
| **Global — Lignes** | 54,45 % (1277/2345) | **57,63 % (1646/2856)** | **+3,18 pts** |
| `src/vr` — Lignes | 5,57 % | **33,63 %** | **+28,06 pts** |

Détail par fichier dans `src/vr/` (après Phase C) :
- `comfort.ts` : **100 % lignes** / 95,55 % stmts / 88,88 % branches / 100 % funcs
- `xrHudModel.ts` : **100 % lignes** / 100 % stmts / 93,91 % branches / 100 % funcs
- `ComfortVignette.ts` : **100 % lignes** / 100 % stmts / 50 % branches / 100 % funcs
- `XrHudOverlay.ts` : **97,95 % lignes** / 97,95 % stmts / 76,92 % branches / 100 % funcs
- `hudState.ts` : **98,18 % lignes** / 94,73 % stmts / 85,48 % branches / 100 % funcs

### Sortie complète `npm run test:coverage`

```text
 Test Files  18 passed (18)
      Tests  86 passed (86)

 % Coverage report from v8
-------------------|---------|----------|---------|---------|-------------------
File               | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s 
-------------------|---------|----------|---------|---------|-------------------
All files          |   56.54 |    51.24 |    62.6 |   57.63 |                   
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
 src/sim           |   89.95 |    80.28 |   98.24 |   91.45 |                   
  engine.ts        |    82.3 |    76.92 |     100 |   84.31 | ...91-192,197-202 
  finger.ts        |   97.82 |    83.33 |     100 |   97.82 | 55                
  ghosts.ts        |   95.23 |    92.85 |     100 |   95.12 | 40-41             
  maze.ts          |   88.42 |    76.35 |     100 |      90 | ...16,319,367-382 
  pathfinding.ts   |   94.33 |    84.61 |     100 |   94.11 | 20,67,90          
  player.ts        |   81.96 |    81.81 |     100 |   81.66 | ...09-115,121-122 
  ...Validation.ts |   97.29 |    95.23 |     100 |   97.14 | 49                
  rng.ts           |   92.3 |       50 |   83.33 |   95.65 | 48                
  vision.ts        |   92.98 |    88.23 |     100 |     100 | 40,72             
 src/vr            |   32.41 |    31.14 |   35.48 |   33.63 |                   
  ...rtVignette.ts |     100 |       50 |     100 |     100 | 24                
  VrApp.ts         |       0 |        0 |       0 |       0 | 31-930            
  VrScene.ts       |       0 |        0 |       0 |       0 | 37-478            
  XrHudOverlay.ts  |   97.95 |    76.92 |     100 |   97.95 | 39                
  comfort.ts       |   95.55 |    88.88 |     100 |     100 | 151,173-182,196   
  hudState.ts      |   94.73 |    85.48 |     100 |   98.18 | 87                
  input.ts         |       0 |        0 |       0 |       0 | 39-301            
  xrHudModel.ts    |     100 |    93.91 |     100 |     100 | ...36-237,322,593 
-------------------|---------|----------|---------|---------|-------------------

=============================== Coverage summary ===============================
Statements   : 56.54% ( 1723/3047 )
Branches     : 51.24% ( 843/1645 )
Functions    : 62.6% ( 226/361 )
Lines        : 57.63% ( 1646/2856 )
================================================================================
```

---

## 3. Commits sur `feat/hud-immersif`

- `145def8` — `feat(vr): ajouter le HUD 3D ancré au rig dans la scène WebXR`
- `7041a2f` — `feat(confort): ajouter le vignettage anti-cinétose progressif et sa formule pure`
- `0a9dde7` — `feat(vr): ajouter l'indicateur directionnel de doigt hors champ dans le HUD 3D`
- `3987336` — `feat(confort): rendre le réglage de confort accessible dans le casque et persistant`
- `72430cb` — `test(vr): couvrir le vignettage de confort, la signature HUD, le dimensionnement et l'alerte doigt`
- *(commit docs courant)* — `docs(vr): documenter le HUD immersif, le confort et le compte-rendu Phase C`

---

## 4. Ce qui n'a pas pu être vérifié sans casque physique (et protocole de test)

Les éléments suivants nécessitent un vrai casque WebXR (ex. Meta Quest Browser en HTTPS) et un mobile hôte appairé :

1. **Lisibilité stéréo et profondeur apparente du HUD à 1,6 m** :
   - *Comment vérifier :* entrer en `immersive-vr`, se placer face à un mur proche (< 0,5 m) puis en couloir ouvert. Confirmer que le panneau ne passe jamais derrière un mur (`depthTest: false`), que les chiffres `3 / 3` et pastilles sont nets sans fatigue d'accommodation, et que le panneau reste dans le bas du champ confortable sans gêner la vue centrale.
2. **Sensation du lissage tête à 72/90 Hz** :
   - *Comment vérifier :* tourner la tête rapidement à gauche/droite. Le panneau doit rattraper doucement le regard sans vibrer ni donner l'impression d'être collé au visage.
3. **Efficacité et confort du vignettage + snap-turn** :
   - *Comment vérifier :* pousser le joystick gauche à fond puis relâcher ; actionner le stick droit (`±30°`). Vérifier l'apparition progressive du vignettage noir périphérique (HUD central toujours lisible), la décroissance plus lente à l'arrêt, et l'absence de vignettage en mode `Désactivé`.
4. **Distinction visuelle confort vs accroupissement vs dégâts** :
   - *Comment vérifier :* s'accroupir à l'arrêt (halo cyan périphérique sans noir), courir debout (noir sans cyan), puis subir un contact fantôme (pulsation rouge nette).
5. **Alerte directionnelle « doigt hors champ »** :
   - *Comment vérifier :* demander au joueur mobile de maintenir le doigt à gauche, à droite, puis derrière le joueur VR. Vérifier la transition `DOIGT IMMINENT` (ambre) → `DOIGT ACTIF` (rouge) et la flèche de rappel en bas quand le doigt est derrière.
6. **Contrôle dans le casque et persistance** :
   - *Comment vérifier :* appuyer sur `A/B` ou `Grip` pendant la session, constater le changement sur la ligne inférieure du HUD 3D, quitter et recharger la page : le dernier réglage doit être restauré depuis `localStorage`.
