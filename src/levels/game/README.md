# Niveaux fournis avec le jeu

Tout fichier `.json` déposé ici est embarqué dans le jeu et proposé à tous dans la catégorie « Cartes personnalisées » (`?mode=levels&cat=perso`, rubrique « Fournies avec le jeu ») et dans le salon du mobile. Il ne remplace jamais une carte du jeu : la progression normale ne change pas.

1. Créer le niveau dans l'éditeur (`?mode=edit`), puis **« Exporter en JSON »**.
2. Déposer le fichier dans ce dossier. Son nom donne l'ordre de la liste et l'identifiant : `01-couloir.json` se joue avec `?custom=jeu-01-couloir`.
3. Lancer `npm test` : un fichier illisible, injouable ou fait pour une ancienne version du générateur fait échouer les tests.

Dans l'éditeur, un niveau d'ici s'ouvre comme une copie : le fichier n'est jamais modifié.
Format décrit dans [`docs/architecture.md`](../../../docs/architecture.md), § 14.
