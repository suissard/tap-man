# Architecture technique — Tap-Man

## 1. Vue d'ensemble & séparation des responsabilités

L'application est **100 % statique** (aucun backend dédié) et repose sur une séparation stricte entre logique métier, réseau et rendu :

```text
src/
├── sim/        # Cœur de simulation pur, déterministe (ZÉRO Three.js, ZÉRO DOM, ZÉRO Math.random)
├── net/        # Protocole binaire/JSON typé + session P2P WebRTC double canal (Trystero)
├── voice/      # Chat vocal commun aux deux interfaces : micro, réglages, panneau « Son et voix »
├── ui/         # Éléments d'écran communs aux deux interfaces (consigne du tutoriel)
├── editor/     # Éditeur de niveaux (?mode=edit) : outils purs, carte, panneau
├── levels/     # Niveaux du joueur (localStorage) et niveaux fournis avec le jeu (game/*.json)
├── menu/       # Menu principal : panneaux, partie de fond, sons
├── ai/         # IA joueuse : coureur, main, parties sans affichage, hôte local
├── mobile/     # Hôte mobile autoritaire (boucle fixe 60 Hz + rendu Canvas 2D + doigt tactile)
├── ingame/     # Vue du coureur Three.js : casque WebXR, clavier-souris, tactile (?mode=play)
└── main.ts     # Routeur par paramètres d'URL (?mode=mobile | ?mode=play | ?mode=edit)
```

Des règles ESLint dans `eslint.config.js` interdisent explicitement `Math.random` et tout import de `three` dans `src/sim/` et `src/ai/`.

---

## 2. Autorité hôte mobile vs mouvement local VR

| Responsabilité | Appareil | Justification |
| :--- | :--- | :--- |
| Boucle de simulation à pas fixe (`60 Hz`) | **Mobile (Hôte)** | Rendu 2D léger ; centralise la vérité de jeu sans serveur |
| IA des fantômes, colonnes de lumière, bonus | **Mobile (Hôte)** | Cohérence unique entre la vue 2D et la vue VR |
| Doigt géant, énergie, surchauffe (`4 s`) | **Mobile (Hôte)** | Réactivité tactile et autorité anti-désync |
| Ramassage pastilles, déblocage sortie, vies, fin de partie | **Mobile (Hôte)** | Arbitrage autoritaire des événements critiques |
| Déplacement joueur + état d'accroupissement | **Coureur (Client)** | **Zéro latence locale** (indispensable contre la cinétose) |

### Une seule logique, plusieurs moyens de contrôle

```text
appareil ──► PlayerInputFrame ──► PlayerInteractions ──► InGameApp ──► hôte (arbitre)
 (input/)      (intentions)        (règles, pur)         (envoi, affichage)
```

- **`src/ingame/input/`** traduit chaque appareil en `PlayerInputFrame` (avancer, regarder, `firePressed`, `actionPressed`, `actionHeld`…), sans rien connaître du jeu :
  - `WebXrInputAdapter` (`webxr.ts`) : casque, manettes et suivi des mains ;
  - `KeyboardMouseDevice` (`keyboardMouse.ts`) : clic gauche pour tirer, clic droit pour l'action ;
  - `TouchDevice` (`touch.ts`) : deux manches, boutons de tir, d'action et d'accroupissement ;
  - `ScreenInput` (`screen.ts`) cumule clavier-souris et tactile, et tient orientation et posture ;
  - `PlayerInput` (`playerInput.ts`) donne la main au casque pendant la session immersive, à l'écran sinon.
- **`src/ingame/PlayerInteractions.ts`** décide de l'effet des intentions : mécanisme regardé ou saisi, objet tenu, tir, munitions. Aucun autre fichier ne porte ces règles.
- **`src/ingame/controlHints.ts`** regroupe les textes qui dépendent de l'appareil.
- Le déplacement passe toujours par `stepPlayerMovement()` (`src/sim/player.ts`).

Pour ajouter un moyen de contrôle (manette de jeu, par exemple), il suffit d'écrire un `ScreenDevice` et de l'ajouter dans `PlayerInput`.

---

## 3. Réseau P2P WebRTC double canal (Trystero)

Bibliothèque retenue : **`trystero@0.27.0`** (signalisation décentralisée par relais **Nostr** publics).

