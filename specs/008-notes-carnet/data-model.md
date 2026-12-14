# Modèle métier : Cycle des notes et export du carnet

## Note

identité sourceKey, titre, catégorie, statut et date de recherche facultative.

## Version

octets originaux, métadonnées normalisées, révision source facultative, version locale et date de publication.

## Export

schemaVersion 1, versions publiées et publications arrêtées au début de l’export ; aucun corpus ni session.

## Invariants

Les états acceptés/refusés et leurs transitions sont définis par les critères AC
de [spec.md](spec.md). Identité, date de réception, date source et publication
ne sont jamais substituées l’une à l’autre. Aucun changement du schéma stocké.
