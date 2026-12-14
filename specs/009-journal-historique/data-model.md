# Modèle métier : Journal et historique des publications

## Publication

identifiant, date effective, compteurs et origine carnet/corpus.

## Changement

ajout/modification/retrait, chemin, versions précédente/courante et disponibilité des octets.

## Sélection

publication et pages de publications/changements ; état vide explicite.

## Invariants

Les états acceptés/refusés et leurs transitions sont définis par les critères AC
de [spec.md](spec.md). Identité, date de réception, date source et publication
ne sont jamais substituées l’une à l’autre. Aucun changement du schéma stocké.
