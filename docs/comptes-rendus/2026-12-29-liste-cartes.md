# Liste des cartes : classiques et personnalisées

## Ce qui change

- **Une liste, deux catégories** : les **cartes classiques** (les 190 graines du catalogue, par niveau de difficulté, avec un aperçu) et les **cartes personnalisées** (celles de l'appareil et celles fournies avec le jeu).
- **Accueil** : la carte « Niveaux personnalisés » devient « Choisir une carte ». Une carte classique choisie se joue avec une IA ou à deux, ou s'ouvre dans l'éditeur (« Retoucher »).
- **Salon du mobile** : un bouton « Choisir une carte » ouvre la même liste. Il remplace les champs « Niveau », « Carte n° » et « Mes niveaux ». La fenêtre se ferme si le coureur lance la partie.
- **Aperçus sans fantômes** : ils trahiraient le Spectre et le Mime.
- `?mode=levels` s'ouvre désormais sur les cartes classiques ; `&cat=perso` mène aux personnalisées. Catégorie et niveau restent dans l'adresse.

Les cartes personnalisées ne remplacent toujours aucune carte classique. Le protocole réseau ne change pas.

Détails dans [`docs/architecture.md`](../architecture.md), § 14.

## Vérifications

- Tests : contenu de chaque niveau, adresse, liens de jeu, numéro hors catalogue, tirage au hasard, choix dans le salon, fermeture au départ.
- Navigateur, en 1280 × 800 et 375 × 812 : les deux catégories, et une partie lancée depuis le salon sur une carte personnalisée.

## Limites

- **Non vérifié** : téléphone physique, casque réel.
