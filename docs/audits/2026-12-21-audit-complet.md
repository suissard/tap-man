# Audit complet — Tap-Man

**Date :** 21 décembre 2026
**Périmètre :** dépôt `/home/admini/tap-man` — 21 fichiers TypeScript, 5 430 lignes de source, 1 443 lignes de tests, 34 tests.
**Méthode :** quatre relectures parallèles (simulation, réseau P2P, couche VR/WebXR, hôte mobile + outillage), puis contre-vérification directe des constats P0/P1 les plus lourds.

Chaque constat cite **fichier:ligne**. Les constats marqués ✔ ont été **revérifiés dans le code** par l'auteur de ce rapport ; les autres proviennent des relectures et n'ont pas été re-testés individuellement.

---

## 1. Ce qui est solide — à ne pas casser

Ces points ont été vérifiés et sont au-dessus de la moyenne pour un prototype :

| Point | Preuve |
|---|---|
| Typage strict, sans échappatoire | `tsconfig.json` : `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`. **0 `any`, 0 assertion non-null, 0 TODO/FIXME** dans `src`. |
| Déterminisme du moteur | Aucun `Math.random`, `Date.now`, `new Date`, `crypto.*` dans `src/sim`. Aucune itération de `Object.keys`/`for..in`/`Map` dans la simulation. Les deux `sort` de `maze.ts:202,261` ont un comparateur d'ordre total. |
| Boucle à pas fixe | `engine.ts:245-269` : vrai accumulateur 60 Hz, `rawDt` plafonné à `MAX_FRAME_DT = 0,1 s` (6 pas max/frame, pas de spirale de la mort), `reset()` à chaque reprise. |
| Étanchéité des murs | Sonde de 9 600 ticks (40 graines × 12 angles, doigt plaqué) : **0 tick avec un fantôme dans une cellule-mur**. |
| Validation de forme du protocole | JSON invalide, version inconnue, type inconnu, champ manquant, `1e400` → tous rejetés et testés (`protocol.ts:329-479`, `tests/protocol.test.ts`). `SequenceGuard` rejette doublons et paquets anciens. |
| Le client ne peut pas inventer d'état | `pellet_evt`/`damage_evt`/`gameover_evt` reçus par l'hôte sont **ignorés** (`MobileApp.ts:215-240`) ; les vies sont reclampées côté client. |
| Contrastes | Toutes les paires texte/fond ≥ **6,9:1** (AAA). Ne pas « corriger » les couleurs. |
| Tree-shaking de `three` | Vérifié empiriquement : mêmes 86,5 Ko pour un import ciblé et pour `import * as THREE`. Le problème de poids n'est pas le tree-shaking. |
| Hygiène des dépendances | `npm audit --omit=dev` : 0 vulnérabilité. Aucun asset mort dans `dist/`. |

---

## 2. P0 — ce qui empêche le jeu d'être jouable en casque

### P0-1 ✔ — Le HUD, les overlays et les bandeaux sont invisibles dans le casque
`VrApp.ts:331-332` : `navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor','bounded-floor'] })` — **pas de `dom-overlay`**. Le HUD (`VrApp.ts:145-225` : vies, statut, ping, consignes, overlay « prêt », overlay « pause », game over) est du DOM : en session immersive, le compositeur XR n'affiche que le framebuffer WebGL. **Le joueur ne voit aucune information de jeu pendant toute la partie** — ni ses vies, ni « partie en pause », ni la demande de calibration.

### P0-2 ✔ — Le vignettage anti-cinétose n'existe pas
`style.css:440-454` : `.vr-vignette` est un `box-shadow: inset` CSS, déclenché par `crouching` et `damaged`. Ce n'est pas un vignettage de confort : il ne dépend ni de la vitesse de translation ni de la rotation — et, comme P0-1, **il est invisible en session XR**. Aucune rotation artificielle (snap-turn) n'existe non plus : des deux dispositifs anti-cinétose classiques annoncés au cahier des charges (`docs/cahier-des-charges.md:23`), **aucun n'est implémenté**.

> Conséquence : les deux P0 se cumulent. Le joueur en casque joue sans HUD et sans confort de locomotion. Tant qu'ils ne sont pas traités, tous les autres correctifs d'ergonomie VR restent invisibles.

---

## 3. P1 — défauts réels, visibles ou exploitables

