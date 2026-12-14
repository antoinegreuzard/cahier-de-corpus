# Modèle métier : Lecture, recherche et accueil

## Document

identifiant, chemin, format, catégorie, instantané ; seuls les documents publiés sont proposés.

## Recherche

termes, dossier, portée, format, catégorie, tri et page ; critères conservés dans le lien.

## Analyse

contenu distinct, avancement, raisons de couverture limitée ; traitement terminé ne signifie pas analyse intégrale.

## Invariants

Les états acceptés/refusés et leurs transitions sont définis par les critères AC
de [spec.md](spec.md). Identité, date de réception, date source et publication
ne sont jamais substituées l’une à l’autre. Aucun changement du schéma stocké.
