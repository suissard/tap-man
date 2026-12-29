# Tap-Man

Jeu coopératif asymétrique en Web App : **vue à la première personne (casque VR, ordinateur ou téléphone)** côté « Coureur », **mobile (Canvas 2D)** côté « Main », reliés **en P2P WebRTC** — **sans serveur de jeu** (build 100 % statique).

Le cahier des charges complet est dans [`docs/cahier-des-charges.md`](docs/cahier-des-charges.md).
L'architecture technique détaillée est dans [`docs/architecture.md`](docs/architecture.md).
Le démarrage conditionné et la reprise sont décrits dans [`docs/demarrage-partie.md`](docs/demarrage-partie.md).
Le mode session de bureau (`?desktop=1`) est détaillé dans [`docs/session-bureau.md`](docs/session-bureau.md).
La pause d'inactivité VR et la différence casque / simulateur sont documentées dans [`docs/inactivite-pause.md`](docs/inactivite-pause.md).
Les comptes-rendus sont dans :
- [`docs/comptes-rendus/2026-12-21-jalons-1-2.md`](docs/comptes-rendus/2026-12-21-jalons-1-2.md)
- [`docs/comptes-rendus/2026-12-21-fix-demarrage.md`](docs/comptes-rendus/2026-12-21-fix-demarrage.md)
- [`docs/comptes-rendus/2026-12-21-test-deux-onglets.md`](docs/comptes-rendus/2026-12-21-test-deux-onglets.md)
- [`docs/comptes-rendus/2026-12-21-fix-inactivite.md`](docs/comptes-rendus/2026-12-21-fix-inactivite.md)
- [`docs/comptes-rendus/2026-12-21-mecaniques-communes.md`](docs/comptes-rendus/2026-12-21-mecaniques-communes.md)
- [`docs/comptes-rendus/2026-12-22-testabilite.md`](docs/comptes-rendus/2026-12-22-testabilite.md)
- [`docs/comptes-rendus/2026-12-22-hud-immersif.md`](docs/comptes-rendus/2026-12-22-hud-immersif.md)
- [`docs/comptes-rendus/2026-12-22-locomotion.md`](docs/comptes-rendus/2026-12-22-locomotion.md)
- [`docs/comptes-rendus/2026-12-22-audit-corrections.md`](docs/comptes-rendus/2026-12-22-audit-corrections.md)
- [`docs/comptes-rendus/2026-12-23-fantomes-mecanismes.md`](docs/comptes-rendus/2026-12-23-fantomes-mecanismes.md)
- [`docs/comptes-rendus/2026-12-26-design-mobile.md`](docs/comptes-rendus/2026-12-26-design-mobile.md)
- [`docs/comptes-rendus/2026-12-26-vue-en-jeu.md`](docs/comptes-rendus/2026-12-26-vue-en-jeu.md)
- [`docs/comptes-rendus/2026-12-27-ia-joueuse.md`](docs/comptes-rendus/2026-12-27-ia-joueuse.md)
- [`docs/comptes-rendus/2026-12-27-chat-vocal.md`](docs/comptes-rendus/2026-12-27-chat-vocal.md)
- [`docs/comptes-rendus/2026-12-27-tutoriel.md`](docs/comptes-rendus/2026-12-27-tutoriel.md)
- [`docs/comptes-rendus/2026-12-28-editeur-niveaux.md`](docs/comptes-rendus/2026-12-28-editeur-niveaux.md)
- [`docs/comptes-rendus/2026-12-28-menu-niveaux.md`](docs/comptes-rendus/2026-12-28-menu-niveaux.md)
- [`docs/comptes-rendus/2026-12-29-liste-cartes.md`](docs/comptes-rendus/2026-12-29-liste-cartes.md)
- [`docs/comptes-rendus/2026-12-29-menu-principal.md`](docs/comptes-rendus/2026-12-29-menu-principal.md)

## État

