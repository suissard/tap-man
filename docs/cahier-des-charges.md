# Cahier des Charges : Projet « Finger Maze » (Titre de travail)
**Jeu coopératif asymétrique en Web App (WebXR & Mobile — Architecture P2P WebRTC)**

---

## 1. Présentation générale

### 1.1 Concept
Un jeu d'arcade coopératif asymétrique inspiré de *Pac-Man* réunissant deux joueurs sur navigateur web, sans installation d'application et **sans serveur de jeu dédié** :
* **Le Joueur VR (Le Coureur) :** Plongé à la première personne dans un labyrinthe aux murs hauts. Sa vision est limitée et l'ambiance est tendue.
* **Le Joueur Mobile (La Main / Le Stratège) :** Observe l'intégralité du labyrinthe en vue de dessus sur son smartphone, incluant le cône de vision en temps réel du joueur VR. Il guide son allié à la voix et interagit physiquement avec l'arène grâce à son écran tactile.

### 1.2 Piliers de l'expérience
1. **Accessibilité immédiate & Sans serveur (Web App P2P) :** Connexion directe entre le smartphone et le casque VR via navigateur (Meta Quest Browser, Safari, Chrome) grâce à WebRTC et un simple code de salle à 4 caractères.
2. **Interaction physique et comique :** Chaque pression sur l'écran mobile fait descendre un **doigt géant** du ciel dans le monde VR. Le joueur VR doit physiquement **s'accroupir** pour passer dessous.
3. **Interdépendance totale :** Le joueur mobile a l'information visuelle mais dépend du joueur VR pour collecter les ressources qui alimentent ses pouvoirs.

---

## 2. Spécifications de gameplay

### 2.1 Rôle du Joueur VR (WebXR)
* **Déplacement :** Joystick du contrôleur (déplacement fluide avec option de vignettage anti-cinétose) combiné au déplacement physique dans la pièce (*room-scale*).
* **Mécanique d'accroupissement :** Le système calibre la taille debout du joueur au lancement. Lorsque la hauteur du casque passe sous un seuil défini (ex. $70\%$ de la taille initiale), le joueur passe en posture accroupie, réduisant sa vitesse de déplacement de $40\%$ mais lui permettant de passer sous le doigt géant.
* **Audio spatialisé :** Les fantômes émettent des sons directionnels (3D) permettant de les repérer à l'oreille.
* **Objectif :** Ramasser toutes les pastilles du niveau pour débloquer la sortie tout en évitant les fantômes.

### 2.2 Rôle du Joueur Mobile (Web Tactile)
* **Affichage :** Carte complète du labyrinthe en vue de dessus, position des pastilles, des bonus, des fantômes et **cône de vision dynamique** du joueur VR.
* **Le Doigt Géant (Maintenir appuyé) :**
  * Fait apparaître une ombre grandissante au sol en VR ($0,4\text{ s}$ de préavis), puis fait descendre un doigt géant.
  * **Sur un fantôme :** L'écrase ou le plaque au sol, le ralentissant fortement ou l'immobilisant.
  * **En barrage de couloir :** Bloque les fantômes de taille normale tout en laissant le joueur VR se faufiler accroupi dessous.
  * **Friendly Fire :** Poser le doigt sur le joueur VR l'oblige à s'accroupir (ralentissement) et bloque sa vue vers le haut.
* **Balise de guidage (Tap rapide) :** Crée un faisceau lumineux temporaire ($3\text{ s}$) visible au-dessus des murs en VR pour indiquer une direction.
* **Jauge d'énergie :** Maintenir le doigt consomme une jauge. Elle se recharge **uniquement** lorsque le joueur VR ramasse des pastilles (ou très lentement au repos pour éviter tout blocage).

### 2.3 Conditions de victoire et de défaite
* **Victoire :** Toutes les pastilles du niveau sont collectées (ou le portail de sortie est atteint après collecte).
* **Défaite :** Le joueur VR perd ses 3 points de vie (un contact avec un fantôme retire 1 vie et déclenche $2\text{ s}$ d'invulnérabilité + recul).

---

## 3. Bestiaire : Les Fantômes

Chaque fantôme est conçu pour solliciter une facette différente de la coopération entre le mobile et la VR.

| Nom | Apparence & Comportement | Interaction avec le Doigt / Cône de vision | Stratégie de contre |
| :--- | :--- | :--- | :--- |
| **1. Le Traqueur** *(Rouge)* | Poursuit directement le joueur VR par le chemin le plus court. Vitesse moyenne. | Complètement bloqué par le doigt géant posé dans un couloir. | Le joueur mobile crée un « barrage sélectif » : le joueur VR passe accroupi dessous pendant que le Traqueur reste coincé. |
| **2. Le Rampant** *(Vert)* | Petit fantôme bas qui se déplace au ras du sol. Rapide dans les lignes droites. | **Passe sous le doigt géant** s'il est posé en barrage ! | Le joueur mobile doit le cibler *directement* avec un appui précis pour l'écraser sur place, ou guider le joueur VR vers un virage serré. |
| **3. Le Timide / L'Ange** *(Blanc)* | Très rapide lorsqu'il n'est pas observé, mais se fige instantanément s'il est regardé. | **Se fige dès qu'il entre dans le cône de vision** du joueur VR. Insensible au doigt tant qu'il est figé. | Le joueur mobile surveille les angles morts du cône de vision et crie au joueur VR de se retourner pour le bloquer. |
| **4. L'Électrique** *(Jaune)* | Patrouille autour des bonus et des zones riches en pastilles. Émet des arcs électriques. | **Contre le joueur mobile :** poser le doigt dessus provoque une décharge qui désactive le tactile pendant $3\text{ s}$ (vibration forte). | Le joueur mobile ne doit jamais le toucher ; il doit guider le joueur VR pour le contourner ou utiliser un bonus offensif. |
| **5. Le Spectre** *(Violet)* | Se déplace lentement et traverse parfois les murs fins. | **Invisible sur l'écran mobile** (ne provoque qu'un léger grésillement dans sa zone). Visible uniquement en VR. | Inverse la dynamique : c'est le joueur VR qui décrit où se trouve le Spectre pour que le joueur mobile pose son doigt « à l'aveugle ». |