- `identity: 'none'` est activé pour permettre à **deux onglets d'un même profil navigateur** (Mobile + Simulateur VR) de se découvrir et de jouer ensemble.
- `maxUsers: 2` limite chaque salle au binôme Mobile / VR.
- Serveurs STUN configurés : `stun:stun.l.google.com:19302` et `stun:stun1.l.google.com:19302`.
- Code de salle à 4 caractères issu de l'alphabet sans ambiguïté `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (converti en salon `room-<CODE>`).

### Double canal
1. **Canal fiable** (`room.makeAction<Uint8Array>('reliable')`) :
   transporte tous les événements critiques et la poignée de main (`hello`, `welcome`, `finger_evt`, `pellet_evt`, `damage_evt`, `exit_evt`, `gameover_evt`, `host_status`, `restart_evt`, `ping`, `pong`).
2. **Canal temps réel non ordonné / non fiable (30 Hz)** :
   à l'événement `onPeerJoin`, `PeerSession` récupère `room.getPeers()[peerId]?.connection` (`RTCPeerConnection`) et ouvre un `RTCDataChannel` négocié :
   ```ts
   pc.createDataChannel('tapman-realtime', {
     negotiated: true,
     id: 100,
     ordered: false,
     maxRetransmits: 0,
   });
   ```
   Si le canal direct ne s'ouvre pas sous 3 s (ou n'est pas exposé), `PeerSession` bascule proprement sur une seconde action Trystero dédiée (`realtime-fb`). Le mode actif (`DC non fiable` ou `repli Trystero`) est affiché dans le pied de page mobile.

### États de connexion et erreurs
Machine à états explicite : `idle` → `connecting_relay` → `waiting_peer` → `handshaking` → `connected` (ou `error`).
- Délai d'attente relais : **10 s** (message explicite si aucun relais Nostr public ne répond).
- Délai de recherche de l'hôte côté client : **18 s** (message explicite si le code de salle est introuvable).

---

## 4. Fréquences et structure des messages (`src/net/protocol.ts`)

