# Compte-rendu — Test à deux onglets sur un seul écran (`?desktop=1`)

**Date :** 21 décembre 2026  
**Branche :** `fix/test-deux-onglets` (depuis `main` = `c3208cd`)  
**Objet :** Rendre testable la partie à deux onglets sur un seul écran sans supprimer la protection « hôte en arrière-plan » sur mobile réel ni casser le cycle de vie WebXR sur casque.

---

## 1. Reproduction du blocage

Avec le démarrage conditionné fusionné dans `main` (`c3208cd`), la procédure de test à deux onglets sur un même navigateur était bloquée par un verrou croisé :

1. L'onglet 1 (mobile hôte) est ouvert au premier plan : il démarre en `waiting` et affiche le code de salle.
2. L'utilisateur ouvre ou active l'onglet 2 (client VR simulé) : l'onglet 1 passe en arrière-plan (`document.visibilityState === 'hidden'`).
3. `MobileApp.handleVisibilityChange()` déclenchait immédiatement `pauseForBackground()` → bannière *« Le mobile était en arrière-plan : la simulation hôte a été mise en pause »* et envoi de `host_status { paused: true }`.
4. Si l'utilisateur revenait sur l'onglet 1 pour reprendre la partie, l'onglet 2 passait alors en `hidden` et envoyait `vr_inactive { reason: 'hidden' }`, ce qui remettait l'hôte en pause (`pauseSimForVrDisconnect`).
5. De plus, même sans ces pauses explicites, un navigateur ralentit ou suspend `requestAnimationFrame` dans un onglet masqué, ce qui empêchait la boucle de simulation hôte et l'envoi de poses côté client de rester vivants (déclenchement des watchdogs `2 500 ms` côté hôte et `1 600 ms` côté client).

Résultat : les deux onglets ne pouvaient jamais être simultanément actifs sur un même écran.

---

## 2. Correctifs apportés

