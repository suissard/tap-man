# Menu principal : un écran, une partie en fond, une musique

![Menu sur ordinateur](captures/2026-12-29-menu-ordinateur.png)

![Menu sur téléphone](captures/2026-12-29-menu-mobile.png)

## Ce qui change

- **Un seul écran** : l'ancien accueil faisait 2 234 px de haut sur un téléphone de 812 px, avec dix liens. Il reste deux gros boutons, « Jouer seul » et « Jouer à deux », et trois petits : « Tutoriel », « Cartes », « Créer ».
- **La suite s'affiche sur place** : choix du rôle et niveau de l'IA (retenu), ou code de salle. Le retour du téléphone revient au panneau précédent.
- **Fond animé** : une vraie partie entre deux IA, suivie par une caméra. Un appui y fait tomber le doigt géant ; les fantômes écrasés sont comptés.
- **Musique** : boucle synthétisée d'environ 70 secondes, sans fichier. Elle démarre au premier geste et se coupe en haut à droite, sans couper les sons du jeu.
- **Retours** : boutons qui s'enfoncent, étincelles, notes qui montent, lettres du titre qui s'écrasent, iris au départ.
- **« Débutez ici »** signale le tutoriel jusqu'à la première partie lancée.

Déplacé ou retiré :

- la case « session de bureau » est dans **Options** ;
- le champ « Carte n° » n'est plus à l'accueil : il existe déjà dans la liste des cartes.

## Vérifications

- Tests : partition, partie de fond, liens, code, historique, préférences de son.
- Navigateur sans interface, sept tailles de 320 × 568 à 1280 × 800, cinq panneaux chacune : aucun défilement, rien hors écran.
- Fluidité : 60 images par seconde en 375 × 812, processeur bridé quatre fois.
- Musique rendue hors ligne : pas de saturation (crête 0,71), environ -20 dB sur le thème.

## Limites

- **Non vérifié** : téléphone physique, casque réel, et la musique **à l'oreille** (seulement mesurée).
- La musique s'arrête en quittant l'accueil : ni la liste des cartes ni le salon n'en ont.