Fonctionnalités implémentées dans ce périmètre :
- Appairage P2P sans backend via **Trystero** (relais Nostr publics) avec **code de salle à 4 caractères**.
- Double canal WebRTC : canal non ordonné/non fiable (`ordered: false, maxRetransmits: 0`) à **30 Hz** + canal fiable pour les événements critiques (repli automatique documenté).
- Labyrinthe déterministe synchronisé par graine partagée (Rendu **Three.js + WebXR** côté VR, **Canvas 2D** vue de dessus côté mobile).
- **Cône de vision** dynamique du joueur VR affiché en temps réel sur l'écran mobile.
- **Doigt géant** (préavis `0,2 s` réglable) : il s'écrase jusqu'au sol, barre le passage à tous et tue les fantômes pris dessous, qui réapparaissent à leur point de départ. Il plane au-dessus du joueur VR sans jamais l'écraser.
- **Accroupissement** (calibrage debout, seuil à `70 %`, vitesse réduite de `40 %`, pas silencieux pour l'Aveugle).
- **Pastilles** synchronisées + déblocage de la sortie après collecte complète.
- **Jauge d'énergie mobile** (consommation au maintien, recharge par pastille + recharge très lente au repos, surchauffe de `4 s`).
- **Vies** (`3` vies, invincibilité `2 s` et recul au contact d'un fantôme).
- **Niveaux procéduraux** : un seul nombre, la **graine**, décide de tout le niveau (taille, murs, pastilles, fantômes, mécanismes, pannes). **Cinq paliers de difficulté**, mesurés par l'IA : « Niveau suivant » pioche dans les graines du palier d'après. Les murs coulissants et le double interrupteur n'apparaissent qu'à partir du niveau 2. La **liste des cartes** (accueil et salon) montre un aperçu des cartes classiques, par niveau, et des cartes personnalisées ; la carte choisie est affichée aussi au coureur.
- **Dix fantômes** :
  - **Traqueur** (plus court chemin, bloqué par le doigt), **Timide** (rapide hors du regard ; observé, il recule doucement), **Rampant** (au ras du sol, rapide en ligne droite), **Électrique** (le toucher coupe le tactile `3 s`), **Spectre** (invisible sur la carte) ;
  - **Gonflé** (éclate sous le doigt, revient `3 s` plus tard, plus rapide), **Aveugle** (chasse au bruit), **Mime** (a l'air d'une pastille sur la carte), **Voleur** (lance les pastilles ailleurs), **Jumeaux** (reliés par un fil).
- **Mécanismes à deux** : manivelle (recharge le doigt), porte à code, double interrupteur (levier VR + dalle mobile), murs coulissants.
- **Pannes** : courant (écran mobile noir, disjoncteur à réarmer en VR), écran verrouillé (solution à lire dans le ciel en VR), lampe (seul le doigt éclaire). Une seule à la fois.
- **Colonnes de lumière** : chaque case touchée sur la carte s'éclaire en VR et s'estompe en `5 s` ; glisser aussitôt trace un chemin sans faire tomber le doigt.
- **Géant du ciel** : en VR, la silhouette floue du joueur mobile, dont les yeux clignent et suivent le doigt.
- **Bonus** : Super-Gomme, Doigt Titanesque, Vision Rayon-X, Grenade leurre, Téléporteur d'urgence.
- **Fusil à éclairs** : chaque pastille donne une munition ; un tir au but électrocute le fantôme et l'immobilise `3 s`, et les tirs enchaînés s'additionnent. En VR, le fusil est tenu par la manette, avec œilleton, guidon et mire au point d'impact ; sur ordinateur, le tir part au centre de l'écran.
- **Audio spatialisé** synthétisé (aucun fichier son) et vibrations des manettes.
- **Marche réelle dans la pièce**, calibrage de `3 s` et messages affichés dans le casque.
- **Habillage mobile** : fantômes vectoriels animés, séries de pastilles, éclats, sons et vibrations de récompense, étoiles de fin de niveau (animations réduites si le système le demande).
- **Tutoriel à deux** : douze étapes courtes pour découvrir chaque façon de s'entraider, à deux ou avec une IA, sans pouvoir perdre.
- **Éditeur de niveaux** : retoucher une carte existante ou partir d'une page blanche, puis jouer le résultat seul ou à deux. Les niveaux sont enregistrés sur l'appareil et s'exportent en JSON. Ils forment la catégorie « Cartes personnalisées » de la liste des cartes.
- **Menu principal** sur un seul écran, par-dessus une vraie partie jouée par deux IA (on peut y écraser les fantômes), avec une musique synthétisée. Elle démarre au premier geste et se coupe en haut à droite.
- **Partenaire IA** (Débutant, Normal, Expert) pour l'un ou l'autre rôle, sans réseau, et **test de cartes en masse** par la même IA (`npm run maps`).
- **Chat vocal** entre les deux joueurs, sans serveur, avec micro ouvert ou push-to-talk, et volumes de la voix et du jeu réglables par chacun (panneau « Son et voix »).
- **QR code** d'invitation et reprise de la salle après rechargement du mobile (`30 min`).

Non implémenté : malus (encre, glu, brouillage).

## Prérequis et commandes

- **Node.js** >= 22.12 (voir `.nvmrc`) et **npm**.

```bash
npm install      # Installer les dépendances
npm run dev      # Lancer le serveur de développement Vite
npm run lint     # Vérifier le code avec ESLint (règles strictes + interdiction Math.random/Three.js dans src/sim)
npm test         # Exécuter la suite Vitest (unitaires et intégration hôte ↔ client)
npm run build    # Vérifier les types (tsc --noEmit) et générer le build 100 % statique dans dist/
npm run preview  # Prévisualiser le build statique dist/
npm run maps     # Faire jouer des centaines de cartes par l'IA et mesurer leur difficulté
npm run maps:catalog  # Refaire le catalogue des graines classées (environ 9 minutes)
```

## Apprendre à jouer à deux : le tutoriel

- Depuis l'accueil, bouton **« Tutoriel »** : créer la partie à deux, ou jouer un des deux rôles avec une IA. Le salon du mobile propose aussi **« Première partie ? Tutoriel à deux »**. Paramètre d'URL : `tuto=1`.
- Chaque étape montre une interaction. Chacun lit **sa** consigne et **celle de son partenaire** ; elle se valide en la faisant à deux.
- Les étapes : chemin de lumière, doigt géant, pastilles, éclair puis doigt, manivelle, porte à code, double interrupteur, murs coulissants, panne de courant, écran verrouillé, panne de lampe, sortie.
- Les vies se rechargent et le fantôme n'est là que quand l'étape en a besoin. **« Passer »** saute une étape : à deux, c'est la carte qui décide.

## Jouer seul avec une IA

- Depuis l'accueil, **« Jouer seul »** : choisir le niveau de l'IA (il est retenu), puis son propre rôle. Le salon du mobile propose aussi **« Jouer avec une IA »** quand personne ne rejoint.
- **Tenir la carte** : l'IA court. Une bulle affiche ce qu'elle dirait à voix haute (code lu dans le ciel ou sur la porte, levier tenu…).
- **Courir** : l'IA tient la carte. Elle écrase les fantômes, trace des chemins de lumière, saisit le code si l'on reste devant la porte dorée et appuie sur la dalle si l'on tient le levier.

| Paramètre | Effet |
| :--- | :--- |
| `ai=novice\|normal\|expert` | Partenaire IA, avec `mode=mobile` ou `mode=play` |
| `level=N` | Niveau de départ, de 1 à 5 : une carte du catalogue est tirée (`mode=play` : seulement avec une IA) |
| `seed=N` | Carte imposée, rejouée jusqu'à la victoire ; elle l'emporte sur `level` (`mode=play` : seulement avec une IA) |

## Choisir une carte

Depuis l'accueil, bouton **« Cartes »** (`?mode=levels`). Le salon du mobile ouvre la même liste avec le bouton **« Choisir une carte »**, tant que la partie n'a pas commencé.

- **Cartes classiques** : les graines du catalogue, rangées par niveau de difficulté, avec un aperçu. **« Au hasard »** en tire une dans le niveau affiché ; le champ **« Carte n° »** accepte n'importe quelle graine, même hors du catalogue.
- **Cartes personnalisées** (`?mode=levels&cat=perso`) : les vôtres et celles fournies avec le jeu.
- L'aperçu montre les murs, le départ (bleu) et la sortie (vert), jamais les fantômes : il trahirait le Spectre et le Mime.

## Créer ses niveaux

Depuis l'accueil, **« Créer »** ouvre l'éditeur (`?mode=edit`, ou `?mode=edit&seed=N` pour partir d'une carte précise). Dans la liste, **« Retoucher »** part de la carte classique choisie.

- **Partir d'une carte** : seules les modifications sont enregistrées, comme un calque posé sur la graine (quelques centaines d'octets). Elles sont entourées en bleu ; la **gomme** rend la carte d'origine, case par case.
- **Page blanche**, ou **« Rendre indépendant de la carte »** : le niveau est enregistré en entier.
- Chaque modification est enregistrée aussitôt dans le navigateur (`localStorage`). Un niveau impossible à finir reste un brouillon : l'éditeur montre ce qui manque et ne le propose pas au jeu.
- **Catégorie « Cartes personnalisées »** : les niveaux de l'appareil (du plus récent au plus ancien) puis ceux fournis avec le jeu, chacun avec son état (jouable ou brouillon, et ce qui manque), sa difficulté estimée et ses actions : jouer avec une IA (au niveau choisi en haut) ou à deux, éditer (un niveau du jeu s'ouvre comme une copie), exporter, supprimer (deux appuis). **« Importer des JSON »** accepte plusieurs fichiers à la fois et n'écrase jamais un niveau existant.
- **Jouer** : depuis la liste des cartes (accueil ou salon), les boutons de l'éditeur, ou `custom=IDENTIFIANT` dans l'URL (l'emporte sur `seed` et `level`). Le coureur reçoit le niveau par le réseau : il n'a rien à installer.
- **À part de la progression** : un niveau personnalisé se rejoue jusqu'à ce qu'on en change ; il ne remplace jamais une carte du jeu, et les cartes numérotées ne changent pas.
- **Exporter en JSON / Importer un JSON** (menu ou éditeur) : pour partager un niveau, ou le fournir avec le jeu en déposant le fichier dans [`src/levels/game/`](src/levels/game/README.md).

## Mesurer la difficulté des cartes

`npm run maps` fait jouer deux IA sans affichage, avec la simulation du vrai jeu, sur plusieurs cœurs (environ 1 500 parties, soit 63 h de jeu, en 47 s sur 16 cœurs). Les options suivent `--` :

```bash
npm run maps -- --maps 100 --runs 5             # Graines 1 à 100, 5 parties chacune
```

```bash
npm run maps -- --seeds 12,35 --skill novice     # Des graines précises
```

```bash
npm run maps -- --levels 4-5                     # Les graines du catalogue des niveaux 4 et 5
```

```bash
npm run maps -- --help
```

- Le rapport donne les statistiques par niveau, les cartes les plus dures et les plus faciles, et les parties non terminées. `--csv` et `--json` exportent tout.
- **Difficulté** : de 0 (toujours gagné sans perdre de vie) à 100 (perdu sans rien ramasser).
- Pour jouer une carte du rapport : `?mode=mobile&ai=normal&seed=GRAINE`.
- Les chiffres servent à **comparer** des cartes ou des réglages (`--tuning`) entre eux : l'IA n'est pas calibrée sur de vrais joueurs.

### Catalogue des graines

`src/sim/seedCatalog.ts` associe chaque graine mesurée à sa difficulté. Il est généré par `npm run maps:catalog`, à relancer :

- **après tout changement du générateur** (`levelPlan.ts`, `maze.ts`, `gadgetLayout.ts`) : un test échoue tant que ce n'est pas fait ;
- **après un changement des fantômes, des réglages par défaut ou de l'IA** : aucun test ne peut le signaler.

La difficulté d'une graine absente du catalogue est estimée d'après sa composition ; le jeu l'indique.

## Tester sans casque VR (deux onglets sur un seul écran)

Le mode `?mode=play` utilise **exactement le même code de simulation et le même réseau P2P** sur casque, ordinateur et téléphone ; seules les entrées (`src/ingame/input/`) changent.

Sur un seul écran, un navigateur passe l'onglet inactif à `document.visibilityState = 'hidden'`. Sans exemption explicite, l'hôte mobile se met en pause pour protéger un vrai smartphone (écran verrouillé / arrière-plan), et le client VR signale `vr_inactive`. Pour tester dans deux onglets d'un même navigateur, il faut donc activer **explicitement** le mode **session de bureau** avec `?desktop=1` (ou la case du panneau **Options** de l'accueil).

> Le détail technique de ce drapeau et les raisons pour lesquelles il n'est jamais déduit automatiquement sont documentés dans [`docs/session-bureau.md`](docs/session-bureau.md).

### Procédure exacte étape par étape

1. Lancer le serveur de développement :
   ```bash
   npm run dev
   ```
2. **Onglet 1 — Mobile (Hôte)** : ouvrir `http://localhost:5173/?mode=mobile&desktop=1`
   *(ou ouvrir `http://localhost:5173/`, cocher **Mode session de bureau (`?desktop=1`)**, puis cliquer sur **« Créer la partie »**)*.
   - **À l'écran** :
     - Bandeau discret en haut : **`Session de bureau — pause d’arrière-plan désactivée`**.
     - **Salon d'attente** au centre : fantôme animé, **code de salle à 4 caractères** (ex. `F8K2`), boutons **Copier** et **QR code**.
     - Badge **`En attente du coureur`** en bas (aucun fantôme ne bouge).
     - `❤️❤️❤️` et la barre des pastilles `0/<N>` en haut.
3. **Onglet 2 — Coureur (Client)** : depuis l'onglet 1, cliquer sur **« Ouvrir la vue du coureur »** *(le lien propage automatiquement `&code=<CODE>&desktop=1`)* ; ou ouvrir manuellement `http://localhost:5173/?mode=play&desktop=1` et saisir le code à 4 caractères.
   - **À l'écran** :
     - Bandeau discret en haut : **`Session de bureau — pause d’arrière-plan désactivée`**.
     - Badge réseau **`Connecté`** (vert), badge de partie **`En attente`**.
     - Overlay **`En attente de démarrage`** avec le bouton **« Démarrer »** (et **« Entrer en VR »** si un casque est disponible).
     - `❤️❤️❤️` et `Pastilles : 0/<N>`.
     - L'onglet 1 (mobile) désormais en arrière-plan **ne se met pas en pause** grâce à `?desktop=1`.
   - *(Note : la signalisation utilise les relais Nostr publics via Trystero. Si aucun relais ne répond, un message d'erreur explicite s'affiche au bout de 10 s.)*
4. **Lancer la partie** : dans l'onglet 2, cliquer sur **« Démarrer »**.
   - **À l'écran** :
     - L'overlay de démarrage disparaît.
     - Le badge passe au vert (**`En cours`** côté VR, **`Coureur connecté · En cours`** côté mobile).
     - Les fantômes se mettent en mouvement ; se déplacer avec `WASD` / `ZQSD` permet de ramasser les pastilles et de voir le compteur de pastilles augmenter des deux côtés.
5. **Tester le doigt géant et la vue hôte** : rebasculer sur l'onglet 1 (mobile) et maintenir le clic sur la carte 2D.
   - **À l'écran** :
     - L'onglet 2 (coureur) en arrière-plan **ne met pas la partie en pause** (`vr_inactive` ignoré + keepalive réseau actif en mode bureau).
     - On voit le joueur, son cône de vision, les fantômes, les pastilles restantes, l'ombre de préavis (`0,2 s`) puis le doigt géant et la jauge d'énergie qui diminue.

### Commandes du coureur

La même adresse `?mode=play` sert à tous les appareils ; les commandes affichées suivent celui que le joueur utilise.

| Intention | Casque VR | Clavier et souris | Écran tactile |
| :--- | :--- | :--- | :--- |
| Se déplacer | Stick gauche, marche réelle | `WASD` / `ZQSD`, flèches haut/bas | Manche gauche |
| Regarder | Tête, stick droit (paliers) | Souris, flèches `←` / `→` | Manche droit, ou glisser sur l'écran |
| Tirer | Gâchette | **Clic gauche** (ou `F`) | Bouton **Tir** |
| Action : objet tenu, ou mécanisme regardé (maintenir) | Grip | **Clic droit** (ou `E`) | Bouton **Action**, qui affiche ce qu'il fera |
| S'accroupir | S'accroupir | `C` | Bouton **S'accroupir** |
| Parler | **X** (manette gauche), ou une main devant la bouche en push-to-talk | `T` | Bouton **micro** |
| Réglages « Son et voix » | Clic du stick gauche, puis stick : haut/bas choisir, gauche/droite régler | `P` | Bouton **Son et voix** |

- Le premier clic dans la scène capture la souris ; `Échap` la libère.
- Autres touches : `K` recalibrer, `R` recentrer, `M` mode assis, `V` confort, `N` son, `H` aperçu du HUD 3D.
- Les anciens liens `?mode=vr` et `?mode=sim` ouvrent cette même vue.
- **Côté mobile (onglet 1)** : maintenir appuyé (souris ou tactile) sur la carte 2D pour faire descendre le doigt géant ; glisser aussitôt trace un chemin de lumière ; glisser un mur violet le déplace.

### Chat vocal

- **Le micro est coupé au départ.** Le premier appui sur « parler » le demande au navigateur ; le choix est ensuite retenu sur l'appareil.
- **Micro ouvert** (par défaut) : la commande « parler » coupe ou rouvre le micro. **Push-to-talk** : on ne parle que pendant l'appui.
- **Côté mobile** : grand bouton sous la carte (ou touche `T`), et icône « Son et voix » à côté. Il reste accessible pendant la saisie du code de la porte.
- **À mains nues ou avec une seule manette**, le menu n'est pas accessible dans le casque : régler le son sur la page avant d'entrer en VR.
- **Deux onglets sur la même machine** : mettre un casque audio, sinon le micro reprend le son des haut-parleurs.
- Avec une IA, seul le volume du jeu est proposé.

## Tester sur deux appareils réels (smartphone + casque Meta Quest — référence)

Cette configuration **sans `?desktop=1`** reste la référence : la protection anti-veille est pleinement active sur le téléphone, et le client VR s'appuie sur le cycle de vie de la session WebXR (`visibilitychange` de `XRSession` et événement `end`).

WebXR et l'API Screen Wake Lock exigent un contexte sécurisé (**HTTPS**).

1. Générer le build statique :
   ```bash
   npm run build
   ```
2. Déployer le dossier `dist/` sur un hébergement statique HTTPS (GitHub Pages, Netlify, Vercel, Cloudflare Pages) — aucun serveur Node n'est nécessaire en production.
   *(En test local, un tunnel HTTPS pointant vers `npm run preview` fonctionne aussi.)*
3. Sur le **smartphone**, ouvrir `https://<votre-url>/?mode=mobile` *(sans `?desktop=1`)* et noter le code à 4 caractères.
4. Sur **Meta Quest Browser**, ouvrir `https://<votre-url>/?mode=play` *(sans `?desktop=1`)*, saisir le code, puis cliquer sur **« Entrer en VR »**.
5. Se tenir droit et appuyer sur la **gâchette** pour valider la taille de référence debout (sinon mesurée après 3 s). En jeu, la **gâchette** tire au laser, le **grip** utilise l'objet tenu ou saisit un mécanisme à portée de main (tourner la manivelle, relever le disjoncteur, tenir le levier), **A** change le confort, **B/Y** recalibre la taille, le **clic du joystick droit** recentre la vue, **X** sert à parler et le **clic du joystick gauche** ouvre « Son et voix ». Avec une seule manette, son bouton A/X et son joystick gardent le confort et le recentrage. Le fusil est dans la main droite ; appuyer sur l'autre gâchette le change de main. Le mode assis se choisit avant d'entrer en VR.
6. Vérifications attendues :
   - Vérifier qu'**aucun bandeau « Session de bureau »** n'apparaît.
   - Verrouiller brièvement l'écran du smartphone ⇒ la partie se met bien en pause sur les deux appareils.
   - En session WebXR active, une perte de focus de l'onglet navigateur ne met **pas** la partie en pause ; le retrait/mise en veille du casque (`xrSession.visibilityState === 'hidden'`) ou la sortie de la session VR (`end`) met bien la partie en pause.

## Déploiement et réseau

- **GitHub Pages** : le workflow `deploy.yml` est inactif par défaut. Pour l'activer : **Settings → Pages → Source : GitHub Actions**, puis créer la variable de dépôt `DEPLOY_PAGES` = `true`.
- **TURN (facultatif)** : sans lui, la connexion échoue derrière certains réseaux (NAT strict, 4G/5G). Renseigner au build `VITE_TURN_URL` (plusieurs URL séparées par des virgules), `VITE_TURN_USERNAME` et `VITE_TURN_CREDENTIAL`. **Ces valeurs sont lisibles dans le JavaScript public** : n'utiliser que des identifiants limités et révocables.
