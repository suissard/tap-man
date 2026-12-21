# Compte-rendu — Phase A : Factorisation des mécaniques communes et autorité joueur

**Date :** 21 décembre 2026  
**Branche :** `refac/mecaniques-communes` (depuis `main` = `b051f8e`)  
**Objet :** Factoriser les mécaniques dupliquées, établir une validation autoritaire unique sur le joueur côté hôte, extraire la conversion écran→monde pure, typifier les messages protocole et supprimer le trafic fiable mort.

---

## 1. Duplications et défauts constatés avant travaux

1. **Double physique de recul / invincibilité dans `engine.ts`** : le bloc `else` de `stepSimulation` (`engine.ts:137-154`) réimplémentait à la main la décrémentation de `invincibleRemaining` et l'intégration du recul contre les murs déjà présentes dans `stepPlayerMovement` (`player.ts`).
2. **`applyRemotePlayerPose` faisait aveuglément confiance au client VR** : seul `resolveCircleWallCollision` s'appliquait sur le point d'arrivée (sans balayage de segment ni plafond de vitesse), aucune protection contre `NaN` / `±Infinity`, et `state.player.crouching = pose.crouching` recopiait un booléen cru au lieu d'utiliser `computeCrouchState()`.
3. **Position hors grille irrécupérable** : `resolveCircleWallCollision(-100, 15, 0.35, maze)` poussait le point encore plus loin vers l'extérieur (`-100.35`), les cellules hors grille étant traitées comme des murs (`isWallAtCell`).
4. **Conversion écran→monde couplée à l'état de rendu** : `MobileRenderer.canvasPointToWorld` lisait `this.metrics` mis à jour uniquement par `render()`, sans tests unitaires, et posait le doigt géant même sur des cellules mur ou dans la zone letterbox.
5. **Constructions littérales répétées de messages protocole** : `MobileApp.ts` construisait `{ v: PROTOCOL_VERSION, t: … }` manuellement à chaque envoi.
6. **Trafic mort sur le canal fiable** : `finger_evt` et `exit_evt` étaient émis par `MobileApp.ts` mais jamais traités par `VrApp.ts`.

---

## 2. Ce qui a convergé (commits sur `refac/mecaniques-communes`)

### Commit 1 — `a00d0b6` · `refac(sim): ajouter la validation autoritaire de pose et unifier le recul joueur`
- **`src/sim/maze.ts`** : ajout de `clampToPlayableArea(x, z, radius, maze)` (borne dans `[cellSize + r, (cols-1)*cellSize - r]`, retour au spawn si le labyrinthe est plus étroit que `2r` ou coordonnées non finies, exception explicite si une cellule de sortie praticable se trouve sur une bordure). Encadrement de l'entrée et de la sortie de `resolveCircleWallCollision` par `clampToPlayableArea` (sans créer de second résolveur).
- **`src/sim/poseValidation.ts`** *(nouveau, pur)* : `segmentCrossesWall` (pas `PLAYER_RADIUS * 0.5`, réutilise `isWallAtWorld`), `acceptRemotePose` (ordre strict : finitude → clamp zone jouable → plafond `PLAYER_WALK_SPEED * 1.5 * dt` → test segment + `resolveCircleWallCollision` → recalcul `crouching` via `computeCrouchState` avec `standingHeight ∈ [0.8, 2.4]`, `y ∈ [0.2, 2.6]`).
- **`src/sim/player.ts`** : extraction de `stepPlayerKnockback`, réutilisée par `stepPlayerMovement` et `engine.ts`.
- **`src/sim/engine.ts`** : `applyRemotePlayerPose` délègue intégralement à `acceptRemotePose` (retourne un booléen sans figer le joueur en cas de refus) ; le bloc `else` de `stepSimulation` appelle `stepPlayerKnockback` au lieu de dupliquer la physique.
- **`src/mobile/MobileApp.ts`** : calcul de `dtSeconds` réel entre deux poses valides (borné dans `[NETWORK_SYNC_INTERVAL, 0.25]`) passé à `applyRemotePlayerPose`, réinitialisé sur connexion, pause, `vr_ready` et redémarrage.
- **`tests/poseValidation.test.ts`** *(nouveau, 11 tests)* : pose nominale, téléportation `2 → 27`, dépassement vitesse max, traversée de mur, `crouching` forgé, `standingHeight = 9`, `x = -100`, `NaN`/`±Infinity`/`dt < 0`, non-régression `resolveCircleWallCollision(-100, 15, 0.35)`, labyrinthe étroit, sortie sur bord, partie scriptée après refus.

