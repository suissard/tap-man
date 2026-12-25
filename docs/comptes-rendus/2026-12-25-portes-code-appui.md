# Compte-rendu — Porte à code romain, délai d'appui réglable et sons du doigt (25/12/2026)

Branche : `feat/portes-code-appui` (base `main` = `d14072a`).

---

## 1. Ancien comportement vs nouvelle règle (Salle forte)

### Ancien comportement
- Dans `src/sim/gadgets.ts` (`stepDoors`), la salle forte (`vault`) s'ouvrait automatiquement dès que la cellule du joueur coïncidait avec `vault.room`, sans distinction entre un déplacement classique et un téléporteur.
- Le code `gadgets.vaultCode` était affiché en clair côté mobile à deux endroits : dans le HUD (`🔒 Code porte : <code>`) et directement dessiné sur la porte de la carte 2D (`src/mobile/gadgetPainter.ts`).
- Côté VR, un clavier 3D cliquable permettait au joueur VR de saisir le code directement via `interact('keypad')`.

### Nouvelle règle
1. **Plus d'ouverture par proximité** : entrer dans la pièce ou approcher la porte ne déverrouille plus la salle forte ; `vaultOpen` reste `false` tant que le code exact n'est pas saisi.
2. **Rôles asymétriques rétablis** :
   - Le joueur **VR** voit le code gravé **en chiffres romains** sur une plaque au-dessus de la porte verrouillée (indice purement visuel, aucune saisie en VR) et le dicte au joueur mobile.
   - Le joueur **mobile** touche la porte dorée verrouillée (`🔒`) sur la carte 2D, ce qui ouvre une modale tactile de saisie.
   - **Autorité exclusive de l'hôte mobile** : seul `submitVaultCode(state, input)` sur l'hôte valide le code et émet `{ type: 'door_opened', door: 'vault' }`. Un message réseau `interact('keypad')` venant d'un client VR est désormais ignoré (`return []`).
3. **Sécurité téléporteur conservée** : lorsque `consumeHeldItem` téléporte le joueur dans `vault.room` alors que la salle forte est encore fermée, le drapeau interne `gadgets.vaultTeleportRescue` passe à `true`. `stepDoors` n'ouvre la porte de l'intérieur **que** lorsque ce drapeau est actif, empêchant tout joueur d'être enfermé sans rétablir l'ouverture par proximité.
4. **Aucun code en clair côté mobile** : la ligne `🔒 Code porte : …` est remplacée par un état neutre `🔒 Porte verrouillée` dans le HUD, et la carte 2D affiche uniquement un cadenas `🔒` sur le bloc doré.
5. **Porte `gate` et levier intacts** : le mécanisme double interrupteur (levier VR + dalle sous le doigt) n'a pas été modifié.

---

## 2. Conversion en chiffres romains et choix `N` pour zéro (`src/sim/doorCode.ts`)

