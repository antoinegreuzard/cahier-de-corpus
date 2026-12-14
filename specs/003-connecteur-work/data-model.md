# Modèle métier : Connexion et transferts Work

## Connexion

consentement administrateur, permissions limitées, jetons renouvelables et révocables.

## Export v2

quatre identités exactes, révisions et dates requises, originaux vérifiables.

## Reçu

résultat de transfert, dernier succès et éventuel échec ; ne prouve pas une connexion Work actuelle.

## Invariants

Les états acceptés/refusés et leurs transitions sont définis par les critères AC
de [spec.md](spec.md). Identité, date de réception, date source et publication
ne sont jamais substituées l’une à l’autre. Aucun changement du schéma stocké.
