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
2. **Interaction physique et comique :** Chaque pression sur l'écran mobile fait descendre un **doigt géant** du ciel dans le monde VR. Il s'écrase jusqu'au sol : il barre le passage et tue les fantômes pris dessous.
3. **Retour croisé (règle de conception) :** Toute action faite en VR ou sur mobile doit, autant que possible, avoir un **élément visuel sur l'autre interface** qui en donne l'information. À se demander pour chaque nouvelle action : « que voit l'autre joueur ? » (tableau au § 6.1).
4. **Interdépendance totale :** Le joueur mobile a l'information visuelle mais dépend du joueur VR pour collecter les ressources qui alimentent ses pouvoirs.

---

## 2. Spécifications de gameplay

### 2.1 Rôle du Joueur VR (WebXR)
* **Déplacement :** Joystick du contrôleur (déplacement fluide avec option de vignettage anti-cinétose) combiné au déplacement physique dans la pièce (*room-scale*).
* **Mécanique d'accroupissement :** Le système calibre la taille debout du joueur au lancement. Lorsque la hauteur du casque passe sous un seuil défini (ex. $70\%$ de la taille initiale), le joueur passe en posture accroupie, réduisant sa vitesse de déplacement de $40\%$ mais devenant silencieux pour l'Aveugle. S'accroupir ne permet plus de passer sous le doigt géant.
* **Audio spatialisé :** Les fantômes émettent des sons directionnels (3D) permettant de les repérer à l'oreille.
* **Objectif :** Ramasser toutes les pastilles du niveau pour débloquer la sortie tout en évitant les fantômes.

### 2.2 Rôle du Joueur Mobile (Web Tactile)
* **Affichage :** Carte complète du labyrinthe en vue de dessus, position des pastilles, des bonus, des fantômes et **cône de vision dynamique** du joueur VR.
* **Le Doigt Géant (Maintenir appuyé) :**
  * Fait apparaître une ombre grandissante au sol en VR (préavis de $0,2\text{ s}$ par défaut, réglable), puis écrase un doigt géant **jusqu'au sol**.
  * **Sur un fantôme :** Le tue. Il réapparaît à son point de départ après $4\text{ s}$ ($3\text{ s}$ pour le Gonflé). Vaut aussi pour un fantôme sur lequel on glisse le doigt déjà posé.
  * **En barrage de couloir :** Bloque tout le monde : tous les fantômes, et le joueur VR, debout comme accroupi.
  * **Au-dessus du joueur VR :** Le doigt ne l'écrase pas : il plane au-dessus de lui et ne tombe qu'une fois la place libre. Posé, il ne peut pas non plus être poussé dans le joueur (un déplacement imposé de la caméra rend malade en VR).
* **Colonnes de lumière (Toucher / glisser) :** Chaque case touchée s'éclaire d'une colonne visible au-dessus des murs en VR, qui s'estompe en $5\text{ s}$. **Glisser avant l'impact trace un chemin** : le doigt géant ne tombe pas et l'énergie est rendue. Gratuit, possible même en surchauffe, mais chaque case éclairée fait du bruit pour l'Aveugle.
* **Jauge d'énergie :** Maintenir le doigt consomme une jauge. Elle se recharge **uniquement** lorsque le joueur VR ramasse des pastilles (ou très lentement au repos pour éviter tout blocage).