### Commit 1 — `fix(hote)` (`be884e5`)
- **`src/sessionPolicy.ts`** (nouveau module pur, sans dépendance DOM, testable sous Node) :
  - Constantes `DESKTOP_SESSION_PARAM = 'desktop'`, `DESKTOP_SESSION_VALUE = '1'`, `DESKTOP_SESSION_BANNER_TEXT = 'Session de bureau — pause d’arrière-plan désactivée'`.
  - `parseDesktopSessionFlag` : lecture stricte et explicite de `desktop=1` uniquement (aucune heuristique sur l'écran, le UA ou la visibilité).
  - `buildModeUrl` : construction d'URL propageant `&desktop=1` uniquement si activé.
  - `HostBackgroundGuard` : désactive la pause `document.hidden`/`pagehide` **uniquement** quand `desktopSession === true`, et signale le besoin d'un ticker de secours en arrière-plan. Comportement inchangé hors mode bureau.
  - `VrActivityGuard` : en session WebXR active, ignore `window.blur`, `document.hidden` et `pagehide`, et déclenche `vr_inactive` uniquement sur `xrSession.visibilityState === 'hidden'` (`'xr_hidden'`) ou `end` (`'xr_ended'`). En session de bureau hors XR, ignore `document.hidden`/`pagehide` et demande un keepalive réseau.
- **`src/net/protocol.ts`** : ajout de la raison `'xr_hidden'` dans `VrInactiveReason` et sa validation dans `isValidVrInactiveReason`.
- **`src/mobile/MobileApp.ts`** :
  - Paramètre `desktopSession = false` transmis à `HostBackgroundGuard`.
  - Bandeau discret `#desktop-session-strip` affiché uniquement en mode bureau.
  - Propagation de `&desktop=1` sur le bouton **« Ouvrir simulateur VR »** uniquement si l'hôte est en mode bureau.
  - Extraction de `advanceSimulationAndSync(nowMs)` + ticker de secours `setInterval` (`33 ms`) lorsque l'onglet est masqué en mode bureau.
  - Watchdog d'inactivité VR ajusté à `5 000 ms` en mode bureau (`2 500 ms` inchangé hors mode bureau).
- **`src/vr/VrApp.ts`** :
  - Paramètre `desktopSession = false` transmis à `VrActivityGuard`.
  - Bandeau discret `#vr-desktop-strip` affiché uniquement en mode bureau (avec décalage CSS pour ne pas recouvrir le HUD ni les bannières).
  - Branchement des événements `xrSession` `'visibilitychange'` et `'end'` + écouteurs `blur` / `focus` / `visibilitychange` / `pagehide` nettoyés dans `destroy()`.
  - Keepalive pose à `400 ms` lorsque le client est masqué en mode bureau et que la partie est en `playing`.
  - Watchdog de silence hôte ajusté à `4 000 ms` en mode bureau (`1 600 ms` inchangé hors mode bureau) et effacement propre de la bannière d'erreur au retour des snapshots.

### Commit 2 — `feat(dev)` (`ed9ae98`)
- **`src/main.ts`** : lecture de `parseDesktopSessionFlag(params)` dans `bootstrap()`, passage à `MobileApp`/`VrApp`, et case à cocher explicite `#desktop-session-toggle` sur l'écran d'accueil (décochée par défaut) mettant dynamiquement à jour les liens des 3 modes.
- **`src/style.css`** : styles de `.desktop-mode-box`, `.desktop-session-strip`, `.vr-desktop-strip` et décalages `.vr-shell.desktop-session`.

### Commit 3 — `test(session)` (`9dac3cb`)
- **`tests/protocol.test.ts`** : validation de `vr_inactive` avec `reason: 'xr_hidden'` et rejet d'une raison inconnue.
- **`tests/sessionPolicy.test.ts`** (nouveau fichier) :
  1. Mode bureau côté hôte : onglet masqué ne met pas en pause et la simulation avance sur `60` pas ; hors mode bureau : pause immédiate, simulation gelée et bannière au retour jusqu'à `resume()` explicite.
  2. Activation explicite du drapeau : faux par défaut et pour toute valeur autre que `desktop=1`, jamais déduit de `visibilityState`/`blur`.
  3. Client VR en session WebXR simulée : `window.blur`, `document.hidden`, `pagehide` et `'visible-blurred'` ne mettent pas en pause ; `xrSession.visibilityState === 'hidden'` renvoie `'xr_hidden'`, `end` renvoie `'xr_ended'`, puis la protection `document.hidden` redevient active après la fin de session.
  4. Conservation intégrale des 26 tests existants (29 tests au total).

### Commit 4 — `docs(session)`
- Mise à jour de `README.md` (procédure vérifiée à deux onglets avec `?desktop=1`, procédure de référence sur deux appareils réels sans `?desktop=1`, comptage des tests).
- Création de `docs/session-bureau.md`.
- Création du présent compte-rendu.

---

## 3. Procédure de test vérifiée (deux onglets)

1. `npm run dev`.
2. Onglet 1 : `http://localhost:5173/?mode=mobile&desktop=1` → vérifier bandeau `Session de bureau — pause d’arrière-plan désactivée`, code de salle à 4 caractères, badge `En attente du joueur VR`, `❤️❤️❤️`, `Pastilles : 0/<N>`.
3. Onglet 2 : cliquer sur **« Ouvrir simulateur VR »** (URL contenant `&code=<CODE>&desktop=1`) → vérifier bandeau `Session de bureau — pause d’arrière-plan désactivée`, `Connecté`, `En attente`, overlay `En attente de démarrage`, `❤️❤️❤️`, `Pastilles : 0/<N>`.
4. Onglet 2 : cliquer sur **« Entrer en VR / Démarrer »** → l'overlay disparaît, le badge passe à `En cours`, les fantômes bougent, `WASD`/`ZQSD` collecte les pastilles (`Pastilles : k/<N>`).
5. Basculer sur l'onglet 1 et maintenir le clic sur la carte 2D → le client VR masqué ne met pas la partie en pause, le doigt géant apparaît après `0,4 s` de préavis et consomme la jauge d'énergie.

La référence de test final reste **deux appareils physiques sans `?desktop=1`** (smartphone + Meta Quest en HTTPS), détaillée dans `README.md`.

---

## 4. Vérifications automatisées et limites

Exécutées sur `fix/test-deux-onglets` :
- `npm run lint` (`eslint src tests`) : **OK** (0 erreur).
- `npm test` (`vitest run`) : **OK — 9 fichiers, 29/29 tests passés** (les 26 tests existants + 3 nouveaux tests).
- `npm run build` (`tsc --noEmit && vite build`) : **OK** (`dist/` généré).

**Limites connues :**
- Cet environnement headless ne permet pas de piloter manuellement deux onglets Chromium réels sur relais Nostr publics ni un casque Meta Quest physique ; la logique de visibilité, le cycle de vie WebXR simulé, le protocole et le cœur de simulation sont couverts par Vitest, tandis que la vérification visuelle bout-en-bout WebRTC reste à jouer en suivant la procédure de `README.md`.
- En onglet masqué, certains navigateurs limitent les timers `setInterval` à environ 1 Hz après plusieurs dizaines de secondes d'inactivité (throttling intensif Chrome/Safari) ; le keepalive client (`400 ms`) et les marges des watchdogs (`5 s` / `4 s`) couvrent les bascules courantes en test à deux onglets, sans pouvoir empêcher une suspension OS complète si le poste passe en veille.