---

## 4. Système de Bonus et Malus

### 4.1 Bonus (Visibles sur mobile, ramassés en VR)
Les bonus apparaissent périodiquement dans le labyrinthe. Le joueur mobile doit guider le joueur VR vers eux.

* **Super-Gomme (Chasseur) :** Pendant $10\text{ s}$, les fantômes deviennent bleus et fuient. Le joueur VR peut foncer dedans pour les renvoyer à leur point de départ et regagner un peu d'énergie mobile.
* **Doigt Titanesque (Buff Mobile) :** Pendant $10\text{ s}$, la jauge d'énergie ne se vide plus et le doigt géant devient deux fois plus large (idéal pour bloquer deux couloirs adjacents).
* **Grenade Flash / Leurre :** Objet que le joueur VR saisit en main et lance dans un couloir. Attire tous les fantômes proches pendant $5\text{ s}$ avant de les aveugler brièvement.
* **Vision Rayon-X :** Pendant $8\text{ s}$, le joueur VR voit la silhouette des fantômes et des bonus à travers les murs, soulageant temporairement le joueur mobile.
* **Téléporteur de secours :** Permet au joueur VR de traverser le mur devant lui (une utilisation), utile s'il est pris en tenaille.

### 4.2 Malus & Pièges environnementaux
Des éléments perturbateurs qui maintiennent la pression et forcent l'adaptation.

* **Tache d'Encre (Malus Mobile) :** Déclenchée si le joueur VR marche sur un piège ou se fait toucher. De l'encre noire masque $40\%$ de l'écran mobile. Le joueur mobile doit **frotter son écran** pour nettoyer — ce qui fait balayer frénétiquement le doigt géant dans le ciel en VR !
* **Flaque Gluante (Piège au sol) :** Invisible en VR (ou très discrète), mais bien visible sur la carte mobile. Ralentit fortement le joueur VR s'il marche dedans.
* **Brouillage de Cône (Malus Mobile) :** Un événement temporaire ($6\text{ s}$) fait disparaître le cône de vision VR sur l'écran mobile, obligeant les joueurs à communiquer leur orientation à la voix.
* **Surchauffe du Doigt :** Si le joueur mobile vide entièrement sa jauge d'énergie, le doigt reste bloqué en l'air (indisponible) pendant $4\text{ s}$ le temps de refroidir.

---

## 5. Architecture Technique (Web App 100 % Statique & WebRTC)

### 5.1 Stack technologique recommandée
* **Hébergement :** Site 100 % statique (ex. GitHub Pages, Netlify, Vercel) — **aucun backend à coder ni à héberger**.
* **Moteur 3D / Rendu :**
  * **Client VR :** `Three.js` (ou `Babylon.js`) avec l'API native **WebXR Device API**. Permet un contrôle fin des performances ($72$ à $90\text{ FPS}$ requis en VR) et l'accès direct à la hauteur du casque (`camera.position.y`).
  * **Client Mobile :** `HTML5 Canvas 2D` (ou `Three.js` en vue orthographique) pour une réactivité tactile maximale et une faible consommation de batterie.
* **Réseau P2P (WebRTC) :**
  * **Transport des données :** `RTCDataChannel` configuré en mode **non-ordonné / non-fiable** (`ordered: false, maxRetransmits: 0`) pour les positions en temps réel (faible latence type UDP), couplé à un second canal **fiable** pour les événements critiques (ramassage de bonus, perte de vie, début/fin de partie).
  * **Signaling sans serveur dédié :** Utilisation d'une bibliothèque comme **`Trystero`** (qui utilise des relais publics MQTT, BitTorrent ou Nostr pour mettre en relation les deux navigateurs via un simple code de salle) ou **`PeerJS`** (serveur de signalisation public gratuit). Une fois la connexion établie, tout transite directement entre le mobile et le casque.
  * **Chat vocal intégré (Optionnel) :** WebRTC permet d'ajouter gratuitement un flux audio bidirectionnel (`MediaStream`) si les deux joueurs ne sont pas dans la même pièce.