### Simulation
- **P1-1 ✔ — Double physique du joueur.** `engine.ts:109-118` applique la pose distante et **écrase** la position autoritaire à chaque paquet ; le client VR intègre son propre déplacement avec un `dt` variable (`VrApp.ts:615`) et ne se recale **jamais** sur le snapshot pendant `playing` (`VrApp.ts:441-452`). Résultat : le jeu n'est pas à pas fixe de bout en bout, et une divergence de ~0,3 m (résolution de coin différente entre 0,08 s et 1/60 s) est **définitive et invisible** — l'hôte peut faire toucher un fantôme situé à 0,3 m du joueur affiché. Le bloc de physique hôte (`engine.ts:137-154`) est du **code mort** en production, puisqu'il est écrasé par la pose suivante.
- **P1-2 ✔ — Une position hors grille devient irrécupérable.** `applyRemotePlayerPose` ne borne ni `x` ni `z`. Mesuré : `resolveCircleWallCollision(-100, 15, 0.35)` renvoie **-100,35** — le résolveur pousse *vers l'extérieur*, car la cellule virtuelle est traitée comme un mur (`maze.ts:320-331`). Le joueur reste hors carte indéfiniment : pastilles inatteignables, partie morte sans signe visible. Déclencheur réaliste : un client dont le labyrinthe diffère de celui de l'hôte (le protocole ne valide jamais la graine ni les dimensions).

### Réseau
- **P1-3 ✔ — La pose du client est crue sur parole.** `engine.ts:109-118` : seul `resolveCircleWallCollision` s'applique, c'est-à-dire une **dé-pénétration sur la position d'arrivée**, jamais un balayage du segment. Un client peut envoyer `x=2 → x=27` en un paquet : il traverse trois murs et ramasse les pastilles sur son passage (`engine.ts:170-189`). Aucun contrôle de vitesse (`PLAYER_WALK_SPEED = 3,8`, `constants.ts:14`).
- **P1-4 ✔ — `crouching` est un booléen cru.** `engine.ts:117` : `state.player.crouching = pose.crouching`. La fonction `computeCrouchState()` existe déjà (`player.ts:13-16`) mais n'est pas utilisée : un client qui envoie `crouching: true` passe sous le doigt géant sans jamais baisser la tête. `standingHeight` est libre entre 0,8 et 2,4 m, ce qui déplace le seuil.
- **P1-5 — Le « canal de repli » temps réel est en réalité fiable et ordonné.** `peerSession.ts:222-226` envoie 30 snapshots/s via `makeAction`, qui circule sur l'unique DataChannel `pc.createDataChannel("data")` créé **sans options** (ordonné + fiable), partagé avec les événements critiques. En repli (NAT strict), 30 snapshots/s de 567 octets passent devant les `damage_evt` : blocage en tête de file, retransmission de snapshots déjà obsolètes.
- **P1-6 — Rechargement de l'hôte = partie perdue sans issue.** `MobileApp.ts:95-96` : graine et code régénérés à chaque construction, aucune persistance. Le client reste sur `room-ANCIEN` avec « En attente de reconnexion… » (`hudState.ts:246`), message **qui ne se résoudra jamais** : le timeout n'est armé qu'une fois (`peerSession.ts:342-344`).

### VR / room-scale
- **P1-7 ✔ — Le room-scale est annulé.** `VrScene.ts:334-338` :
  ```ts
  const camPos = this.camera.position;
  this.rig.position.set(x - camPos.x, 0, z - camPos.z);
  ```
  La caméra étant enfant du rig, la position monde du casque vaut `rig + camPos = x` : **la position du joueur est épinglée sur `player.x/z`, et tout pas physique est compensé à 100 %**. Marcher 2 m dans sa pièce ne déplace rien dans le jeu — l'inverse du room-scale décrit au cahier des charges. Effet secondaire : la compensation utilise la pose de la frame précédente, donc le décor glisse d'un cran à chaque mouvement de tête.
