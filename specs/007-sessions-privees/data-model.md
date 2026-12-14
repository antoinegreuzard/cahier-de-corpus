# Modèle métier : Sessions et confidentialité

## Session

identifiant aléatoire, rôle, échéance huit heures après authentification et époque de justificatifs.

## Contrôle

en cours, autorisé, refusé ou erreur réseau ; les archives restent masquées pendant le contrôle.

## Déconnexion

invalide session et cookie ; propagée aux autres onglets.

## Invariants

Les états acceptés/refusés et leurs transitions sont définis par les critères AC
de [spec.md](spec.md). Identité, date de réception, date source et publication
ne sont jamais substituées l’une à l’autre. Aucun changement du schéma stocké.
