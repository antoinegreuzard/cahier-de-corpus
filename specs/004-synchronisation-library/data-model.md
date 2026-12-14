# Modèle métier : Synchronisation CLI historique des quatre documents

## Source

dossier personnel exact et quatre identités canoniques, révision/date éventuellement nulles.

## Intention

opération persistée avant écriture, état confirmé/incertain/conflit.

## Registre

historique durable des résultats, verrou partagé exclusif sans expiration automatique.

## Invariants

Les états acceptés/refusés et leurs transitions sont définis par les critères AC
de [spec.md](spec.md). Identité, date de réception, date source et publication
ne sont jamais substituées l’une à l’autre. Aucun changement du schéma stocké.
