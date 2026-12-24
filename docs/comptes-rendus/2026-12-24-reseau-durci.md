# Compte-rendu — Phase E : durcissement réseau P2P et verrouillage du découpage (24/12/2026)

Branche : `feat/reseau-durci` (base `main` = `5a9e785`).

## 1. Défauts corrigés et gardes ajoutés

| Défaut initial | Correction / constante nommée | Fichier | Tests |
| :--- | :--- | :--- | :--- |
| Décodeur sans bornes sémantiques (`ghosts`, `pelletsMask`, `pelletIndex`, `totalCount`, `yaw`, `seq`) | Constantes exportées et documentées : `MAX_PROTOCOL_GHOSTS = 16`, `MAX_PROTOCOL_PELLETS = 4096`, `MAX_PROTOCOL_SEQ = 0x7fff_ffff`, `MAX_PROTOCOL_ABS_YAW = 2 * Math.PI`, `MAX_PROTOCOL_CODE_LENGTH = 16`, `MAX_PROTOCOL_GHOST_ID_LENGTH = 64`, `MAX_PROTOCOL_SLIDERS = 16`, `MAX_PROTOCOL_MESSAGE_BYTES = 64 * 1024`. Vérification hexadécimale et longueur de `pelletsMask <= ceil(pelletsTotal / 4)`. Troncature de sécurité dans `decodePelletsMask`. Indices `pelletIndex` et `movedPellets` entiers dans `[0, total)`. Rejet sans exception. | `src/net/protocol.ts` | `tests/protocol.test.ts` |
| `hello` insuffisamment vérifié côté hôte (pas de log, pas de vérification de rôle ni d'unicité du pair) | Refus explicite avec `console.warn` si `msg.code !== this.roomCode`, si `msg.role` n'est pas `'vr'` ou `'sim'`, ou si un autre pair actif est déjà connecté. `onPeerConnected` / `onPeerDisconnected` filtrent aussi sur `activePeerId`. | `src/mobile/MobileApp.ts` | `tests/helloAuth.test.ts` |
| Messages Trystero et `onPeerJoin` non rattachés au pair actif | Les handlers `reliable`, `realtime-fb` et `RTCDataChannel` ignorent tout message dont l'émetteur n'est pas `activePeerId`. Un `onPeerJoin` secondaire est ignoré avec `console.warn` sans écraser `activePeerId`. `peerId` est transmis aux callbacks `onReliableMessage` / `onRealtimeMessage`. | `src/net/peerSession.ts` | `tests/peerSessionHardening.test.ts` |
| Callbacks appelables après `leave()` | Garde `if (this.disposed) return;` en tête de tous les handlers Trystero et listeners DataChannel (`open`, `message`, `error`, `close`, timer de repli). Conservation et appel de toutes les fonctions de désabonnement `Unsubscribe` dans `leave()`. | `src/net/peerSession.ts` | `tests/peerSessionHardening.test.ts` |
| Absence de contre-pression sur `sendRealtime` | Constante `REALTIME_MAX_BUFFERED_BYTES = 64 * 1024` : si `dc.bufferedAmount > 64 Ko`, l'envoi est sauté (sans repli sur l'action Trystero, qui saturerait la même association SCTP). | `src/net/peerSession.ts` | `tests/peerSessionHardening.test.ts` |
| Timeout non réarmé après déconnexion (`waiting_peer` infini) | Constante `RECONNECT_TIMEOUT_MS = 30000` : réarmement systématique dans `onPeerLeave` vers un état `error` explicite (annulé si le pair revient). Ajout d'un bouton « Réessayer » sur la bannière d'erreur mobile (`#btn-retry-net`) et VR (`#btn-vr-retry`). | `src/net/peerSession.ts`, `src/mobile/MobileApp.ts`, `src/mobile/mobileTemplate.ts`, `src/vr/VrDom.ts`, `src/vr/VrApp.ts` | `tests/peerSessionHardening.test.ts`, `tests/helloAuth.test.ts` |
| Aucune garde CI contre une régression du découpage de bundle | Script `scripts/check-bundle-split.mjs` exécuté dans `.github/workflows/ci.yml` après `npm run build` : refuse tout `<link rel="modulepreload">` VR/three.js dans `dist/index.html` et tout import statique vers `VrApp`/three.js depuis le chunk d'entrée ou `MobileApp`. | `scripts/check-bundle-split.mjs`, `.github/workflows/ci.yml` | `tests/checkBundleSplit.test.ts` |

## 2. Ajustements factuels par rapport à la consigne

- **Plafond `MAX_PROTOCOL_GHOSTS = 16` (et non `4`)** : `LEVEL_GHOSTS` dans `src/sim/ghosts.ts` produit déjà 5 fantômes aux niveaux 2–4 et 7 fantômes au niveau 5. Une borne à 4 aurait rejeté les snapshots valides des niveaux 2 à 5 ; 16 offre une marge explicite tout en bloquant l'abus (10 000 entrées rejetées).
- **Rôles autorisés dans `hello` : `'vr'` et `'sim'`** : `VrApp.ts` transmet `role: this.mode` (`'vr'` pour le casque WebXR, `'sim'` pour le simulateur bureau `?mode=sim`). Refuser `'sim'` aurait cassé le mode simulateur lié depuis l'interface mobile. Tout autre rôle reste rejeté par le décodeur et par `MobileApp`.
- **Emission de `welcome` conservée sur `onPeerConnected`** : la suite existante (`tests/mobileAppGestures.test.ts`) et le flux de reprise actuel l'attendent dès la connexion du pair actif (déjà protégé contre un second pair par `PeerSession` et `MobileApp`).

## 3. Vérification du découpage du bundle

Le mécanisme `await import('./vr/VrApp.ts')` dans `src/main.ts` n'a pas été modifié.

Sortie de `node scripts/check-bundle-split.mjs` sur le build final (tailles binaires en Ko / gzip) :

```text
[check-bundle-split] OK : VrApp / three.js isolés hors du chemin critique mobile.
  - MobileApp-BYfcbziu.js: 38.18 Ko (gzip 11.96 Ko)
  - VrApp-C5-ebXrO.js: 641.42 Ko (gzip 164.11 Ko)
  - dist-Bs9gTUbn.js: 10.33 Ko (gzip 3.93 Ko)
  - index-DIYHUSbM.js: 46.86 Ko (gzip 16.67 Ko)
  - rope-CRaUndd6.js: 164.89 Ko (gzip 57.64 Ko)
```

Total chemin critique mobile (`index` + `MobileApp` + `rope`/Trystero) : **249,93 Ko brut** (**86,27 Ko gzip** — soit les ~248 Ko de référence en taille brute avant ces gardes ; **les tailles gzip exactes sont reportées ci-dessus**). Le chunk `VrApp-C5-ebXrO.js` (three.js) est **totalement absent** du chemin critique mobile.

## 4. Résultats de validation

- `npm run lint` : vert.
- `npm test` : **32 fichiers, 202 tests verts** (190 initiaux + 12 nouveaux tests).
- `npm run build` : vert (`tsc --noEmit && vite build`).
- `node scripts/check-bundle-split.mjs` : vert (et vérifié en échec sur `dist` fabriqué avec `modulepreload` ou import statique VR).

## 5. Non vérifié

Test réel sur réseau mobile NAT strict / deux téléphones physiques et vérification de l'affichage du bouton « Réessayer » en casque WebXR.