- **P1-8 ✔ — L'accroupissement est cassé dans plusieurs cas réels.** `player.ts:13-16` (seuil binaire à 0,7 × taille), `VrApp.ts:595` (calibration acceptée dès que `> 0,7 m`, rejet silencieux en dessous, `input.ts:211`, `constants.ts:29`) :
  - joueur **assis** → accroupi permanent ;
  - joueur **petit** → calibration rejetée, `standingHeight` reste à 1,65 m, joueur accroupi en permanence à -40 % — et le message annonce « Taille debout calibrée (1.65 m) » ;
  - calibration faite **accroupi** → accroupissement ensuite inatteignable, mécanique centrale morte pour la partie ;
  - **casque posé** sur une table → accroupi indéfiniment ;
  - **pas d'hystérésis** → clignotement debout/accroupi à la limite.
- **P1-9 — `local-floor` demandé en `optionalFeatures`** alors que three l'exige en dur : sans lui, le sol du labyrinthe se retrouve à hauteur d'yeux, et l'erreur est affichée en anglais dans un bandeau invisible (cf. P0-1).
- **P1-10 — Fin de session XR : aucun état restauré** (`VrApp.ts:122-127`, `350-355`) : la pose reste figée, l'émetteur continue à 30 Hz avec un joueur immobile, et seul un `vr_inactive` conditionnel sauve la mise.

### Hôte mobile / outillage
- **P1-11 ✔ — 54 % du code n'est jamais exécuté par les tests.** Couverture réelle mesurée : **31,5 %** des instructions. À 0 % : `VrApp.ts` (794 l.), `MobileApp.ts` (699 l.), `peerSession.ts` (430 l.), `VrScene.ts` (363 l.), `MobileRenderer.ts` (274 l.), `input.ts` (251 l.), `main.ts`. Seuls `src/sim/**` (82,9 %) et `sessionPolicy.ts` (94,7 %) sont sérieusement couverts. Cause structurelle : `vite.config.ts:13-16` fixe `environment: 'node'`, et aucun `jsdom`/`happy-dom` n'est installé.
- **P1-12 ✔ — La moitié du poids est téléchargée pour rien.** `main.ts:4` importe `VrApp` statiquement → **le téléphone hôte télécharge 590 Ko de three.js dont il n'a aucun usage**. Mesures : app complète 786 Ko / 214 Ko gzip ; hôte mobile seul 197 Ko / **67 Ko gzip**.
- **P1-13 ✔ — Un geste tactile peut se bloquer définitivement.** `MobileApp.ts:430-434` : si `activePointerId` n'est pas remis à zéro (perte de capture sans `pointercancel`), plus aucun doigt géant ne fonctionne jusqu'à une déconnexion VR. Aucun listener `lostpointercapture`.
- **P1-14 ✔ — Trafic mort : `finger_evt` et `exit_evt` sont émis mais jamais traités.** Émission : `MobileApp.ts:388,406,440,469`. Réception : `VrApp.ts:469-520` ne traite que `welcome`, `restart_evt`, `pellet_evt`, `damage_evt`, `host_status`, `gameover_evt` — **aucun `finger_evt`**. Trois à cinq messages fiables par geste inutiles, sur le canal ordonné qui porte aussi les dégâts.
- **P1-15 — Aucune CI** : 34 tests, un lint et un build qui ne tournent que manuellement, avec quatre branches de correctifs qui cohabitent.
- **P1-16 — `@vitest/coverage-v8` absent** : `npm test -- --coverage` échoue. La couverture n'est pas mesurable en l'état.

---

## 4. P2 — dette et finitions (sélection)

**Simulation** : graine = layout seulement, pas de replay déterministe faute de journal `(tick, pose)` (`engine.ts:28-32`) ; pas d'interpolation de rendu (`MobileApp.ts:293-296`) ; `stepSimulation` n'a aucun plafond de `dt` (`engine.ts:133`) ; BFS recalculé à chaque tick pour chaque fantôme (`ghosts.ts:26`, ~1,1 Ko de déchets par appel, non critique à 15×15) ; chemin vide ⇒ fantôme gelé **définitivement**, sans log (`pathfinding.ts:89-91`) ; pas d'hystérésis sur le gel du Timide (`ghosts.ts:67-72`) ; `applyFingerCommand` n'a aucun garde `Number.isFinite` (`finger.ts:26-38`) — un `NaN` fige la simulation entière en silence.

**Réseau** : `hello` jamais authentifié (ni `code`, ni `role`, ni unicité — `MobileApp.ts:216-221`) ; bornes absentes du décodeur (`pelletIndex` négatif, `ghosts` de 10 000 entrées, `pelletsMask` de 1 Mo) ; messages non rattachés au pair actif ; handlers d'action non protégés après `leave()` ; `destroy()` jamais appelé (`main.ts:100-110`) ; code de salle à 20 bits énumérable, sans `password` (`constants.ts:47-48`, `rng.ts:37-44`).