### Commit 2 — `c548263` · `refac(mobile): extraire viewTransform pur et rejeter les appuis doigt sur les murs`
- **`src/mobile/viewTransform.ts`** *(nouveau, pur sans DOM ni Canvas)* : `computeViewTransform`, `worldToScreen`, `screenToWorld`, `screenToWalkableWorld` (rejette letterbox, canvas dégénéré et cellules mur).
- **`src/mobile/MobileRenderer.ts`** : `updateCanvasSize` et `worldToScreen` délèguent à `viewTransform.ts` ; `canvasPointToWorld` recalcule le transform depuis `getBoundingClientRect()` à chaque appel et retourne `Vec2 | null`.
- **`src/mobile/MobileApp.ts`** : rejet des `pointerdown` / `pointermove` hors plateau ou sur mur ; relâchement systématique sur `pointerup`.
- **`src/sim/engine.ts`** : garde défensive dans `handleFingerCommand` rejetant `down` / `move` sur cellule mur ou coordonnées non finies (toujours permis sur `up`).
- **`tests/viewTransform.test.ts`** *(nouveau, 4 tests)* : coins et centre (cohérence `worldToScreen`), letterbox paysage/portrait, canvas `0×0` et trop petit, rejet mur vs acceptation sol.

### Commit 3 — `c2c6f91` · `refac(reseau): ajouter les fabriques typées de messages protocole`
- **`src/net/protocol.ts`** : interfaces nommées pour les messages fiables hôte et 8 fabriques typées (`createWelcomeMessage`, `createRestartEvent`, `createPelletEvent`, `createDamageEvent`, `createFingerEvent`, `createHostStatus`, `createGameOverEvent`, `createExitEvent`).
- **`src/mobile/MobileApp.ts`** : remplacement de toutes les constructions littérales `{ v: PROTOCOL_VERSION, t: … }` par des appels aux fabriques ; retrait de l'import `PROTOCOL_VERSION`.
- **`tests/protocol.test.ts`** *(+1 test)* : aller-retour `encode` → `decode` sur les 8 fabriques.

### Commit 4 — `7f578ae` · `refac(reseau): supprimer l'émission morte de finger_evt et exit_evt et tester le contrat`
- **`src/mobile/MobileApp.ts`** : suppression des émissions fiables `finger_evt` et `exit_evt` ; appel à `this.sendSnapshotNow()` sur `exit_unlocked` pour propagation immédiate.
- **`src/net/protocol.ts`** : export de `RETIRED_HOST_EVENT_TYPES = ['finger_evt', 'exit_evt'] as const` documentant le retrait (décodeurs et fabriques conservés pour compatibilité filaire).
- **`tests/protocolContract.test.ts`** *(nouveau, 2 tests)* : vérifie l'absence de construction littérale dans `MobileApp.ts` et garantit que chaque `t` produit par `MobileApp.ts` est traité par `VrApp.ts` ou listé dans `RETIRED_HOST_EVENT_TYPES` (et que les événements retirés ne sont plus émis).

### Commit 5 — `docs(architecture)`
- Création de `docs/mecaniques-communes.md` (tableau de référence et décisions d'architecture).
- Création du présent compte-rendu `docs/comptes-rendus/2026-12-21-mecaniques-communes.md`.

---

## 3. Ce qui reste volontairement séparé (et pourquoi)

1. **Intégration locale côté client VR (`VrApp.ts` → `stepPlayerMovement`) vs validation côté hôte (`engine.ts` → `acceptRemotePose`)** : le client VR reste maître de son intégration locale pour préserver le zéro latence indispensable en WebXR ; l'hôte valide autoritairement les poses reçues au lieu de re-simuler les entrées clavier/joystick.
2. **Branche `else` de `stepSimulation` dans `src/sim/engine.ts`** : n'a pas été supprimée car (a) `invincibleRemaining` doit continuer à décrémenter côté hôte en production et (b) `tests/lives.test.ts` (suite existante) vérifie explicitement l'avancement du recul post-impact via `stepSimulation` sans `localInput`. En revanche, la physique dupliquée a été intégralement remplacée par un appel unique à `stepPlayerKnockback`.
3. **Décodeurs et fabriques `finger_evt` / `exit_evt` dans `src/net/protocol.ts`** : conservés pour la rétrocompatibilité filaire et les tests protocole existants, bien que leur émission soit retirée côté `MobileApp.ts` (état déjà transporté de manière complète et idempotente par les snapshots `s`).

---

## 4. Mesures avant / après

| Indicateur | Avant (`main` = `b051f8e`) | Après (`refac/mecaniques-communes`) | Écart |
| :--- | ---: | ---: | ---: |
| Fichiers de tests | 10 | 13 | +3 |
| Tests unitaires passés | 34 | 52 | **+18** |
| Taille de `src/mobile/MobileApp.ts` | 699 lignes | 684 lignes | −15 lignes |
| Taille de `src/sim/engine.ts` | 270 lignes | 269 lignes | −1 ligne |
| Nouveaux modules purs créés | — | `poseValidation.ts`, `viewTransform.ts` | +2 modules testés |
| Constructions littérales `{ v, t }` dans `MobileApp.ts` | 12 | 0 | **−12** |
| Émissions mortes (`finger_evt`, `exit_evt`) dans `MobileApp.ts` | 4 | 0 | **−4** |

---

## 5. Vérifications automatisées

- `npm run lint` (`eslint src tests`) : **OK** (0 erreur).
- `npm test` (`vitest run`) : **OK — 13 fichiers, 52/52 tests passés** (les 34 tests initiaux restent verts).
- `npm run build` (`tsc --noEmit && vite build`) : **OK** (`dist/` généré).
- Aucune nouvelle dépendance ajoutée à `package.json`.
