# HUD immersif et confort anti-cinétose (WebXR)

Ce document décrit l'architecture retenue pour afficher les informations de jeu et les dispositifs anti-cinétose directement dans la scène WebXR (`immersive-vr`), sans recourir à `dom-overlay`.

---

## 1. Pourquoi un HUD 3D dans la scène (et pas `dom-overlay`)

En session `immersive-vr`, le casque n'affiche que le framebuffer WebGL. Le DOM de la page 2D (`#vr-lives`, `#vr-pellets`, `.vr-vignette`, bandeaux, etc.) est invisible pour le joueur.

La fonctionnalité `dom-overlay` n'a **pas** été demandée : son support est inégal selon les navigateurs de casque et elle reste une couche 2D plaquée hors stéréoscopie. Le panneau est donc rendu en Three.js via `CanvasTexture` :

- **Ancrage :** le pivot de `XrHudOverlay` est attaché au `rig` (`this.rig.add(this.pivot)`), le **même parent** que la caméra, jamais au repère monde. Le panneau ne reste donc jamais coincé derrière un mur lorsque le joueur avance ou pivote.
- **Priorité de rendu :** `depthTest: false`, `depthWrite: false`, `toneMapped: false`, `frustumCulled: false`, `renderOrder: 1000` (rendu après la scène, le vignettage de confort à `900` et le retour d'état à `950`).
- **Zéro redessin par frame :** `computeXrHudSignature(data)` génère une chaîne déterministe représentant l'état affiché. Tant qu'elle est identique, le canvas `800×314` n'est pas redessiné et `texture.needsUpdate` reste à `false`. Le même principe s'applique au HUD DOM via `lastDomHudSignature` dans `InGameApp.ts` (éliminant les ~900 écritures/s en boucle d'animation).
- **Lissage du suivi tête :** à chaque frame, `pivot.position` suit la position locale de la caméra dans le `rig`, et `pivot.quaternion` interpole (`slerp`) vers l'orientation de la tête avec un facteur exponentiel borné (`computeFollowAlpha(dt)`), évitant la sensation désagréable d'un HUD « collé à la figure ».

---

## 2. Dimensionnement et ergonomie visuelle

Les valeurs ci-dessous sont calculées par la fonction pure `computeHudPanelMetrics(distanceMeters)` dans [`src/ingame/xrHudModel.ts`](../src/ingame/xrHudModel.ts) pour une distance nominale de **1,6 m** :

| Paramètre | Constante / Formule | Valeur à 1,6 m |
| :--- | :--- | ---: |
| Distance nominale | `HUD_DEFAULT_DISTANCE_M` | `1,60 m` |
| Demi-angle du cône de confort | `HUD_CONE_MAX_DEG` | `±12,00°` |
| Inclinaison sous l'horizon | `HUD_PITCH_DEG` | `-7,80°` |
| Demi-angle horizontal | `HUD_HORIZONTAL_HALF_ANGLE_DEG` | `±9,93°` |
| Demi-angle vertical | `HUD_VERTICAL_HALF_ANGLE_DEG` | `±3,93°` |
| Plage verticale couverte | `[pitch - V, pitch + V]` | `[-11,73°, -3,87°]` (dans `±12°`) |
| Dimensions physiques | `widthMeters × heightMeters` | `0,560 m × 0,220 m` |
| Décalage local pivot → panneau | `(0, offsetY, offsetZ)` | `(0, -0,217 m, -1,585 m)` |
| Résolution de texture | `HUD_CANVAS_WIDTH × HUD_CANVAS_HEIGHT` | `800 × 314 px` |
| Hauteur minimale pour 1° d'angle | `2 × d × tan(0,5°)` | **`2,79 cm`** (`0,0279 m`) |
| Police prioritaire (vies, pastilles) | `64 px` × ratio capitale `0,72` | **`3,23 cm` (`1,16°`)** |
| Police secondaire (statut, réseau, confort) | `56 px` × ratio capitale `0,72` | **`2,82 cm` (`1,01°`)** |
| Taux de suivi angulaire | `HUD_FOLLOW_RATE` | `7,5 s⁻¹` |
| Facteur `slerp` maximal par frame | `HUD_MAX_FOLLOW_ALPHA` | `0,25` |

> **Règle de lecture :** la hauteur des capitales (`HUD_CAP_HEIGHT_RATIO = 0,72`) dépasse strictement le seuil de `1,00°` d'angle visuel (`2,79 cm` à `1,6 m`) aussi bien pour la ligne principale que pour les lignes secondaires.

### Ordre de priorité visuelle sur le panneau

1. **Vies** : glyphes vectoriels géométriques (losanges pleins/vides, jamais uniquement des emojis) **et** compteur chiffré (`2 / 3`).
2. **Pastilles** : icône pastille dorée + compteur collectées/total (`5 / 20`, ou `SORTIE (20/20)` lorsque la sortie est déverrouillée).
3. **Statut** : badge coloré (`En attente`, `En cours`, `En pause`, `Hôte en pause`, `Victoire`, `Défaite`) accompagné du badge `ACCROUPI` lorsque la posture basse est active.
4. **Alerte doigt hors champ** : remplace/priorise la zone secondaire dès qu'un doigt actif ou en préavis est hors du champ central.
5. **Réseau / ping et confort** : affichés en bas, en teinte neutre plus discrète (`#94a3b8`).

---

## 3. Alerte directionnelle « doigt hors champ »

Calculée par `computeFingerAlert(playerPos, playerYaw, finger)` dans [`src/ingame/xrHudModel.ts`](../src/ingame/xrHudModel.ts) à partir de l'état `finger` déjà synchronisé :

- **Condition d'affichage :** `finger.phase === 'telegraph'` ou `'active'`, et angle relatif `|angleDeg| > 35°` (`FINGER_OFFSCREEN_THRESHOLD_DEG = 35`) par rapport à l'axe du regard (avec une tolérance flottante `1e-9` sur la borne exacte).
- **Orientation et bord :**
  - `+90°` → côté `'right'`, projection au bord `(edgeX = +1, edgeY = 0)`.
  - `-90°` → côté `'left'`, projection au bord `(edgeX = -1, edgeY = 0)`.
  - `|angleDeg| ≥ 135°` → côté `'behind'`, plaqué au bord inférieur `(edgeY = -1)` avec flèche de rappel centrée en bas du panneau.
- **États d'urgence distincts :**
  - `telegraph_early` (préavis < 50 %) : encart ambre discret, libellé `DOIGT IMMINENT`.
  - `telegraph_imminent` (préavis ≥ 50 %) : encart ambre soutenu, libellé `DOIGT IMMINENT`.
  - `active` : encart rouge épais, libellé `DOIGT ACTIF`.
- **Stabilité texture :** l'angle est quantifié par pas de `15°` (`FINGER_ANGLE_QUANTIZATION_DEG = 15`) afin que les micro-mouvements de tête ne déclenchent pas de redessin à 90 Hz.

---

## 4. Vignettage de confort anti-cinétose et snap-turn

### Formule pure (`src/ingame/comfort.ts`)

`computeVignetteOpacity(speed, angularSpeed, settings)` (sans Three.js ni DOM) combine la vitesse horizontale réelle et la vitesse angulaire artificielle :

```text
linNorm  = speed <= speedThreshold ? 0 : min(1, (speed - speedThreshold) / (speedFull - speedThreshold))
angNorm  = angularSpeed <= angularThreshold ? 0 : min(1, (angularSpeed - angularThreshold) / (angularFull - angularThreshold))
target   = min(1, linNorm + angNorm) * maxOpacity
rate     = target >= prev ? attackRate : decayRate
next     = prev + (target - prev) * (1 - exp(-rate * dt))
```

Propriétés garanties par les tests :

- `0` en dessous des seuils bas (marche lente / micro-rotations).
- Strictement croissant avec la vitesse linéaire et angulaire entre le seuil bas et le seuil haut.
- Plafonné à `maxOpacity < 1` (vision centrale toujours préservée).
- Décroissance (`decayRate`) strictement plus lente que la montée (`attackRate`) pour éviter tout clignotement.
- Si `level === 'off'`, retourne toujours `0`.

### Réglages disponibles

| Niveau | Libellé | `maxOpacity` | Seuil / plein lin. (m/s) | Seuil / plein ang. (rad/s) | `attackRate` | `decayRate` |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `off` | Désactivé | `0,00` | — | — | — | — |
| `low` | Faible | `0,42` | `0,80` / `4,00` | `0,45` / `3,20` | `8,0` | `2,2` |
| `medium` *(défaut)* | Moyen | `0,64` | `0,55` / `3,60` | `0,35` / `2,60` | `9,0` | `2,4` |
| `high` | Fort | `0,80` | `0,35` / `3,00` | `0,25` / `2,00` | `11,0` | `2,6` |

### Rendu stéréo, snap-turn et séparation stricte des retours visuels

- **`ComfortVignette` (`renderOrder: 900`)** : quad attaché directement à la caméra, noir neutre en dégradé radial (centre totalement dégagé jusqu'à `r = 0,26`, protégeant le cône central du HUD `±12°`).
- **Snap-turn WebXR (`src/ingame/input/`)** : lorsque deux manettes (`left` et `right`) sont détectées, la translation est sur la manette gauche et le stick droit effectue une rotation discrète par paliers de `±30°` (seuil d'activation `0,7`, réarmement `< 0,3`).
- **Retours d'état distincts (`statusTintMesh`, `renderOrder: 950`)** : l'accroupissement (teinte périphérique cyan `#38bdf8`) et les dégâts (pulsation rouge `#f43f5e`) restent un quad totalement séparé du vignettage noir de confort, afin que le joueur distingue immédiatement « je bouge vite » de « je suis accroupi » ou « je viens d'être touché ».

### Accès dans le casque et persistance

- **Dans le casque :** front montant sur le bouton `A` (`buttons[4]` ; avec une seule manette, son bouton `A/X`) fait cycler `Désactivé → Faible → Moyen → Fort → Désactivé`.
- **Hors casque / simulateur bureau (`?mode=play`) :** touche `V` (confort), bouton `#btn-comfort` dans la barre `.vr-hud`, et touche `H` pour prévisualiser le panneau HUD 3D dans la scène.
- **Suivi des mains et représentation 3D (`src/ingame/XrHands.ts`, `src/ingame/handTracking.ts`) :**
  - Les modèles de mains (`XRHandModelFactory` sur `handSpace`, et main générique low-poly 72 triangles sur `gripSpace` pour les manettes) conservent `renderOrder: 0` et `depthTest: true` : ils ne masquent donc jamais `XrHudOverlay` (`1000`, `depthTest: false`) ni `XrPromptPanel` (`1001`, `depthTest: false`).
  - Deux préférences locales complémentaires sont exposées dans la barre `.vr-hud` : `#btn-hands` (`tapman.vr.handsVisible`, affiche/masque les mains VR) et `#btn-hand-loco` (`tapman.vr.handLocomotion`, active/coupe l'avance par pincement main gauche en suivi des mains).
- **Persistance :** clés `localStorage` `tapman.vr.comfortLevel`, `tapman.vr.handsVisible` et `tapman.vr.handLocomotion`, lues/écrites avec protection `try/catch`. Ces données restent strictement locales : elles n'entrent jamais dans la seed, le RNG, la simulation ni le protocole réseau.

---

## 5. Ce qui reste en DOM (et quand)

| Phase / Mode | Affichage actif |
| :--- | :--- |
| Hors session XR — saisie du code, écran « Prêt à démarrer », game over hors casque | HUD DOM et modales existantes (`.vr-hud`, `#join-overlay`, `#vr-ready-overlay`, `#vr-gameover-overlay`, `.vr-vignette`). |
| Simulateur bureau (`?mode=play`) | HUD DOM actif (optimisé par signature) + vignettage de confort WebGL actif + aperçu optionnel du HUD 3D via `H`. |
| **En session `immersive-vr`** | Classe CSS `.vr-shell.xr-active` ajoutée : `.vr-hud`, `.vr-controls-hint`, `.vr-crosshair`, `.vr-vignette` et `.banner` sont masqués. Seuls le **HUD 3D (`XrHudOverlay`)**, le **vignettage de confort (`ComfortVignette`)** et le **retour d'état (`statusTintMesh`)** sont rendus dans la scène. |
