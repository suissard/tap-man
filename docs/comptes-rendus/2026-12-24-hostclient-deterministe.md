# Compte-rendu — Déterminisme et isolation de `tests/hostClientIntegration.test.ts` (24/12/2026)

Branche : `fix/hostclient-deterministe` (base `main` = `c574ce0`).

## 1. Diagnostic : cause réelle (vérifiée expérimentalement)

### 1.1 Vérification des deux pistes initiales

1. **Piste « horloge réelle vs horloge simulée » (`performance.now()`) :**
   - Dans `tests/hostClientIntegration.test.ts` (`c574ce0`), les lignes `41` (`at: performance.now() + net.latencyMs`) et `145` (`const now = performance.now()`) lisaient le global `performance.now()`.
   - Vérification expérimentale sous Vitest `5.1.2` + `happy-dom` avec `vi.useFakeTimers({ toFake: ['performance', ...] })` (`c574ce0:176`) : `window.performance === globalThis.performance`, un busy-wait réel de 25 ms produit un delta exactement égal à `0`, et `vi.advanceTimersByTime(100)` fait avancer `performance.now()` de exactement `100`.
   - **Conclusion sur la piste 1** : `performance.now()` était déjà simulé par `vi.useFakeTimers` et n'était **pas** la cause des échecs observés en CI. En revanche, le harnais couplait sa file réseau au global `performance.now()` sans horloge injectée dédiée ni assertion empêchant un retour au temps réel — point corrigé dans le nouveau harnais.