### 2.3 Conditions de victoire et de défaite
* **Victoire :** Toutes les pastilles du niveau sont collectées (ou le portail de sortie est atteint après collecte).
* **Défaite :** Le joueur VR perd ses 3 points de vie (un contact avec un fantôme retire 1 vie et déclenche $2\text{ s}$ d'invulnérabilité + recul).

---

## 3. Bestiaire : Les Fantômes

Chaque fantôme est conçu pour solliciter une facette différente de la coopération entre le mobile et la VR.

| Nom | Apparence & Comportement | Interaction avec le Doigt / Cône de vision | Stratégie de contre |
| :--- | :--- | :--- | :--- |
| **1. Le Traqueur** *(Rouge)* | Poursuit directement le joueur VR par le chemin le plus court. Vitesse moyenne. | Bloqué par le doigt géant posé dans un couloir, tué dessous. | Barrer le couloir entre lui et le joueur VR, ou l'écraser pour le renvoyer au départ. |
| **2. Le Rampant** *(Vert)* | Petit fantôme bas qui se déplace au ras du sol. Rapide dans les lignes droites. | Bloqué et tué comme les autres. | Le viser avec de l'avance dans les lignes droites, ou guider le joueur VR vers un virage serré. |
| **3. Le Timide / L'Ange** *(Blanc)* | Très rapide lorsqu'il n'est pas observé ; regardé, il **recule doucement** ($0{,}8\text{ m/s}$) face au joueur et s'arrête dos au mur. | Recule tant qu'il est dans le cône de vision. Le doigt posé derrière lui **barre sa retraite**. | Le joueur mobile surveille les angles morts et prévient le joueur VR de se retourner ; ensemble, ils le coincent. |
| **4. L'Électrique** *(Jaune)* | Patrouille autour des bonus et des zones riches en pastilles. Émet des arcs électriques. | **Contre le joueur mobile :** l'écraser le tue, mais comme tout contact avec le doigt posé, cela provoque une décharge qui désactive le tactile pendant $3\text{ s}$ (vibration forte). | Le joueur mobile ne l'écrase qu'en dernier recours ; il doit plutôt guider le joueur VR pour le contourner ou utiliser un bonus offensif. |
| **5. Le Spectre** *(Violet)* | Se déplace lentement et traverse parfois les murs fins. | **Invisible sur l'écran mobile** (ne provoque qu'un léger grésillement dans sa zone). Visible uniquement en VR. | Inverse la dynamique : c'est le joueur VR qui décrit où se trouve le Spectre pour que le joueur mobile pose son doigt « à l'aveugle ». |
| **6. Le Gonflé** *(Rose vif)* | Baudruche assez lente. | **Un appui direct l'éclate** : il repart de son point de départ après $3\text{ s}$, un peu plus rapide à chaque fois (plafonné). | L'éclater au bon moment, sans en abuser. |
| **7. L'Aveugle** *(Gris, yeux bandés)* | Ne voit rien, mais va vers les bruits : pas d'un joueur debout, tirs, manivelle. | **Chaque case éclairée par le mobile l'attire.** | Marcher accroupi (silencieux) pendant que le mobile fait du bruit ailleurs. |
| **8. Le Mime** *(Orange)* | Attend immobile, puis attaque de près avant d'aller se cacher ailleurs. | **Ressemble à une pastille sur la carte mobile** ; visible tel quel en VR. | Le joueur VR annonce ce qu'il voit avant de s'approcher. |
| **9. Le Voleur** *(Vert sombre, masqué)* | Prend une pastille du sol et **la lance ailleurs** dans le labyrinthe. Fuit le joueur, ne le blesse pas, laisse les dernières pastilles. | Bloqué et tué normalement par le doigt. | L'écraser pendant qu'il brandit une pastille. |
| **10. Les Jumeaux** *(Rose, reliés par un fil visible)* | L'un **fonce** sur le joueur ; l'autre reste loin, caché à un tournant, et **dépasse légèrement** pour l'épier. | Toucher l'un (paralysé par l'éclair, tué par le doigt) **gonfle l'autre pendant $4\text{ s}$**. Éclater le gonflé dans ce délai élimine la paire pour $12\text{ s}$ ; les rôles s'inversent au retour. | Suivre le fil pour trouver le second, et enchaîner éclair et doigt. |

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

### 4.3 Mécanismes à deux joueurs

* **Manivelle :** le joueur VR la saisit et tourne ; chaque tour rend $15$ d'énergie au doigt, mais fait du bruit.
* **Porte à code :** le code à 4 chiffres n'apparaît que sur le mobile ; le joueur VR le compose sur la porte. Elle abrite un bonus.
* **Double interrupteur** (dès le niveau 2, selon la graine) : le joueur VR tient un levier pendant que le mobile maintient le doigt sur une dalle éloignée, $1{,}5\text{ s}$ ensemble.
* **Murs coulissants** (dès le niveau 2, de 0 à 3 selon la graine) : le mobile fait glisser les murs violets ($10$ d'énergie), jamais sur quelqu'un.

### 4.4 Pannes

Une seule à la fois : la première après $40\text{ s}$, puis au moins $30\text{ s}$ de répit. Toute panne non résolue cesse seule après $90\text{ s}$.

* **Panne de courant :** écran mobile noir et doigt indisponible. Le joueur VR trouve au son et aux étincelles le bon disjoncteur, puis relève son levier. Fantômes ralentis.
* **Écran verrouillé** (selon la graine) : le mobile affiche une grille de chiffres. Dans le ciel, le joueur VR voit cet écran **par derrière** (colonnes inversées, chiffres lisibles), les appuis en direct et la suite à dicter. Fantômes ralentis.
* **Panne de lampe** (selon la graine) : noir pendant $20\text{ s}$ en VR ; le doigt géant, alors gratuit, sert de lampe.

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
  * **Chat vocal intégré :** flux audio WebRTC bidirectionnel (`MediaStream`), pour les joueurs qui ne sont pas dans la même pièce. Micro coupé au départ ; chacun règle son micro (ouvert ou push-to-talk), le volume de la voix et celui du jeu.
* **Audio :**
  * `Web Audio API` (`PannerNode` en mode `HRTF`) pour la spatialisation 3D des fantômes et du bruit sourd du doigt géant en VR.

### 5.2 Répartition de l'autorité (Modèle Hôte / Client en P2P)
En l'absence de serveur, l'un des deux appareils fait office d'**Hôte** pour garantir la cohérence de la partie :
* **Rôle d'Hôte confié au Client Mobile :** Le rendu 2D du mobile étant très léger, il dispose de toute la puissance nécessaire pour faire tourner la boucle de simulation (IA des fantômes, collisions doigt/fantômes, jauge d'énergie, apparition des bonus).
* **Mouvement local sur le Client VR :** Le casque VR calcule localement ses propres déplacements et son état d'accroupissement (zéro latence pour éviter la cinétose) et envoie ses coordonnées en continu au mobile.

### 5.3 Flux de données WebRTC (Fréquence cible : 30 Hz)
* **Client VR $\rightarrow$ Mobile (Hôte) :** Position $(x, z)$, hauteur du casque $y$ (état debout/accroupi), angle de rotation (yaw) pour le cône de vision, action d'utilisation d'objet.
* **Mobile (Hôte) $\rightarrow$ Client VR :** Coordonnées et état du doigt géant (`down`, `move`, `up`), colonnes de lumière, positions/états des fantômes, état des pastilles, bonus/malus actifs et points de vie.

### 5.4 Contraintes techniques WebXR, Mobile & WebRTC
* **HTTPS obligatoire :** Requis par les navigateurs pour WebXR, le micro (si vocal) et certains capteurs.
* **Traversée NAT (STUN) :** Utilisation de serveurs STUN publics gratuits (ex. `stun:stun.l.google.com:19302`) pour établir la connexion sur Wi-Fi domestique ou 4G/5G. *(Note : sur un même réseau Wi-Fi local, la connexion WebRTC est quasi instantanée avec une latence inférieure à $10\text{ ms}$.)*
* **Performance VR :** Géométrie *low-poly* stylisée et ombres simples/projectives au sol pour maintenir un framerate constant.

---

## 6. Parcours Utilisateur (UX) et Interface

1. **Écran d'accueil (URL unique) :** Un seul écran, sans défilement. Deux gros boutons, « Jouer seul » et « Jouer à deux », puis « Tutoriel », « Cartes » et « Créer » en plus petit ; le choix du rôle ou la saisie du code s'affichent sur place. Derrière, une vraie partie entre deux IA, où l'on peut écraser les fantômes du doigt, et une musique de fond que l'on peut couper. Chaque appui répond par un son et un éclat.
2. **Appairage P2P :** Le joueur mobile clique sur « Créer » : la bibliothèque WebRTC (ex. `Trystero`) ouvre une salle et affiche un **code à 4 lettres** (ex. `F8K2`). Le joueur VR saisit ce code dans son navigateur, la poignée de main WebRTC s'effectue automatiquement, puis il clique sur « Entrer en VR ».
3. **Calibrage express (VR) :** Un écran de 3 secondes demande au joueur VR de se tenir droit et d'appuyer sur la gâchette pour enregistrer sa taille de référence.
4. **Choix de la carte :** Une liste, ouverte depuis l'accueil ou le salon, présente les cartes en deux catégories, avec un aperçu. Les **cartes classiques** sont les graines du catalogue, par niveau. Les **cartes personnalisées** rassemblent les niveaux de l'appareil et ceux fournis avec le jeu : on y lance un niveau (avec une IA ou à deux), on l'édite, l'exporte, le supprime, ou l'on importe des fichiers JSON. Ces niveaux restent à part : ils ne remplacent jamais une carte du jeu et ne changent pas la progression.
5. **Première partie :** Un tutoriel à deux, proposé à l'accueil et dans le salon, fait découvrir une à une les interactions entre les deux joueurs. Chacun voit aussi ce que lit l'autre, pour apprendre à se parler. On ne peut pas y perdre.
6. **Feedbacks sensoriels :**
   * **Sur Mobile :** Vibrations courtes (`navigator.vibrate`) lors du blocage d'un fantôme, vibration longue en cas de choc électrique ou de perte de vie du joueur VR.
   * **En VR :** Ombre circulaire au sol + grondement grave quand le doigt descend ; léger retour haptique dans les manettes à proximité des fantômes.

### 6.1 Retour croisé entre les deux interfaces

Règle du § 1.2 appliquée : à compléter à chaque nouvelle action. « VR » y désigne le coureur, quel que soit son appareil (casque, ordinateur, téléphone) : toutes ses actions passent par les mêmes messages. Une exception volontaire : la carte ne doit jamais trahir le Spectre ni le Mime caché.

| Action | Ce que voit celui qui agit | Ce que voit l'autre |
| :--- | :--- | :--- |
| Mobile : pose ou glisse le doigt | Cases éclairées et reliées, qui s'estompent | VR : colonnes de lumière au-dessus des murs |
| Mobile : maintient le doigt | Anneau, empreinte, énergie ; anneau rouge si le coureur est dessous | VR : ombre, doigt géant qui s'écrase, poussière et onde au sol |
| Mobile : tue un fantôme | « Écrasé ! », éclats, vibration | VR : le fantôme éclate en morceaux de sa couleur |
| Mobile : regarde et touche la carte | — | VR : le géant dans le ciel suit le doigt des yeux |
| VR : tire | Éclair ramifié, fantôme électrocuté | Mobile : éclair sur la carte, arcs autour du fantôme |
| VR : se déplace, tourne la tête, s'accroupit | Vue à la première personne | Mobile : position, cône de vision, cercle d'accroupissement |
| VR : ramasse une pastille ou un bonus | Compteur, message | Mobile : éclats, série, énergie |
| VR : est touché | Flash rouge | Mobile : flash, secousse, cœur perdu |
| VR : lance le leurre | Leurre lumineux | Mobile : ondes roses |
| Mobile : choisit une carte classique dans la liste | Aperçu, puis numéro, niveau et difficulté dans le salon | VR : numéro et niveau de la carte avant le départ, et à la fin sur l'écran |
| Mobile : choisit un niveau personnalisé | Son nom et sa difficulté estimée dans le salon | VR : la carte modifiée, et le nom du niveau avant le départ et à la fin |
| VR : parle | État du micro | Mobile : ondes vertes autour du coureur, « Le coureur parle » |
| Mobile : parle | État du micro sur le bouton | VR : la bouche du géant bouge, « Le mobile parle » |
| Tutoriel : une étape commence ou réussit | Sa consigne, et celle de son partenaire ; « Réussi à deux ! » | La même chose, de son point de vue |
| Tutoriel, mobile : passe une étape | Consigne suivante | VR : consigne suivante au même moment |
| Coureur IA : lit un code, tient le levier, court au disjoncteur | — | Mobile : bulle de texte, à la place de la voix |

**Le géant du ciel (VR) :** le joueur mobile apparaît comme une immense silhouette humaine aux grands yeux qui clignent, floue derrière une paroi translucide. Il se tient toujours du côté du bas de la carte : il sert donc aussi de repère d'orientation.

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
  * Niveaux procéduraux : une graine décrit un niveau complet, classé dans l'un des 5 paliers de difficulté croissante.
  * Tests de connexion WebRTC (Wi-Fi local + 4G/5G) et de performance sur Meta Quest et smartphones iOS/Android, puis déploiement statique.