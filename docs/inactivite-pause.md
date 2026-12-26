# Pause d'inactivité VR — Déclencheurs, différences casque / simulateur et seuils

Ce document précise le fonctionnement de la pause d'inactivité VR côté hôte mobile (`src/sessionPolicy.ts`, `src/mobile/MobileApp.ts`) et son lien avec l'émission continue de pose côté client (`src/ingame/InGameApp.ts`).

---

## 1. Ce qui déclenche une pause côté hôte mobile

Trois mécanismes distincts appellent `handleVrPaused()` → `pauseSimForVrDisconnect(this.simState)` (sans réinitialiser la progression) :

1. **Signal explicite `vr_inactive` (canal fiable)** : émis par le client VR sur retrait/mise en veille du casque (`xr_hidden`), fin de session WebXR (`xr_ended`), ou hors WebXR / hors `?desktop=1` sur `document.hidden` (`hidden`) et `pagehide` (`pagehide`).
2. **Perte du pair WebRTC (`onPeerDisconnected`)** : déconnexion réseau effective détectée par `PeerSession`.
3. **Watchdog d'inactivité VR (`VrInactivityGuard`)** : surveillance de l'absence de **pose** (`t: 'p'`) reçue sur le canal temps réel 30 Hz.

### Condition de déclenchement de `VrInactivityGuard`

`VrInactivityGuard.shouldPause(status, nowMs)` ne peut retourner `true` **que** si les trois conditions suivantes sont simultanément réunies :

- la partie est active : `status === 'playing'` (jamais en `waiting`, `ready`, `victory` ni `defeat`) ;
- la session **n'est pas** une session de bureau explicite (`desktopSession === false`, c'est-à-dire sans `?desktop=1`) ;
- le silence depuis le démarrage de `playing` ou depuis la dernière pose acceptée dépasse `VR_INACTIVITY_TIMEOUT_MS` (`2 500 ms`).

Tout message non-pose (`hello`, `vr_ready`) **ne rafraîchit plus** le compteur de silence après démarrage : seule une pose acceptée (`poseSeqGuard.accept(msg.seq)` → `inactivityGuard.onPoseReceived(nowMs)`) remet le compteur à zéro, dans les deux modes. Le passage de `waiting`/`ready` vers `playing` via `vr_ready` initialise la référence temporelle avec `onPlayingStarted(nowMs)`.

---

## 2. Différence fondamentale : casque VR réel vs simulateur de bureau

| Critère | Casque VR réel (sans `?desktop=1`) | Simulateur bureau (`?desktop=1`) |
| :--- | :--- | :--- |
| **Flux de pose côté client** | Émis en continu à **30 Hz** par la boucle `xrSession.requestAnimationFrame` tant que `xrSession.visibilityState !== 'hidden'`, **même si le joueur est immobile**. | Dépend d'un navigateur de bureau partagé entre deux onglets (throttling `rAF`/timers en arrière-plan) ; le joueur peut rester arrêté longtemps pour lire la carte ou réfléchir. |
| **Rôle de `VrActivityGuard.canEmitPose()`** | Retourne `true` en `'visible'` et `'visible-blurred'`, et `false` dès `'hidden'` (arrêt immédiat des poses en veille/retrait du casque). | Retourne `true` même lorsque `document.hidden === true` afin de maintenir le client actif lors des bascules d'onglets. |
| **Watchdog `VrInactivityGuard`** | **Actif (`2 500 ms`)** — protège contre un casque posé sur une table ou une coupure réseau muette. | **Désactivé** — ne met jamais la partie en pause pour absence de pose. |
| **Autres pauses (déconnexion WebRTC, `vr_inactive`)** | Actives. | Déconnexion WebRTC réelle toujours active. |

Le mécanisme réutilise **strictement** le drapeau existant `?desktop=1` (déjà affiché en permanence par le bandeau `Session de bureau — pause d’arrière-plan désactivée`). Aucun second drapeau ni heuristique automatique n'est créé.

---

## 3. Seuils retenus et justification

| Paramètre | Valeur | Justification |
| :--- | :--- | :--- |
| `VR_INACTIVITY_TIMEOUT_MS` (hors `?desktop=1`) | **`2 500 ms`** | À 30 Hz, `2 500 ms` correspondent à environ **75 poses consécutives perdues**. Ce seuil absorbe largement la gigue Wi-Fi et les pertes ponctuelles du `RTCDataChannel` non fiable (`ordered: false, maxRetransmits: 0`), tout en mettant rapidement la partie en pause si un casque est retiré/posé ou si le réseau coupe silencieusement, afin d'éviter que les fantômes ne tuent un joueur absent. |
| Watchdog en session de bureau (`?desktop=1`) | **Désactivé** (`shouldPause` → `false`) | Un humain qui lit la carte au simulateur ou qui bascule sur l'onglet hôte mobile ne doit jamais subir une pause artificielle toutes les 2,5 s. Un simple relèvement du seuil (ex. `5 000 ms`) reste arbitraire et insuffisant. |
| `waiting` / `ready` / `victory` / `defeat` | **Désactivé** (`shouldPause` → `false`) | Tant que la partie n'est pas en cours (`playing`), aucune pause d'inactivité n'a de sens ; la référence `activeSinceMs` est réinitialisée dès qu'on quitte `playing`. |

---

## 4. Ce que le mécanisme ne supprime pas

La pause d'inactivité n'est **pas** supprimée : elle reste pleinement active pour sa cible réelle (le casque WebXR sans `?desktop=1`). En revanche, la condition d'activation est déplacée pour :
- mesurer exclusivement la réception effective de **poses** à 30 Hz (et non la saisie clavier) ;
- garantir côté client VR l'émission continue des poses même immobile en session XR active (avec coupure sur `xr_hidden` et `xr_ended`) ;
- exempter explicitement la session de bureau (`?desktop=1`).