Le module pur `src/sim/doorCode.ts` expose :
- `formatRomanDigits(code: readonly number[]): string` et `formatRomanDigit(digit: number): string` ;
- `checkDoorCode(input: string, code: readonly number[]): boolean` (comparaison stricte chiffre par chiffre, longueur exacte requise, rejet des entrées vides ou non numériques) ;
- `deriveVaultCode(seed: number, length?: number): number[]` (génération déterministe partagée entre l'hôte mobile et la scène VR sans jamais inclure `vaultCode` dans le snapshot réseau).

### Choix documenté pour zéro : `N` (*nulla*)
La numération romaine classique ne dispose pas de symbole natif pour le chiffre `0`. La convention médiévale **« N »** (initiale de *nulla*, « aucun ») est retenue pour représenter `0`, les chiffres `1` à `9` étant convertis individuellement en `I, II, III, IV, V, VI, VII, VIII, IX`.

- **Séparateur** : les chiffres sont séparés par `' · '` (ex. `[4, 0, 9, 2]` → `'IV · N · IX · II'`), afin d'éviter toute confusion visuelle entre des chiffres adjacents tels que `I · V` (`1, 5`) et `IV` (`4`).
- **Robustesse** : un tableau vide retourne `''`, tout chiffre hors `[0, 9]`, non entier, `NaN` ou infini retourne le glyphe de repli `'?'` sans jamais lever d'exception.

---

## 3. Rendu de la plaque romaine en VR (`src/vr/GadgetView.ts`)

La plaque remplace l'ancien clavier 3D sur la face couloir (`layout.vault.front`) de la porte verrouillée :

| Paramètre | Valeur |
| :--- | :--- |
| Résolution texture | `768 × 256 px` |
| Dimensions monde | `1,48 m × 0,48 m` |
| Hauteur du centre | `2,05 m` (offset `+0,03 m` devant la face, orientée vers le couloir) |
| En-tête | `CODE PORTE` — `700 30px system-ui, sans-serif` (`#f59e0b`) |
| Chiffres romains | `700 96px Georgia, "Times New Roman", serif` (`#fef3c7` sur fond sombre `#18120c`, double bordure dorée `#fbbf24`) |
| Hauteur effective des glyphes | `~18 cm` (angle visuel `≈ 3,4°` à `3 m`, lisible au-delà de `8 m` dans le couloir) |
| Visibilité | `mesh.visible = !gadgets.vaultOpen` (disparaît dès l'ouverture de la porte) |

À l'approche de la porte verrouillée en VR (`GadgetInteraction`), le focus affiche l'indice *« Porte verrouillée : dictez les chiffres romains au mobile »* sans consommer le tir laser ni envoyer de commande `keypad`.

---

## 4. Plaque de saisie côté mobile (`src/mobile/DoorCodeModal.ts`)

- **Détection sur la carte 2D** : `isVaultDoorAt(state, point)` détecte le toucher sur la cellule de la porte verrouillée avant le contrôleur de geste du doigt géant (`MobileApp.handleVaultDoorTap` via `canvasPointToPlane`). Si la porte est déjà ouverte (`vaultOpen === true`), le toucher n'ouvre pas la modale.
- **Composant tactile dédié** (aucun `prompt()`) : pavé numérique `1–9`, `Effacer`, `0`, `⌫`, affichage des 4 emplacements, boutons `Fermer` et `Valider`, prise en charge clavier (`0–9`, `Backspace`, `Enter`, `Escape`).
- **Validation** :
  - **Code correct** : appelle `submitVaultCode`, émet `door_opened`, ferme la modale, joue le son de déverrouillage (`playDoorUnlock`) et diffuse immédiatement le snapshot au casque.
  - **Code erroné** : affiche un message d'erreur explicite (`role="alert"`), remet la saisie à zéro, joue un bref signal d'erreur et laisse l'état de jeu strictement inchangé.

---

## 5. Délai d'appui réglable (`fingerTelegraphSeconds`)

- `FINGER_TELEGRAPH_SECONDS` passe de `0,4 s` à **`0,2 s`** (`src/sim/constants.ts`).
- `Tuning` (`src/sim/tuning.ts`) intègre `fingerTelegraphSeconds` :
  - Valeur par défaut : `0,2 s` (dérivée de `FINGER_TELEGRAPH_SECONDS`).
  - Plage bornée : **`0,05 s` – `1,00 s`** (`MIN_TUNING_FINGER_TELEGRAPH` / `MAX_TUNING_FINGER_TELEGRAPH`), validée dans `sanitizeTuning` et `isValidTuning` (protocole réseau `HostSnapshotPacket`).
- **Consommation homogène** :
  - Moteur : `stepSimulation` passe `getSimTuning(state).fingerTelegraphSeconds` à `stepFingerAndEnergy`.
  - Rendus : `MobileRenderer`, `VrScene` et `xrHudModel` (`computeFingerAlert`) calculent la progression du préavis à partir du réglage de la partie.
  - Écran de réglages mobile (`TuningPanel`) : nouveau curseur `#tuning-finger-telegraph` (*« Délai d'apparition du doigt »*), pas `0,01 s`, affiché à deux décimales (`0,20 s`), persisté dans `tapman.tuning.v1` et réinitialisable.

---

## 6. Sons du doigt et `AudioBus` mobile

### Point unique de déclenchement
La simulation (`src/sim/finger.ts` via `detectFingerTransitionEvent`, appelé depuis `handleFingerCommand` et `stepSimulation`) est la **seule source de vérité** :
- transition vers `active` → émet une seule fois `{ type: 'finger_appear', x, z }` ;
- transition sortant de `active` (relâchement, surchauffe, passage par-dessus un mur, panne bloquante, décharge électrique) → émet une seule fois `{ type: 'finger_retract', x, z }` ;
- un tap bref (`telegraph → idle`) n'émet ni apparition ni remontée ; maintenir le doigt actif sur plusieurs frames ne ré-émet pas de son.

`MobileApp.dispatchSimEvents` consomme ces événements pour jouer le son localement **et** relayer un message fiable compact `finger_cue` (`createFingerCueEvent`) vers `VrApp`, qui le joue sans dupliquer la détection de phase.

### Caractéristiques acoustiques (`src/audio/fingerSounds.ts`)
Synthèse WebAudio pure (oscillateur + enveloppe, aucun fichier externe) :

| Son | Forme d'onde | Fréquences | Filtre | Enveloppe / Durée |
| :--- | :--- | :--- | :--- | :--- |
| **Apparition** (bruit sourd) | `sine` | Descente rapide `115 Hz → 46 Hz` | Passe-bas `220 Hz` (sans aigu) | Attaque `6 ms`, durée totale **`105 ms`** |
| **Remontée** (distinct, plus aigu et court) | `triangle` | Montée brève `380 Hz → 590 Hz` | — | Attaque `4 ms`, durée totale **`65 ms`** |

### Plateformes
- **Mobile (`src/audio/AudioBus.ts`)** : `AudioBus` n'instancie **aucun** `AudioContext` au chargement ; l'initialisation est effectuée dans `unlock()` au premier geste utilisateur (`pointerdown` sur la vue mobile ou clic sur `#btn-audio`). Le bouton `#btn-audio` dans le HUD mobile permet de couper/activer le son (préférence persistée sous `tapman.audio`). Si `AudioContext` est absent ou refusé, repli silencieux sans exception.
- **VR (`src/vr/SpatialAudio.ts`)** : `playFingerCue(kind, x, z)` crée un `PannerNode` HRTF positionné aux coordonnées 3D du doigt `(x, FINGER_CLEARANCE_Y, z)` et respecte l'état muet du réglage audio VR.

---

## 7. Tests et non-régression

**38 fichiers de tests, 246 tests verts** (`npm run lint`, `npm test`, `npm run build` et `check-bundle-split.mjs` tous verts ; minimum requis : 232).

### Nouveaux fichiers de tests
- `tests/doorCode.test.ts` : conversion `formatRomanDigits` (`0 → N`, `1..9 → I..IX`, vide, hors bornes sans exception, codes à 4 chiffres), `checkDoorCode` (exact, faux, longueur différente, vide, non numérique), simulation (proximité n'ouvre plus, code valide ouvre + `door_opened` + bonus, code faux laisse l'état inchangé, autorité hôte exclusive face à `interact('keypad')`), téléporteur (non-régression du déverrouillage de l'intérieur), rendu `drawVaultPlaque`.
- `tests/fingerAudio.test.ts` : émission unique `finger_appear` / `finger_retract` dans la simulation, intégration `MobileApp` avec un faux `AudioBus` enregistrant chaque appel (apparition, remontée, coupure via `#btn-audio`, relais `finger_cue`), initialisation paresseuse et repli silencieux d'`AudioBus`, spatialisation 3D de `SpatialAudio.playFingerCue`.
- `tests/doorCodeUi.test.ts` : ouverture de la modale au toucher de la porte verrouillée sur la carte 2D, saisie à 4 chiffres, effacement/retour arrière, erreur explicite sur mauvais code, ouverture + son de déverrouillage + fermeture sur bon code, absence de réouverture une fois la porte ouverte, absence totale du code en clair dans le HUD et sur le canvas 2D.

### Tests existants enrichis / adaptés (règle documentée)
- `tests/gadgets.test.ts` :
  - Le test d'ouverture par code a été adapté pour refléter l'autorité exclusive de l'hôte mobile (`submitVaultCode`) et vérifier que `interactWithGadget('keypad')` côté VR n'ouvre plus la porte.
  - Le test « joueur téléporté dans la salle fermée » a été adapté pour vérifier d'abord que la présence seule dans `vault.room` n'ouvre plus la porte, puis que l'entrée effective via `consumeHeldItem` (`teleporter`) continue de l'ouvrir.
  - Le test de visée du clavier VR a été adapté pour vérifier que l'approche de la plaque romaine en VR signale le focus sans consommer le tir ni envoyer de saisie.
- `tests/tuning.test.ts` & `tests/tuningUi.test.ts` : couvrent le défaut `fingerTelegraphSeconds === 0.2`, le bornage `[0,05 ; 1,0]`, la sérialisation/validation réseau, le comportement déterministe du moteur (`1,0 s` vs `0,05 s`) et le curseur de l'interface mobile.
- `tests/finger.test.ts` & `tests/xrHud.test.ts` : adaptés au nouveau délai par défaut de `0,2 s`.
- `tests/protocol.test.ts` & `tests/protocolContract.test.ts` : couvrent le nouveau message fiable `finger_cue`.

---

## 8. Captures de vérification

- **Plaque en chiffres romains dans la scène VR** (`1280 × 720`, graine `3`, code `II · II · N · VI` montrant le zéro `N`) : `docs/comptes-rendus/captures/2026-12-25-plaque-romaine-vr.png`
- **Plaque de saisie mobile** (`390 × 844`, pavé numérique tactile, boutons d'effacement/validation/fermeture) : `docs/comptes-rendus/captures/2026-12-25-plaque-saisie-mobile.png`
