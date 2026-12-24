# Compte-rendu — Réglages d'équilibrage de la partie côté hôte mobile (24/12/2026)

Branche : `feat/reglages-partie` (base `main` = `8e90350`).

## 1. Modèle retenu (`src/sim/tuning.ts`)

Les réglages sont modélisés par un type explicite `Tuning` (sans `Record<string, number>` anonyme), porté par l'état de simulation (`SimState.tuning`) afin de rester 100 % testable, sans variable globale mutable, et transmissible au client VR via le snapshot autoritaire :

```ts
export interface GhostSpeedTuning {
  stalker: number;
  shy: number;
  crawler: number;
  electric: number;
  specter: number;
  balloon: number;
  blind: number;
  mimic: number;
  thief: number;
  twin: number;
  power: number;
}

export interface Tuning {
  lives: number;
  fingerRadius: number;
  playerWalkSpeed: number;
  ghostSpeeds: GhostSpeedTuning;
}
```

- **`DEFAULT_TUNING`** est strictement dérivé des constantes de `src/sim/constants.ts` (aucune valeur recopiée à la main). Une partie lancée sans toucher aux réglages a un comportement rigoureusement identique à `main`.
- **Vitesses secondaires des familles** : lorsqu'une famille possède une seconde vitesse (virage du Rampeur `CRAWLER_SPEED_TURN`, recul observé du Timide `SHY_RETREAT_SPEED`, errance de l'Aveugle `BLIND_WANDER_SPEED`, déplacement de l'Imitateur `MIMIC_TRAVEL_SPEED`, palier et plafond du Ballon `BALLOON_SPEED_STEP`/`BALLOON_MAX_SPEED`, guet des Jumeaux `TWIN_HIDE_SPEED`), celle-ci est mise à l'échelle proportionnellement via `scaleSpeedByRatio(baseConstant, tunedPrimary, defaultPrimary)`. Au réglage par défaut, la fonction renvoie exactement la constante d'origine sans erreur d'arrondi.
- **Validation (`sanitizeTuning` & `isValidTuning`)** :
  - `sanitizeTuning(raw)` ne lève jamais d'exception, ignore les champs inconnus, rejette les valeurs non finies ou non numériques (y compris chaînes numériques, `NaN`, `Infinity`, `null`) au profit de la valeur par défaut, arrondit `lives` en entier dans `[1, 5]`, borne `fingerRadius` dans `[0,4 ; 1,6]` m et chaque vitesse dans `[0,3× ; 2,5×]` sa valeur par défaut (bornes arrondies au millième via `getSpeedBounds`).
  - `isValidTuning(raw)` applique une validation stricte côté décodeur réseau (`src/net/protocol.ts`) : rejette sans lever tout snapshot absent, corrompu ou hors bornes.

## 2. Liste des réglages exposés et bornes

| Réglage (UI mobile) | Champ `Tuning` | Défaut (constante) | Unité UI (pas) | Bornes effectives |
| :--- | :--- | :--- | :--- | :--- |
| Vies | `lives` | `3` (`MAX_LIVES`) | vies (`1`) | `1` – `5` |
| Diamètre du doigt | `fingerRadius` (= diamètre / 200) | `180 cm` (`0,9 m`, `FINGER_RADIUS`) | cm (`5 cm`) | `80 cm` – `320 cm` (`0,4` – `1,6 m`) |
| Vitesse du joueur | `playerWalkSpeed` | `3,80 m/s` (`PLAYER_WALK_SPEED`) | m/s (`0,01`) | `1,14` – `9,50 m/s` |
| Rôdeur | `ghostSpeeds.stalker` | `2,40 m/s` (`STALKER_SPEED`) | m/s (`0,01`) | `0,72` – `6,00 m/s` |
| Timide | `ghostSpeeds.shy` | `4,60 m/s` (`SHY_SPEED`) | m/s (`0,01`) | `1,38` – `11,50 m/s` |
| Rampeur | `ghostSpeeds.crawler` | `3,60 m/s` (`CRAWLER_SPEED_STRAIGHT`) | m/s (`0,01`) | `1,08` – `9,00 m/s` |
| Électrique | `ghostSpeeds.electric` | `2,60 m/s` (`ELECTRIC_SPEED`) | m/s (`0,01`) | `0,78` – `6,50 m/s` |
| Spectre | `ghostSpeeds.specter` | `1,30 m/s` (`SPECTER_SPEED`) | m/s (`0,01`) | `0,39` – `3,25 m/s` |
| Ballon | `ghostSpeeds.balloon` | `2,10 m/s` (`BALLOON_SPEED`) | m/s (`0,01`) | `0,63` – `5,25 m/s` |
| Aveugle | `ghostSpeeds.blind` | `3,00 m/s` (`BLIND_ALERT_SPEED`) | m/s (`0,01`) | `0,90` – `7,50 m/s` |
| Imitateur | `ghostSpeeds.mimic` | `3,40 m/s` (`MIMIC_ATTACK_SPEED`) | m/s (`0,01`) | `1,02` – `8,50 m/s` |
| Voleur | `ghostSpeeds.thief` | `2,60 m/s` (`THIEF_SPEED`) | m/s (`0,01`) | `0,78` – `6,50 m/s` |
| Jumeaux | `ghostSpeeds.twin` | `2,70 m/s` (`TWIN_RUSH_SPEED`) | m/s (`0,01`) | `0,81` – `6,75 m/s` |
| Fuite (Super-Gomme) | `ghostSpeeds.power` | `0,70×` (`POWER_GHOST_SPEED_MULTIPLIER`) | × (`0,01`) | `0,21×` – `1,75×` |

