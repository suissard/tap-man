# Compte-rendu — Design mobile et retours gratifiants (26 décembre 2026)

La simulation et le protocole réseau ne changent pas : tout est de l'affichage, du son et des vibrations côté hôte mobile.

## Fantômes

- `src/mobile/ghostPainter.ts` redessine le SVG fourni sur le canvas, dans son repère 120 × 120 : drap ondulant, flottement, clignement, regard, inclinaison, écrasement.
- `src/mobile/ghostSvg.ts` en donne la version DOM (accueil, salon, fin de partie).
- Le Traqueur garde les couleurs d'origine. Les autres ont leur teinte et parfois un accessoire : éclairs (Électrique), bandeau (Aveugle), masque (Voleur), nœud (Jumeaux).
- L'expression suit l'état : colère, fureur, peur (Super-Gomme, plaqué, gonflé), timidité, étourdissement.
- **Règle à préserver** : `isGhostRevealed` décide de ce que la carte peut montrer. Le Spectre et le Mime caché ne produisent aucun effet, et le Mime déguisé passe par le même `drawPellet` que les pastilles.

## Récompenses

- `MobileFeedback` traduit les `SimEvent` en éclats (`MapEffects`), sons (`rewardSounds.ts`), vibrations et rebonds du HUD.
- Série de pastilles (`combo.ts`) : 3 s de temps de jeu pour enchaîner ; la note monte à chaque pastille. Aucun effet sur l'équilibrage.
- Fin de partie : 1 à 3 étoiles selon les vies restantes, meilleure série, temps, confettis.
- La meilleure série n'est pas sauvegardée : elle repart de zéro si la page est rechargée.

## Interface

- HUD compact, jauge d'énergie en bas près du pouce, salon d'attente avec le code en grand, disposition dédiée au téléphone couché.
- L'anneau d'énergie autour du doigt dépasse du pouce.
- `prefers-reduced-motion` coupe secousses, particules, confettis et rebonds.

## Vérification

- Partie réelle hôte + simulateur VR en P2P, dans Chrome : salon, démarrage, pastilles, dégâts, doigt, sans erreur JavaScript.
- Rendu : environ 0,5 ms par image sur ordinateur. **Non mesuré sur un vrai téléphone** ; vibrations et sons à confirmer sur appareil.

Captures (états mis en scène) : `captures/2026-12-26-salon-mobile.png`, `captures/2026-12-26-jeu-mobile.png`.
