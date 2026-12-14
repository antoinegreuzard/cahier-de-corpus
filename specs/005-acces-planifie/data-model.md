# Modèle métier : Réception planifiée et calendrier de publication

## Échéance

heure locale Europe/Paris, réception proposée à 19 h 30 et publication à 20 h.

## Publication

dernier contrôle et date effective, sans événement fictif pour un contenu inchangé.

## Preuve opérationnelle

contexte planifié, accès source, persistance et reçus de deux essais.

## Invariants

Les états acceptés/refusés et leurs transitions sont définis par les critères AC
de [spec.md](spec.md). Identité, date de réception, date source et publication
ne sont jamais substituées l’une à l’autre. Aucun changement du schéma stocké.