* **Audio :**
  * `Web Audio API` (`PannerNode` en mode `HRTF`) pour la spatialisation 3D des fantômes et du bruit sourd du doigt géant en VR.

### 5.2 Répartition de l'autorité (Modèle Hôte / Client en P2P)
En l'absence de serveur, l'un des deux appareils fait office d'**Hôte** pour garantir la cohérence de la partie :
* **Rôle d'Hôte confié au Client Mobile :** Le rendu 2D du mobile étant très léger, il dispose de toute la puissance nécessaire pour faire tourner la boucle de simulation (IA des fantômes, collisions doigt/fantômes, jauge d'énergie, apparition des bonus).
* **Mouvement local sur le Client VR :** Le casque VR calcule localement ses propres déplacements et son état d'accroupissement (zéro latence pour éviter la cinétose) et envoie ses coordonnées en continu au mobile.

### 5.3 Flux de données WebRTC (Fréquence cible : 30 Hz)
* **Client VR $\rightarrow$ Mobile (Hôte) :** Position $(x, z)$, hauteur du casque $y$ (état debout/accroupi), angle de rotation (yaw) pour le cône de vision, action d'utilisation d'objet.
* **Mobile (Hôte) $\rightarrow$ Client VR :** Coordonnées et état du doigt géant (`down`, `move`, `up`), balises de guidage, positions/états des fantômes, état des pastilles, bonus/malus actifs et points de vie.

### 5.4 Contraintes techniques WebXR, Mobile & WebRTC
* **HTTPS obligatoire :** Requis par les navigateurs pour WebXR, le micro (si vocal) et certains capteurs.
* **Traversée NAT (STUN) :** Utilisation de serveurs STUN publics gratuits (ex. `stun:stun.l.google.com:19302`) pour établir la connexion sur Wi-Fi domestique ou 4G/5G. *(Note : sur un même réseau Wi-Fi local, la connexion WebRTC est quasi instantanée avec une latence inférieure à $10\text{ ms}$.)*
* **Performance VR :** Géométrie *low-poly* stylisée et ombres simples/projectives au sol pour maintenir un framerate constant.

---

## 6. Parcours Utilisateur (UX) et Interface

1. **Écran d'accueil (URL unique) :** Deux gros boutons : « Jouer sur Mobile (Créer la partie) » et « Jouer en VR (Rejoindre) ».
2. **Appairage P2P :** Le joueur mobile clique sur « Créer » : la bibliothèque WebRTC (ex. `Trystero`) ouvre une salle et affiche un **code à 4 lettres** (ex. `F8K2`). Le joueur VR saisit ce code dans son navigateur, la poignée de main WebRTC s'effectue automatiquement, puis il clique sur « Entrer en VR ».
3. **Calibrage express (VR) :** Un écran de 3 secondes demande au joueur VR de se tenir droit et d'appuyer sur la gâchette pour enregistrer sa taille de référence.
4. **Feedbacks sensoriels :**
   * **Sur Mobile :** Vibrations courtes (`navigator.vibrate`) lors du blocage d'un fantôme, vibration longue en cas de choc électrique ou de perte de vie du joueur VR.
   * **En VR :** Ombre circulaire au sol + grondement grave quand le doigt descend ; léger retour haptique dans les manettes à proximité des fantômes.

---

## 7. Feuille de route (Développement par jalons)

* **Phase 1 — Prototype technique P2P (Semaines 1-2) :**
  * Mise en place de la connexion WebRTC sans serveur (`Trystero` ou `PeerJS`) avec code de salle à 4 lettres et double `RTCDataChannel`.
  * Labyrinthe simple synchronisé entre Three.js WebXR et une vue Canvas 2D mobile.
  * Affichage du cône de vision VR sur mobile + apparition du doigt géant en VR + détection de l'accroupissement.
* **Phase 2 — Boucle de jeu & IA de base sur l'Hôte (Semaines 3-4) :**
  * Ajout des pastilles, de la jauge d'énergie mobile et du système de vies gérés par l'Hôte mobile.
  * Intégration des 2 premiers fantômes (*Le Traqueur* et *Le Timide*) et des collisions avec le doigt.
* **Phase 3 — Contenu complet & Audio (Semaines 5-6) :**
  * Ajout des 3 autres fantômes (*Rampant*, *Électrique*, *Spectre*).
  * Implémentation des bonus/malus (dont la Tache d'Encre à essuyer sur mobile).
  * Intégration de l'audio spatial 3D et modélisation 3D propre du doigt géant.
* **Phase 4 — Polish & Tests (Semaines 7-8) :**
  * Équilibrage de la vitesse des fantômes, de la taille du doigt et de la consommation d'énergie.
  * Création de 3 niveaux de labyrinthes à difficulté croissante.
  * Tests de connexion WebRTC (Wi-Fi local + 4G/5G) et de performance sur Meta Quest et smartphones iOS/Android, puis déploiement statique.