- **Simulation hôte** : pas fixe `FIXED_DT = 1/60 s` (60 Hz), clamp `MAX_FRAME_DT = 0.1 s` via `FixedStepRunner`.
- **Synchronisation réseau** : `NETWORK_SYNC_HZ = 30 Hz` (`1/30 s`) dans les deux sens.
- **Version de protocole** : `PROTOCOL_VERSION = 8`, à incrémenter aussi quand le générateur change, car les deux côtés recréent la carte à partir de la graine (tout paquet d'une autre version ou malformé est rejeté par `decodeProtocolMessage`).
- **Encodage** : JSON compact sérialisé en UTF-8 (`Uint8Array`).

### Canal non fiable (30 Hz)
- **`VrPosePacket` (`t: 'p'`) — VR → Hôte** :
  `{ v, t: 'p', seq, x, z, y, yaw, standingHeight, crouching, epoch }`
- **`HostSnapshotPacket` (`t: 's'`) — Hôte → VR** :
  `{ v, t: 's', seq, roundId, level, tick, status, paused, poseEpoch, extras: { lights: [[x, z, remaining]], … }, player: { x, z, y, yaw, standingHeight, crouching }, finger: { phase, x, z, telegraphElapsed, overheatRemaining, energy }, ghosts: [{ id, kind, x, z, pinned, frozen, mood? }], gadgets, movedPellets: [[index, x, z]], pelletsMask, pelletsTotal, exitUnlocked, lives, invincibleRemaining, hostTimeMs, tutorial?: { step, done } }`
  - `status` vaut `'waiting' | 'ready' | 'playing' | 'victory' | 'defeat'` (détails dans `docs/demarrage-partie.md`).
  - `pelletsMask` est un **bitmask hexadécimal** compact (`1` bit par pastille).
  - Un snapshot complet étant envoyé à chaque cycle, la perte d'un paquet ne crée aucune dérive durable : le snapshot suivant resynchronise l'intégralité de l'état.
- **`SequenceGuard`** filtre les paquets dupliqués ou reçus dans le désordre (`seq <= lastSeq`) et compte les écarts estimés comme perdus.

### Canal fiable (événements critiques)
- `hello` (`role: 'vr' | 'sim'` : casque ou écran, `code`) / `welcome` (`seed`, `custom?`, `code`, `roundId`, `paused`, `snapshot`)
- `vr_ready` (`roundId`, `trigger: 'enter_vr' | 'calibrate' | 'manual'`)
- `vr_inactive` (`roundId`, `reason: 'hidden' | 'pagehide' | 'xr_ended'`)
- `finger_evt` (`cmd: 'down' | 'move' | 'up'`, `phase`, `x`, `z`)
- `pellet_evt` (`pelletIndex`, `collectedCount`, `totalCount`, `energy`)
- `damage_evt` (`lives`, `knockbackVx`, `knockbackVz`, `duration`, `invincibleSeconds`)
- `exit_evt`
- `gameover_evt` (`roundId`, `status: 'victory' | 'defeat'`, `lives`)
- `host_status` (`paused`, `reason?: 'background' | 'manual'`)
- `restart_evt` (`seed`, `custom?`, `roundId`, `snapshot`)
- `use_item` (`roundId`, `yaw`) — VR → Hôte : objet tenu (leurre, téléporteur)
- `fire` (`roundId`, origine `x/y/z`, direction `dx/dy/dz`) — VR → Hôte : tir laser, arbitré par l'hôte (munition, murs, fantôme touché)
- `interact` (`roundId`, `device: 'crank' | 'breaker' | 'keypad' | 'lever'`, `value`) — VR → Hôte : geste sur un mécanisme, arbitré par l'hôte (portée, vitesse maximale)
- `voice` (`on`, `talking`) — dans les deux sens : micro prêt, et voix en cours. Un client plus ancien l'ignore.
- `ping` / `pong` (mesure du RTT toutes les `2 s`)

---

## 5. Déterminisme

- Générateur pseudo-aléatoire **Mulberry32** (`createRng(seed)` dans `src/sim/rng.ts`).
- `generateMaze(seed)` produit un labyrinthe impair connexe (DFS itératif + ~18 % d'ouvertures de boucles tactiques), le spawn joueur, la sortie (BFS le plus éloigné), les spawns des deux fantômes et 36 pastilles de façon strictement déterministe.
- Seule la graine initiale de session côté UI (`MobileApp.ts`) utilise `crypto.getRandomValues` ; à partir de cette graine partagée, le mobile et le casque reconstruisent exactement le même labyrinthe.

### Mécanismes et murs mobiles

- `computeGadgetLayout` place manivelle, disjoncteurs, portes et murs coulissants à partir du labyrinthe seul : `maze.gadgets` est donc identique des deux côtés, sans rien transmettre. Aucune position des murs ne coupe le labyrinthe en deux.
- `applyGadgetCells(maze, état)` reporte portes et murs dans `maze.cells`, chez l'hôte comme chez le client (à chaque snapshot). Collisions, vision, chemins et laser en tiennent compte sans code particulier.
- Le code de la porte n'est jamais envoyé au casque.
- `src/ingame/gadgetInteraction.ts` (pur, testé) traduit les gestes en messages `interact` ; `src/ingame/GadgetView.ts` les affiche.

---

## 6. Protection contre la mise en arrière-plan mobile

Sur smartphone, si l'onglet mobile est masqué ou l'écran verrouillé, le navigateur fige `requestAnimationFrame`. Pour éviter une partie silencieusement gelée :
- `MobileApp` écoute `visibilitychange` et `pagehide`.
- Dès le passage en arrière-plan : pause de la simulation, relâchement forcé du doigt géant, réinitialisation de `FixedStepRunner` (évite tout saut temporel au retour), envoi de `host_status { paused: true, reason: 'background' }`.
- Au retour au premier plan : bannière d'avertissement explicite avec bouton **« Reprendre la partie »** qui envoie `host_status { paused: false }`.
- Demande silencieuse de `navigator.wakeLock.request('screen')` si le navigateur le supporte (contexte HTTPS).
- Côté client VR (`InGameApp`), un **watchdog** alerte le joueur si aucun snapshot de l'hôte n'est reçu pendant plus de **`1,6 s`**.

---

## 7. Resynchronisation de la position (`poseEpoch`)

Le client est maître de son mouvement ; l'hôte valide. `RemotePoseGate` (`src/sim/poseGate.ts`) garantit que les deux finissent toujours d'accord :

1. **Budget de distance** : il se recharge à la vitesse de marche tolérée, dans la limite de `POSE_BURST_METERS` (`3,5 m`). Une coupure ou un paquet perdu est donc rattrapé sans correction, virages compris.
2. **Correction** : après `POSE_CORRECTION_AFTER_MS` (`400 ms`) de refus continus, l'hôte incrémente `poseEpoch`. Le client recopie alors la position de l'hôte et renvoie l'époque dans ses poses ; les poses d'une ancienne époque sont ignorées.
3. L'époque voyage dans **chaque snapshot** : la perte d'un paquet est sans effet. Le téléporteur utilise le même mécanisme.

## 8. Repères VR

- Le yaw transmis est l'orientation physique du casque **plus** le décalage des rotations par paliers.
- Un pas réel déplace le joueur dans le labyrinthe, collisions comprises (`src/ingame/locomotion.ts`, voir `docs/locomotion.md`) ; le rig reste fixe en espace libre.
- La posture (taille calibrée, accroupissement) appartient au client et n'est jamais écrasée par un snapshot.
- `deriveXrPrompt` choisit l'unique message affiché dans le casque (connexion, pause, calibrage, fin de partie, bonus).

## 9. Reste à faire

- Malus (encre, glu, brouillage) : seul le type `FutureMalusKind` est déclaré dans `src/sim/types.ts`.

---

## 10. IA joueuse (`src/ai/`)

L'IA joue avec les commandes d'un humain et ne modifie jamais l'état de la partie autrement.

| Fichier | Rôle |
| :--- | :--- |
| `skill.ts` | Niveaux : temps de réaction, attention, précision, prudence |
| `RunnerBot.ts` | Coureur : `RunnerBot` décide, `AiRunner` applique (`stepSimulation`, `GadgetInteraction`, `fireLaser`, `consumeHeldItem`) |
| `HandBot.ts` | Main : `handleFingerCommand`, `pressLockKey`, `submitVaultCode` |
| `navigation.ts` | Distances, temps d'arrivée des fantômes, chemins sûrs, impasses |
| `match.ts`, `mapStats.ts` | Partie complète sans affichage, notes et statistiques |
| `AiHost.ts` | Hôte local : même surface et mêmes messages que `PeerSession` |

- **Humain sur la carte** : `MobileApp` remplace `stepSimulation` par `AiRunner.step` et n'ouvre aucune connexion.
- **Humain dans le labyrinthe** : `InGameApp` parle à `AiHost`, dans le même onglet. Les messages sont encodés et validés comme sur le réseau.
- **Test en masse** : `scripts/match-pool.mjs` répartit `playMatch` sur plusieurs *workers*, pour `bench-maps.mjs` (rapport) et `build-catalog.mjs` (catalogue). Une partie est déterministe : mêmes options, même résultat.
- **Ce que sait le coureur IA** : ce qu'il voit, plus ce que la main voit sur sa carte (un binôme qui se parle). Il ne connaît le Spectre et le Mime caché qu'en les voyant.
- **Limites** : la main IA n'utilise pas les murs coulissants ; l'IA n'est pas calibrée sur de vrais joueurs.

---

## 11. Niveaux procéduraux (`src/sim/levelPlan.ts`, `difficulty.ts`)

Une graine (entier de 32 bits) suffit à décrire un niveau. Le réseau n'échange qu'elle, sauf pour un niveau personnalisé (§ 14).

1. `planLevel(seed)` tire la composition : dimensions (13, 15 ou 17), ouverture des murs, 24 à 48 pastilles, 2 à 7 fantômes, pannes possibles, murs coulissants, double interrupteur. Une « intensité » commune rend certaines graines douces et d'autres rudes.
2. `generateMaze(seed)` trace les murs selon ce plan, puis `computeGadgetLayout` place les mécanismes.
3. `rateSeed(seed)` donne la difficulté (0 à 100) et le palier (1 à 5) : **mesurés** si la graine est au catalogue, sinon **estimés** par une somme pondérée des caractéristiques du plan. Une carte avec murs coulissants ou double interrupteur est au palier 2 au moins (`getLevel`).

- **Garanties** : labyrinthe connexe ; au moins un fantôme visible sur la carte ; Jumeaux toujours par deux ; fantômes à 8 cases au moins par les couloirs et, pour ceux autres que le Traqueur et le Timide, à 5 cases à vol d'oiseau, car le Spectre traverse les murs.
- **Progression** : `nextMap` choisit la carte suivante pour les deux hôtes (`MobileApp` et `AiHost`). Une carte choisie par le joueur est rejouée jusqu'à la victoire.
- **Catalogue** (`seedCatalog.ts`, généré) : `build-catalog.mjs` trie rapidement les graines 1 à 800, plus celles sans mécanisme complexe jusqu'à 3000 (sinon le palier 1 serait vide), en retient jusqu'à 38 par palier, puis les mesure avec des parties neuves (20 par niveau d'IA, Débutant et Normal). `CATALOG_FINGERPRINT` fait échouer `tests/levelPlan.test.ts` si le générateur a changé depuis.
- **Tests** : `createSimState(seed, manche, réglages, plan)` accepte un plan imposé (`tests/helpers/levels.ts`) pour tester un mécanisme sans dépendre du tirage.

---

## 12. Chat vocal (`src/voice/`)

La voix est une piste audio ajoutée à la connexion WebRTC de la partie (`room.addStream`) : aucun serveur supplémentaire.

| Fichier | Rôle |
| :--- | :--- |
| `VoiceChat.ts` | État du micro et de la voix reçue ; commande unique `press()` / `release()` pour tous les appareils |
| `voiceDevices.ts` | Micro (annulation d'écho, réduction de bruit), mesure du niveau, sortie audio |
| `voiceSettings.ts` | Réglages retenus sur l'appareil (`localStorage`, clé `tapman.voice`) |
| `VoicePanel.ts`, `voiceLabels.ts` | Panneau « Son et voix » et textes communs |
| `mobile/VoiceBar.ts`, `ingame/XrVoiceMenu.ts` | Bouton du mobile, menu dans le casque |

- **Consentement** : `getUserMedia` n'est jamais appelé avant une demande du joueur. Ensuite, le micro se rouvre à l'arrivée du partenaire.
- **Couper** : la piste reste en place et envoie du silence (`track.enabled = false`), sans renégocier la connexion. Perdre le focus relâche le push-to-talk.
- **Déblocage du son** : les navigateurs n'autorisent la lecture qu'après un geste. `VoiceChat` écoute `pointerup` et `keydown`.
- **iOS** ignore `audio.volume` : le volume passe alors par un gain Web Audio.

---

## 13. Tutoriel à deux (`src/sim/tutorial.ts`)

Une partie ordinaire, avec un `SimState.tutorial` en plus : mêmes règles, mêmes commandes, même réseau.

- **Étapes** : `LESSONS` contient les textes des deux rôles et la commande à rappeler. `stepTutorial`, appelé à chaque pas de simulation, prépare l'étape (panne, fantôme, portes) et constate sa réussite. Seul l'hôte décide.
- **Carte** : graine fixe `TUTORIAL_SEED`, qui réunit tous les mécanismes sur une petite surface. Elle porte le niveau 0 : « Niveau suivant » mène donc au niveau 1.
- **Réseau** : le snapshot transmet seulement `{ step, done }` ; les textes sont dans les deux applications. D'où la version 7 du protocole.
- **Affichage** : `ui/TutorialCard.ts` sur les deux écrans, `mobile/tutorialPainter.ts` pour les repères sur la carte (vert : le coureur ; jaune : le doigt), `deriveLessonPrompt` dans le casque. Le panneau du casque est au milieu de la vue : il s'efface après 10 s, puis revient 6 s toutes les 30 s.
- **IA** : elle attend 6 s au début de chaque étape (`isReadingLesson`), le temps que l'humain lise.

**Ajouter une étape** : l'ajouter à `LESSONS`, puis traiter son identifiant dans la préparation et la réussite de l'étape. Si une IA doit la jouer, compléter `listLessonGoals` dans `HandBot.ts` et `RunnerBot.ts` ; le test « se joue en entier » échoue sinon.

---

## 14. Niveaux personnalisés (`src/sim/level*.ts`, `src/levels/`, `src/editor/`)

Un `LevelContent` décrit un niveau case par case. `contentFromSeed` le tire d'une graine, `buildLevelMaze` en fait un `MazeData` : le reste du jeu ne voit pas la différence.

Un fichier JSON (`levelFormat.ts`) a l'une de ces deux formes :

```json
{
  "format": "tapman-level", "version": 1, "name": "Couloir ouvert", "seed": 1234,
  "base": "18c59a6d",
  "changes": { "floors": [[6, 4], [6, 5]], "pelletsAdded": [[6, 5]] }
}
```

- **Calque** (`changes`) : ce qui diffère de la carte `seed`. Murs et pastilles sont notés case par case (`walls`, `floors`, `pelletsAdded`, `pelletsRemoved`) ; les autres rubriques (fantômes, mécanismes, pannes, départ, sortie) sont recopiées en entier si elles changent.
- **Niveau complet** (`map` et `elements`) : une chaîne par rangée (`#` mur, `.` pastille, `S` départ, `E` sortie). `seed` ne sert alors qu'aux tirages en cours de partie.

- **Un calque dépend du générateur.** `base` est l'empreinte de la carte d'origine : si le générateur change, l'éditeur prévient, et le test des niveaux fournis échoue. Rendre un niveau indépendant l'en protège.
- **Lecture stricte** : `parseLevel` refuse avec une raison lisible tout ce qui sort des bornes. Fichiers, stockage et messages du réseau passent tous par lui.
- **Contrôle** : `checkLevel` exige ce que le générateur garantit déjà (tout est accessible quelle que soit la position des murs coulissants, portes en impasse, mécanismes sur un mur fixe). Seul un niveau sans erreur est proposé au jeu.
- **En partie** : `SimState.custom` porte le niveau. Il est rejoué après une victoire comme après une défaite, et sa difficulté est estimée. `getLevelKey` l'identifie par son contenu : le retoucher relance une partie neuve.
- **Réseau** : `welcome` et `restart_evt` transmettent le fichier dans `custom`, et le coureur reconstruit la carte. D'où la version 8 du protocole.
- **Outils** (`editorTools.ts`) : fonctions pures `contenu -> contenu`, ou la raison du refus.
- **Liste des cartes** (`levels/MapList.ts`) : composant à deux catégories, commun au menu (`LevelsApp`) et au salon (`mobile/MapPicker.ts`). Les cartes classiques viennent de `listSeeds(niveau)` ; `createMapThumbnail` dessine les aperçus, sans les fantômes. Dans le salon, une carte classique choisie est imposée jusqu'à la victoire (`pinnedSeed`) ; « Au hasard » ne l'impose pas.
- **Menu** (`levels/LevelsApp.ts`, `?mode=levels`, chargé à la demande) : la catégorie (`cat=perso`) et le niveau (`level`) restent dans l'adresse. La catégorie personnalisée liste `listPlayerLevels()` puis `listGameLevels()`, et pour chacun `summarizeLevel` (premier problème bloquant, difficulté estimée, calque périmé). Elle ne fabrique que des liens `?custom=ID` : jamais de `seed` ni de `level`, donc la progression des cartes du jeu (`levelPlan`, catalogue) n'est jamais touchée. L'import passe par `importLevelText` (lecture stricte, puis nouvel identifiant : rien n'est écrasé) ; l'export, par `downloadLevel` (`levelFiles.ts`), commun avec l'éditeur. Un lien `?custom=` injouable ou inconnu ouvre ce menu avec un message.
- **Pas de remplacement automatique** : un niveau de `src/levels/game/` ne prend jamais la place de la carte de même numéro ; il se choisit dans le menu ou dans le salon. Choix volontaire, pour que la progression reste celle que mesure `npm run maps`.

---

## 15. Menu principal (`src/menu/`, `src/audio/MenuMusic.ts`)

| Fichier | Rôle |
| :--- | :--- |
| `MenuApp.ts`, `menuTemplate.ts`, `menu.css` | Panneaux (accueil, seul, à deux, tutoriel, options), liens, code de salle, étincelles et départ |
| `DemoGame.ts` | Partie de fond, sans affichage : `AiRunner` et `HandBot` sur la vraie simulation |
| `MenuBackdrop.ts` | Dessine cette partie avec `MobileRenderer` et fait suivre le coureur par une caméra |
| `MenuAudio.ts` | Contexte audio, préférence `tapman.menuAudio`, petits sons |
| `audio/menuScore.ts`, `audio/MenuMusic.ts` | Partition (fonction pure du pas) et séquenceur WebAudio |

- **Sans défilement** : portrait, la partie en haut et le menu en bas ; paysage, le menu à gauche. `overflow-y: auto` sur le panneau ne sert que de secours aux très gros textes.
- **Historique** : ouvrir un panneau ajoute une entrée (`history.state.menuView`). Le retour du téléphone ferme donc le panneau, et revenir d'une partie le rouvre.
- **Partie de fond** : cartes choisies (`DEMO_SEEDS`) sans Spectre ni Mime, pannes retirées. Un appui du joueur suspend la main de l'IA, recharge le doigt et vise le fantôme proche. Ces libertés restent dans `DemoGame` : la simulation n'est pas modifiée.
- **Coût** : fond chargé à la demande après le menu, canvas plafonné à 3 millions de pixels (`MobileRenderer.maxPixelRatio`). Sans lui, le menu reste utilisable.
- **Musique** : aucun fichier. Aucun `AudioContext` avant le premier geste. Tout est en do majeur, comme les sons de récompense : les pastilles prises en fond, calées sur le pas suivant, sonnent juste.
- **Animations réduites** (`prefers-reduced-motion`) : une image fixe de la partie, ni étincelles ni iris.