2. **Piste « état de module partagé entre les cas » :**
   - Dans `tests/hostClientIntegration.test.ts` (`c574ce0`), les singletons `net` et `xr` étaient déclarés au niveau module (`vi.hoisted`), et les variables mutables de `describe` (`hostFrame`, `triggerNext`, `itemNext`, `fireNext`) ainsi que `xr.frame`, `xr.rig` et `window.localStorage` n'étaient **pas** réinitialisées dans `beforeEach` (`c574ce0:175-196`).
   - **Conclusion sur la piste 2** : c'est une faille d'isolation réelle (toute exception ou état résiduel pouvait fuiter d'un cas au suivant), mais pas le déclencheur premier des échecs sur `laser` et `téléporteur`. Elle a été totalement éliminée en instanciant une session, une horloge, une file réseau et des drapeaux dédiés par cas.

### 1.2 Cause racine exacte des échecs `laser` et `téléporteur`

La cause réelle de l'instabilité est la **graine cryptographique aléatoire non figée** dans `MobileApp` combinée aux **mécanismes interactifs du labyrinthe (`vault` et `crank`)** :

- `src/mobile/MobileApp.ts:57-61`, `134-136` et `656-659` génèrent la graine de chaque partie via `crypto.getRandomValues(new Uint32Array(1))`.
- `tests/hostClientIntegration.test.ts` (`c574ce0`) ne figeait pas `crypto.getRandomValues` : chaque exécution de chaque test générait un **labyrinthe aléatoire différent**, incluant un placement pseudo-aléatoire des mécanismes (`computeGadgetLayout` dans `src/sim/gadgetLayout.ts:107-236`).

Un balayage systématique (300 graines simulées bout en bout + 2 000 graines géométriques) reproduit **100 % des symptômes observés** :

| Cas qui échoue | Symptôme exact | Fréquence sur graines aléatoires | Graine reproductrice | Mécanisme exact (avec lignes) |
| :--- | :--- | :--- | :--- | :--- |
| **Laser** (`tests/hostClientIntegration.test.ts:363-386`) | `AssertionError: expected 2 to be +0` (ligne `384`) | **~0,45 %** (9 / 2 000 graines ; 1 / 300 en bout en bout) | `seed = 181` | `vault.front` (digicode) est placé directement au nord de `playerSpawn` (`(7, 13)` → `front = { x: 15, z: 26, nx: 0, nz: 1 }`). Quand le test vise nord (`input.yaw = 0`, `headHeight = 1.65`) et déclenche `fireNext = true`, `VrApp.frame()` (`src/vr/VrApp.ts:938-939`) appelle `updateGadgets` avant `updateLaser`. `GadgetInteraction.update()` (`src/vr/gadgetInteraction.ts:119-125`) détecte `keypadKeyAt(ray, front) === 2` (`KEYPAD_REACH = 3 m`), envoie la touche `2` (`vaultEntry = [2, 2, 2]`) et met `consumesFire = true`. `const fire = trigger && !gadget?.consumesFire` vaut `false` : aucun des deux tirs laser ne part, `sim().extras.ammo` reste à `2`. |
| **Téléporteur — mode A** (`tests/hostClientIntegration.test.ts:338-361`) | `AssertionError: expected +0 to be close to 4` (ligne `358`) | **~3,7 %** (11 / 300 graines) | `seed = 22` (aussi `23, 84, 98, 154, 184, 190, 263, 281, 291, 297`) | La boucle de recherche (`c574ce0:339-350`) sélectionne la cellule `spot = vault.room` (`0`), devant la porte fermée `vault.door` (`1`), ouvrant sur le couloir (`0`). Pendant `advance(0.3)` (`c574ce0:352`), `stepDoors()` (`src/sim/gadgets.ts:180-181`) détecte que le joueur est dans la salle fermée et ouvre automatiquement la porte (`applyGadgetCells` repasse la cellule mur à `0`). Lors du `itemNext = true`, `findTeleportTarget()` (`src/sim/extras.ts:171-174`) ne voit plus de mur au nord et renvoie `null` → déplacement nul (`+0`). |
| **Téléporteur — mode B** (`tests/hostClientIntegration.test.ts:338-361`) | `AssertionError: expected 'teleporter' to be null` ou `'decoy'` (ligne `360`) | **~1,0 %** (3 / 300 graines ; 29 / 2 000) | `seed = 38` (aussi `196, 275`) | La cellule d'arrivée `(col, row - 2)` est `vault.room`. La téléportation réussit (`before - player().z = 4`, `gap = 0`), mais sur le tick suivant de `advance(0.5)`, `stepDoors()` ouvre la salle et `openDoor()` (`src/sim/gadgets.ts:157-168`) y dépose un bonus immédiatement ramassé par `stepExtras()` (`src/sim/extras.ts:152-156`). 2 fois sur 5 (`'teleporter'` ou `'decoy'`), `sim().extras.heldItem` redevient non nul. |
| **Téléporteur — mode C** (`tests/hostClientIntegration.test.ts:338-361`) | `AssertionError: expected +0 to be close to 4` (ligne `358`) | **~0,6 %** (12 / 2 000 graines) | — | La manivelle `maze.gadgets.crank` se trouve à `<= 2.2 m` devant `spot` (`dot >= 0.6`). En mode simulateur, `GadgetInteraction.updateKeyboard()` (`src/vr/gadgetInteraction.ts:177`) met `consumesUse = true`, bloquant `useHeldItem()` (`src/vr/VrApp.ts:964`). |

Les 10 autres cas de `tests/hostClientIntegration.test.ts` ont été vérifiés sur 60 graines aléatoires : `0` échec.

### 1.3 Pourquoi le défaut passait inaperçu sur machine rapide et se voyait en CI

Le taux d'échec intrinsèque de `tests/hostClientIntegration.test.ts` sur graine aléatoire est d'environ **5,1 % par exécution complète** (~4,7 % sur `téléporteur`, ~0,45 % sur `laser`), **indépendamment de la vitesse CPU ou du nombre de workers** :

- Sur **6 exécutions locales** : probabilité de 0 échec = $(1 - 0{,}051)^6 \approx \mathbf{73\,\%}$ (il est majoritaire de voir 6 passes vertes).
- Sur **8 exécutions ciblées `-t "laser"`** : probabilité de 0 échec = $(1 - 0{,}0045)^8 \approx \mathbf{96{,}5\,\%}$ (quasi certain de passer vert en local).
- Sur **5 exécutions sous `--coverage`** : probabilité d'au moins 1 échec = $1 - 0{,}949^5 \approx \mathbf{23\,\%}$ — tomber 1 fois sur 5 sur `téléporteur` est exactement dans la zone attendue, donnant l'illusion d'une corrélation avec `--coverage`.
- En **CI** : chaque push/PR rejoue la suite complète ; sur l'accumulation des runs, même le mode `laser` à 0,45 % finit inévitablement par tomber (`c574ce0`).
- **Preuve décisive** : nos propres boucles **sans `--coverage` et sur machine rapide** (section 2) ont reproduit **3 échecs sur 60 exécutions (5,0 %)**, confirmant que la cause est l'aléa cryptographique de la graine et non la lenteur du runner.

### 1.4 Impact production

Aucun défaut réseau ni de gestion d'horloge `performance.now()` n'a été relevé en production (`MobileApp`, `VrApp`, `PeerSession` utilisent `performance.now()` de manière monotone pour les deltas de frame, la mesure RTT et les garde-fous d'inactivité). Le code de production (`src/`) n'a donc pas été modifié.

Observation fonctionnelle mineure documentée sans modifier la mécanique de jeu : en jeu réel, si un fantôme s'interpose à moins de 3 m entre le joueur et le digicode fermé d'une salle (`src/vr/VrApp.ts:938-939`, `src/vr/gadgetInteraction.ts:119-125`), la gâchette continue de saisir une touche du digicode (`consumesFire = true`) tant que le rayon vise le pavé numérique ; c'est le comportement actuellement spécifié par `tests/gadgets.test.ts:285-304`.

## 2. Reproduction avant correction (sur `c574ce0`)

### 2.1 Boucle 20 exécutions (sans `--coverage`)

Commande exacte :
```bash
pass=0; fail=0; for i in $(seq 1 20); do out=$(npx vitest run tests/hostClientIntegration.test.ts 2>&1); if [ $? -eq 0 ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "=== RUN $i FAILED ==="; echo "$out" | grep -E "FAIL|AssertionError|expected|❯|tests/hostClientIntegration" | head -n 20; fi; done; echo "SUMMARY plain: pass=$pass fail=$fail"
```

Sortie observée (**1 échec / 20 = 5,0 %**) :
```text
=== RUN 18 FAILED ===
 ❯ tests/hostClientIntegration.test.ts (12 tests | 1 failed) 817ms
   ❯ Intégration hôte mobile ↔ client VR (12)
 FAIL  tests/hostClientIntegration.test.ts > Intégration hôte mobile ↔ client VR > utilise un objet tenu de bout en bout (téléporteur) sans désynchroniser
AssertionError: expected 'teleporter' to be null
 ❯ tests/hostClientIntegration.test.ts:360:35
SUMMARY plain: pass=19 fail=1
```

### 2.2 Boucle 40 exécutions complémentaires (sans `--coverage`)

Sortie observée (**2 échecs / 40 = 5,0 %**, soit **3 / 60 = 5,0 %** au total avant correction) :
```text
=== RUN 25 FAILED ===
 ❯ tests/hostClientIntegration.test.ts (12 tests | 1 failed) 816ms
   ❯ Intégration hôte mobile ↔ client VR (12)
 FAIL  tests/hostClientIntegration.test.ts > Intégration hôte mobile ↔ client VR > utilise un objet tenu de bout en bout (téléporteur) sans désynchroniser
AssertionError: expected +0 to be close to 4, received difference is 4, but expected 0.05
 ❯ tests/hostClientIntegration.test.ts:358:33
=== RUN 37 FAILED ===
 ❯ tests/hostClientIntegration.test.ts (12 tests | 1 failed) 859ms
   ❯ Intégration hôte mobile ↔ client VR (12)
 FAIL  tests/hostClientIntegration.test.ts > Intégration hôte mobile ↔ client VR > utilise un objet tenu de bout en bout (téléporteur) sans désynchroniser
AssertionError: expected +0 to be close to 4, received difference is 4, but expected 0.05
 ❯ tests/hostClientIntegration.test.ts:358:33
SUMMARY 40x plain: pass=38 fail=2
```

### 2.3 Reproduction déterministe de l'échec CI « laser »

Sur graine `181` (sonde 300 graines sur `c574ce0`), le cas « tire au laser de bout en bout » échoue systématiquement avec `ammo: 2`, `stun: 0`, `vaultEntry: [2, 2, 2]` — symptôme identique au run CI de `c574ce0` (`AssertionError: expected 2 to be +0` à `tests/hostClientIntegration.test.ts:384:31`).

## 3. Corrections apportées

Aucune assertion existante n'a été affaiblie, aucun test désactivé, aucun retry/sleep/tolérance ajouté, et le parallélisme Vitest reste intact.

1. **Isolation totale par session (`tests/hostClientIntegration.test.ts`)** :
   - Remplacement des variables globales mutables (`net`, `xr`, `hostFrame`, `waypoints`, `triggerNext`, `itemNext`, `fireNext`) par une fabrique `createSession(options?)` instanciant un contexte neuf dans chaque `beforeEach` (horloge, file réseau, pont XR, DOM, drapeaux, stockage navigateur).
   - Les mocks `PeerSession` et `VrScene` capturent la liaison (`binding`) de leur propre session au moment de la construction, et `session.destroy()` nettoie le DOM, les espions, `sessionStorage`, `localStorage` et détache la liaison.
2. **Horloge simulée injectée (`createSimClock`)** :
   - La file réseau (`PeerSession.post`) et `session.advance()` utilisent exclusivement `clock.now()` / `clock.advance(STEP_MS)`.
   - `performance.now` est espionné pour déléguer à `clock.now()`, garantissant que `MobileApp` et `VrApp` ne dépendent jamais du temps réel.
3. **Graine déterministe par session** :
   - `crypto.getRandomValues` est espionné localement dans chaque session avec une suite déterministe démarrant à `DEFAULT_SEED = 1001` (incrémentée sur `#btn-restart`), garantissant un comportement identique quel que soit l'ordre d'exécution (`--sequence.shuffle`).
4. **Préconditions géométriques explicites (robustes sur 2 000 / 2 000 graines)** :
   - `findTeleporterSpot()` exclut `isGadgetCell` en départ, mur et arrivée (`vault`, `gate`, `sliders`) ainsi que les cellules devant `maze.gadgets.crank`.
   - `pickClearAimYaw()` choisit une direction cardinale dont la ligne de visée n'est pas interceptée par `vault.front` (`keypadKeyAt === null`), tout en conservant `yaw = 0` sur les graines nominales.
   - Vérification sur 2 000 graines consécutives (`seed = 1..2000`) : `{ N: 2000, noSpot: 0, noClearYaw: 0 }`.
5. **Garde-fous de non-régression (+3 tests, total 202 → 205)** :
   - Isolation entre deux sessions successives dans un même cas (munitions, objet tenu, file réseau, drapeaux, `sessionStorage`/`localStorage`, horloge vierges).
   - Utilisation exclusive de l'horloge injectée (époque arbitraire `10_000_000 ms` vérifiée sur la file réseau, l'échéance de livraison et `snap.hostTimeMs`).
   - Non-régression explicite sur les graines pièges historiques `181` (digicode au nord du spawn), `22` et `38` (`vault.room` en départ/arrivée du téléporteur).

## 4. Preuves après correction

### 4.1 Boucle 20 exécutions sur `tests/hostClientIntegration.test.ts`

```text
=== 1. BOUCLE 20x tests/hostClientIntegration.test.ts ===
SUMMARY 20x: pass=20 fail=0
```

Taux d'échec : **0 / 20 (0,0 %)** contre **3 / 60 (5,0 %)** avant correction.

### 4.2 Ordre aléatoire : `npx vitest run --sequence.shuffle` (2 fois)

```text
--- shuffle 1 ---
 Test Files  32 passed (32)
      Tests  205 passed (205)
   Duration  6.18s

--- shuffle 2 ---
 Test Files  32 passed (32)
      Tests  205 passed (205)
   Duration  5.91s
```

### 4.3 Couverture complète : `npx vitest run --coverage` (3 fois de suite)

```text
--- coverage 1 ---
Statements   : 73.2% ( 4569/6241 )
Branches     : 69.85% ( 2632/3768 )
Functions    : 78.52% ( 563/717 )
Lines        : 74.49% ( 4235/5685 )

--- coverage 2 ---
Statements   : 73.2% ( 4569/6241 )
Branches     : 69.79% ( 2630/3768 )
Functions    : 78.52% ( 563/717 )
Lines        : 74.49% ( 4235/5685 )

--- coverage 3 ---
Statements   : 73.2% ( 4569/6241 )
Branches     : 69.85% ( 2632/3768 )
Functions    : 78.52% ( 563/717 )
Lines        : 74.49% ( 4235/5685 )
```

### 4.4 Validation complète CI (`lint`, `test`, `build`, `check-bundle-split`)

```text
> eslint src tests vite.config.ts eslint.config.js  (0 erreur)

 Test Files  32 passed (32)
      Tests  205 passed (205)
   Duration  5.70s

> tsc --noEmit && vite build
✓ built in 371ms

[check-bundle-split] OK : VrApp / three.js isolés hors du chemin critique mobile.
```
