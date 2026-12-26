# Session de bureau (`?desktop=1`) et gestion de visibilité WebXR

Ce document décrit le drapeau explicite **session de bureau**, son périmètre exact, ce qu'il ne modifie pas, la raison pour laquelle il n'est jamais déduit automatiquement, ainsi que la distinction appliquée en session WebXR réelle.

---

## 1. Le drapeau `?desktop=1`

- **Paramètre d'URL** : `desktop=1` (constantes `DESKTOP_SESSION_PARAM = 'desktop'`, `DESKTOP_SESSION_VALUE = '1'` dans `src/sessionPolicy.ts`).
- **Valeur par défaut** : **désactivé** (`false`).
- **Activation stricte** : `parseDesktopSessionFlag` ne retourne `true` que si `params.get('desktop') === '1'`. Les valeurs `0`, `false`, `true`, vide ou l'absence du paramètre retournent toutes `false`.
- **Interface d'accueil** : une case à cocher **« Mode session de bureau (`?desktop=1`) — tester à deux onglets sur un même écran »** permet d'ajouter ou retirer `desktop=1` sur les liens des trois modes (`mobile`, `vr`, `sim`). Elle est **décochée par défaut**.
- **Propagation hôte → simulateur** : sur l'écran hôte mobile (`MobileApp`), le bouton **« Ouvrir la vue du coureur »** construit son URL via `buildModeUrl` et propage `&desktop=1` **uniquement** si l'hôte a lui-même été lancé avec `?desktop=1`.
- **Indicateur visuel obligatoire** : lorsque le mode est actif, un bandeau discret reste affiché en permanence en haut de l'écran (côté hôte **et** côté client) :
  > **Session de bureau — pause d’arrière-plan désactivée**

---

## 2. Ce que le mode change exactement

| Aspect | Mode normal (sans `?desktop=1`, référence mobile/casque) | Session de bureau (`?desktop=1`) |
| :--- | :--- | :--- |
| Hôte : `document.hidden === true` | Met la simulation en pause (`host_status { paused: true, reason: 'background' }`), relâche le doigt, bloque `stepSimulation` et affiche le bouton **Reprendre la partie**. | **Ne met pas en pause** : la simulation continue de tourner. |
| Hôte : `pagehide` | Met la simulation en pause. | **Ne met pas en pause**. |
| Hôte : boucle lorsque l'onglet est masqué | Suspendue avec `requestAnimationFrame`. | Relais par `setInterval` à `33 ms` (~30 Hz) tant que l'onglet est masqué (`startBackgroundTicker` / `stopBackgroundTicker`) afin de continuer à simuler et émettre les snapshots. |
| Hôte : watchdog d'inactivité VR | `2 500 ms` (`VR_INACTIVITY_TIMEOUT_MS`), mesuré exclusivement sur la réception de poses à 30 Hz. | **Désactivé** (`VrInactivityGuard` retourne `false` en `?desktop=1`) — voir [`docs/inactivite-pause.md`](inactivite-pause.md). |
| Client VR/Sim : `document.hidden === true` (hors XR) | Envoie `vr_inactive { reason: 'hidden' }`, ce qui met la partie en pause côté hôte. | **N'envoie pas `vr_inactive`**. |
| Client VR/Sim : `pagehide` (hors XR) | Envoie `vr_inactive { reason: 'pagehide' }`. | **N'envoie pas `vr_inactive`**. |
| Client VR/Sim : maintien de session en onglet masqué | Aucun. | Keepalive envoyant la pose courante toutes les `400 ms` (`DESKTOP_BG_KEEPALIVE_MS`) tant que la partie est en `playing` et l'onglet masqué, afin d'éviter un déclenchement du watchdog hôte. |
| Client VR/Sim : watchdog de silence hôte | `1 600 ms` (`HOST_STALE_TIMEOUT_MS`). | `4 000 ms` (`HOST_STALE_TIMEOUT_DESKTOP_MS`). |
| Bandeau d'interface | Absent. | Bandeau permanent `Session de bureau — pause d’arrière-plan désactivée`. |

