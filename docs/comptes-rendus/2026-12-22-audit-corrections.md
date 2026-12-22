# Compte-rendu — Audit et corrections (22/12/2026)

## Bugs corrigés

| Problème constaté | Correction | Test |
| :--- | :--- | :--- |
| Position hôte et casque définitivement divergentes après une coupure, un doigt posé sur le joueur ou un contact fantôme | `RemotePoseGate` + `poseEpoch` | `poseGate`, `hostClientIntegration` |
| Doigt posé sur un joueur debout : éjection | Ralentissement, sans déplacement forcé | `extras` |
| Yaw faux après une rotation par paliers | Yaw = casque + décalage des paliers | `vrInput` |
| Marcher dans la pièce ne déplaçait pas le joueur | `src/vr/locomotion.ts` (Phase D), avec collisions | `roomscale`, `hostClientIntegration` |
| Taille calibrée écrasée par l'hôte | Posture maîtrisée par le client | `hostClientIntegration` |
| Boutons « Reprendre » visibles à tort (`.hidden` sans effet) | Règle CSS globale | vérifié au navigateur |
| Géométries GPU non libérées à chaque manche (8 → 43 après 5 relances) | `disposeObjectTree` (20 → 11 après 5 relances) | `vrClient` |
| Messages (pause, erreur, fin) invisibles dans le casque | `XrPromptPanel` | `vrClient` |

## Ajouts

Trois niveaux, trois fantômes, cinq bonus, balise, audio spatialisé, QR code, reprise après rechargement, TURN facultatif, déploiement Pages optionnel, Three.js chargé uniquement côté VR.

## Vérifications

- Lint, types, build et suite Vitest. Réintroduire trois des anciens bugs fait bien échouer les tests.
- Partie P2P réelle entre deux cadres d'un même navigateur, niveau 3 : écart nul après marche et après doigt posé sur le joueur ; QR code, audio et reprise après rechargement fonctionnels.

## Non vérifié

Casque réel, téléphone réel, réseau 4G/5G, serveur TURN, workflow de déploiement. À contrôler en priorité dans le casque : confort de la marche réelle, calibrage, lisibilité des messages, volume des sons, équilibrage des niveaux 2 et 3.