**VR** : `VrApp` cumule 8 responsabilités (794 lignes) ; `MobileApp` en cumule 7 (699 lignes) ; `handleResize` agit pendant la présentation XR ; `updateHud()` réécrit ~900 fois par seconde ; textes à **0,42°** d'angle visuel (2,4× trop petits pour 2 m) ; aucun recentrage ; session XR orpheline si `setSession` échoue.

**Outillage** : README annonce Node ≥ 20 alors que les dépendances exigent **≥ 22.12** ; pas de `.nvmrc` ni de champ `engines` ; pas de PWA / service worker / manifeste / favicon ; pas de `@media` ni de `env(safe-area-inset-*)` dans 586 lignes de CSS ; `three@0.188` avec `@types/three@0.187` ; `sourcemap: false` en production.

---

## 5. Axes d'amélioration proposés

Par ordre de rendement. Les deux premiers sont des **prérequis** : sans eux, le reste est invisible ou non mesurable.

### Axe 1 — Rendre l'information visible dans le casque *(~1,5 j)*
Porter le HUD et la vignette **dans la scène** (sprites/CanvasTexture ancrés au rig, dans un cône de ±12°), garder le DOM pour les phases hors XR, et implémenter un vrai vignettage de confort piloté par la vitesse de locomotion et la rotation. Corrige P0-1 et P0-2. **Sans cela, aucun autre correctif VR n'est perceptible.**

### Axe 2 — Rendre la moitié du code testable *(~1,5 j)*
`happy-dom` + `@vitest/coverage-v8` + seuil provisoire. Extraire trois modules sans DOM : `LocalPlayerController` (physique joueur, calibration, hystérésis), `XrSessionController` (session, recentrage, perte de focus), `HostPeerBridge` (messages, séquence, reconnexion). Cible immédiate : **45 % de couverture**, en priorité sur les 2 927 lignes aujourd'hui à 0 %. Puis une CI `lint → tsc → vitest → build` sur chaque PR.

### Axe 3 — Une seule autorité sur le joueur *(~2 j)*
Supprimer la double physique : soit l'hôte cesse de simuler le déplacement et se contente d'accepter une pose **bornée en vitesse et testée en segment**, soit le client se recale sur le snapshot au-delà d'un seuil. Recalculer `crouching` côté hôte avec `computeCrouchState()`. Clamper la pose dans le rectangle jouable et refuser un `welcome` dont la graine ne reproduit pas les dimensions du labyrinthe. Corrige P1-1 à P1-4 et P1-2.

### Axe 4 — Room-scale et accroupissement crédibles *(~1,5 j)*
Remplacer la compensation absolue par une **intégration du delta** de la caméra (avec collision), et dériver `crouching` de la **hauteur réelle** face à `FINGER_CLEARANCE_Y`, pas d'un booléen. Ajouter l'hystérésis, un mode assis, une validation de calibration par plausibilité (0,9–2,2 m) affichant la valeur **mesurée**, et un recentrage explicite. Corrige P1-7 à P1-9 et rend la mécanique centrale enfin conforme au cahier des charges.

### Axe 5 — Poids et robustesse réseau *(~1 j)*
`import()` dynamique de `VrApp` → l'hôte passe de **214 à 67 Ko gzip** ; `manualChunks` pour `three`. Puis : `lostpointercapture` + reset gestuel, suppression du trafic mort `finger_evt`/`exit_evt`, bornes du décodeur, `password` de salle, persistance `{code, seed}` en `sessionStorage` et timeout de reconnexion réarmé.

---

## 6. Réservé à l'humain

- **Choix d'équilibrage** : le Timide va 21 % plus vite que le joueur et pathfind de façon optimale — il ne peut jamais être semé à la course. Ce n'est pas un bug, c'est une décision de design à assumer ou à trancher (`constants.ts:42-43`).
- **Test sur casque réel** : le comportement du compositeur XR, la lisibilité à 2 m et le confort de locomotion ne se valident pas en navigateur de bureau.
- **Ordre des chantiers** : les axes 1 et 2 conditionnent la valeur des trois autres. C'est un arbitrage produit, pas technique.