---

## 3. Ce que le mode ne change **pas**

Le mode session de bureau n'affaiblit ni le gameplay ni les protections réseau :
- **Démarrage conditionné** : la simulation démarre toujours en `waiting` et n'avance qu'après réception de `vr_ready`.
- **Règles de simulation** : physique, déplacements, cône de vision, fantômes, doigt géant, énergie, vies, pastilles et victoire/défaite sont rigoureusement identiques.
- **Déconnexion WebRTC réelle** : `onPeerDisconnected` met toujours la partie en pause sans réinitialiser la progression.
- **Inactivité VR hors session de bureau** : le watchdog hôte (`VrInactivityGuard`, `2 500 ms` sans pose en `playing`) reste pleinement actif sur casque réel (sans `?desktop=1`). En session de bureau (`?desktop=1`), il est désactivé pour permettre à un testeur de s'arrêter lire la carte — détail dans [`docs/inactivite-pause.md`](inactivite-pause.md).
- **Cycle de vie WebXR** : en session `immersive-vr`, la fin de session (`xr_ended`) et le passage de `xrSession.visibilityState` à `'hidden'` (`xr_hidden`) mettent toujours la partie en pause.
- **Comportement par défaut** : sans `?desktop=1`, rien ne change par rapport à la protection anti-veille mobile existante.

---

## 4. Pourquoi ce mode n'est **pas** déduit automatiquement

La protection « hôte en arrière-plan » existe pour empêcher qu'une partie continue à tourner et tue le joueur lorsqu'un utilisateur réel verrouille son téléphone ou change d'application. Une détection heuristique automatique serait dangereuse :
1. **User-Agent / « mode bureau » navigateur** : beaucoup de tablettes Android/iOS et certains navigateurs mobiles exposent un User-Agent de bureau.
2. **Taille d'écran / viewport** : un téléphone en paysage haute densité, une tablette ou une fenêtre fractionnée peut dépasser les seuils d'un bureau.
3. **Absence de tactile / présence de souris** : un smartphone avec accessoire ou un casque VR ne garantit pas un usage de test à deux onglets.
4. **État de visibilité (`document.visibilityState`)** : en déduire un mode bureau reviendrait à désactiver la pause au moment exact où elle doit se déclencher.

Exiger un drapeau explicite (`?desktop=1`) **et** l'afficher en permanence par un bandeau garantit qu'un utilisateur réel sur téléphone ou casque ne peut pas perdre cette sécurité par accident, et qu'un testeur ne peut pas confondre ce comportement avec une panne.

---

## 5. Cas WebXR réel (`VrActivityGuard`)

En session `immersive-vr` sur un casque, le cycle de vie de l'onglet navigateur (`document.visibilityState`, `window.blur`, `pagehide`) ne reflète pas de façon fiable l'état réel de la session immersive. `VrActivityGuard` (`src/sessionPolicy.ts`) applique donc les règles suivantes dès qu'une session WebXR est démarrée (`onXrSessionStart`) :

| Événement | En session XR active | Hors session XR (sans `?desktop=1`) |
| :--- | :--- | :--- |
| `window.blur` (perte de focus de l'onglet) | **Ignoré** (`null`) | **Ignoré** (`null`) |
| `document.visibilityState === 'hidden'` | **Ignoré** (`null`) | Pause (`vr_inactive { reason: 'hidden' }`) |
| `pagehide` | **Ignoré** (`null`) | Pause (`vr_inactive { reason: 'pagehide' }`) |
| `xrSession.visibilityState === 'visible-blurred'` (menu/superposition système) | **Maintenu actif** (`null`) | — |
| `xrSession.visibilityState === 'hidden'` (casque retiré / mise en veille) | Pause (`vr_inactive { reason: 'xr_hidden' }`) | — |
| `xrSession` `'end'` (perte / fermeture de session XR) | Pause (`vr_inactive { reason: 'xr_ended' }`) | — |

Une fois la session XR terminée, la protection standard sur `document.visibilityState` et `pagehide` redevient immédiatement active.