> **Observations sur les bornes extrêmes** :
> - À `fingerRadius = 1,6 m` (diamètre `320 cm`), le doigt couvre `1,6` largeur de cellule (`CELL_SIZE = 2,0 m`) et atteint `3,2 m` de rayon sous *Doigt Titanesque*. Il reste jouable (le joueur peut toujours passer accroupi sous `FINGER_CLEARANCE_Y = 1,25 m`), mais bloque simultanément plusieurs couloirs adjacents.
> - À `2,5×`, le Timide atteint `11,5 m/s` (un couloir de 15 cellules traversé en ~2,6 s) et le joueur `9,5 m/s` (`RemotePoseGate` et `acceptRemotePose` s'adaptent à `state.tuning.playerWalkSpeed` pour éviter tout rejet de pose). Les bornes demandées ont été conservées sans réduction silencieuse.

## 3. Stockage local et cycle d'application

- **Clé `localStorage` versionnée** : `tapman.tuning.v1` (`TUNING_STORAGE_KEY`).
- **Résilience** : `loadTuning` / `saveTuning` suivent le même schéma que `src/vr/comfort.ts` et `src/vr/locomotion.ts`, avec repli silencieux sur `DEFAULT_TUNING` si le stockage est indisponible (navigation privée), plein (`QuotaExceededError`) ou contient du JSON corrompu.
- **Ce qui s'applique immédiatement** :
  - Chaque déplacement de curseur ou clic sur **« Réinitialiser »** met à jour l'affichage des valeurs en direct et persiste immédiatement les réglages dans `localStorage`.
- **Ce qui attend la nouvelle partie** :
  - `SimState.tuning` de la manche en cours n'est **pas** muté afin de préserver la cohérence de la partie active.
  - Les nouveaux réglages sont appliqués dès le démarrage initial (hors reprise `sessionStorage`) et à chaque clic sur **« Rejouer »** / **« Nouvelle partie »**. Un encart explicite dans la modale de réglages l'indique à l'utilisateur.
  - `hostPersistence.ts` sauvegarde et restaure le `tuning` de la manche en cours pour éviter un changement inopiné lors d'un rechargement d'onglet.
- **Autorité exclusive de l'hôte** :
  - L'écran de réglages n'existe que côté hôte mobile (`⚙ Réglages` dans le HUD, utilisable dès 390 px de large).
  - Le client VR reçoit `tuning` dans le snapshot (`welcome`, `restart_evt`, `s`), adapte automatiquement son nombre de cœurs (`hudState.ts` et HUD 3D `xrHudModel.ts`), sa vitesse de marche locale (`VrApp.ts` → `stepPlayerMovement` / `computeJoystickStep`) et l'échelle du doigt rendu (`VrScene.ts` via `f.radius / FINGER_RADIUS`).

## 4. Tests ajoutés

| Fichier | Couverture |
| :--- | :--- |
| `tests/tuning.test.ts` | 1. Non-régression champ par champ de `DEFAULT_TUNING` face à `constants.ts` ; 2. `sanitizeTuning` (vide, `null`, négatifs, `NaN`, `Infinity`, chaînes numériques, champs inconnus, partiel, sans exception) ; 3. Persistance `saveTuning`/`loadTuning` + repli sur `QuotaExceededError` / JSON corrompu ; 4. Moteur (`lives: 1` → défaite en 1 touche, `lives: 5` → défaite en 5 touches, `fingerRadius` doublé sur `getFingerRadius`, `stepExtras` et `resolveCircleFingerCollision`, `playerWalkSpeed` 2× dans `stepSimulation` et `RemotePoseGate`) ; 5. Vitesses déterministes (`stalker` 2× → distance ~2×, `balloon` 2× au-delà de l'ancien plafond) ; 6. Sérialisation/désérialisation réseau du `Tuning` dans `HostSnapshotPacket` + rejet des snapshots invalides + cœurs du HUD VR et HUD 3D XR (5 vies, dégâts, 1 vie). |
| `tests/tuningUi.test.ts` | Rendu complet des curseurs et noms français dans `TuningPanel`, affichage formaté (`vies`, `cm`, `m/s`), conversion diamètre cm ↔ rayon m, bouton « Réinitialiser », intégration `MobileApp` (rechargement depuis `localStorage` au démarrage, maintien de la partie en cours lors d'une modification, application effective et transmission réseau au clic sur « Rejouer »). |

Tous les **205 tests existants** passent sans avoir été modifiés ; le total atteint **221 tests verts** (34 fichiers).

## 5. Captures de vérification

- Écran de réglages mobile à 390 px de large : `docs/comptes-rendus/captures/2026-12-24-reglages-390px.png`
- Partie en cours (hôte mobile, 390 px) avec **5 vies** (`❤️❤️❤️❤️❤️`) et **doigt élargi à 320 cm** (`r = 1,6 m`) actif sur le labyrinthe : `docs/comptes-rendus/captures/2026-12-24-partie-5vies-doigt.png`
- HUD du client VR connecté en P2P affichant les **5 cœurs** transmis par le snapshot : `docs/comptes-rendus/captures/2026-12-24-partie-5vies-vr-hud.png`
