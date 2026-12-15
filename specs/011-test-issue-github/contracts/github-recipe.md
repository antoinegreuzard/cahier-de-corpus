# Contrat de procédure GitHub

## Nature et entrées

Contrat documentaire d’utilisation des interfaces GitHub existantes ; aucun nouvel
endpoint ni changement d’API de l’application.

Entrées : identité fixe `OWNER/REPOSITORY#71`, demande de test source,
accès GitHub autorisé et [scénarios de la spécification](../spec.md).
La planification ne déclenche aucune opération sur l’issue.

## Opérations lors de la future recette

| Opération                                    | Précondition                                                                  | Résultat observable                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Consulter le témoin par son URL canonique    | Accès en lecture disponible                                                   | Dépôt, numéro, titre, description et état lus ; sinon raison de non-vérification |
| Comparer l’identité et le contenu            | Consultation réussie                                                          | Identité conforme ou écart explicite, sans chercher un témoin de remplacement    |
| Fermer le témoin existant                    | Recette en phase d’exécution autorisée, identité conforme et état ouvert relu | Demande de fermeture uniquement pour #71, suivie d’une lecture                   |
| Conserver l’état fermé                       | Lecture réussie indiquant fermé                                               | Aucune mutation ni réouverture                                                   |
| Relire après fermeture ou résultat incertain | Accès en lecture                                                              | Fermé confirmé, ouvert constaté ou résultat non confirmé                         |
| Consigner le bilan                           | Observations disponibles, y compris échecs                                    | Bilan consultable avec résultats séparés et limites explicites                   |

## Sortie et invariants

Sortie prévue : `specs/011-test-issue-github/recette.md`, créé seulement à la
recette, selon le [modèle documentaire](../data-model.md).

- FR-001 : dépôt, numéro, titre et description effectivement comparés.
- FR-002 : zéro création supplémentaire, y compris en cas d’échec.
- FR-003 : accès refusé, indisponibilité et lecture impossible ne donnent pas un succès.
- FR-004 : succès final seulement avec preuve consultable et état fermé confirmé.
- FR-005 : conversion des tâches, ordre des dépendances et déduplication de conversion
  explicitement marqués « non effectués ».
- FR-006 : contenu fictif public uniquement ; aucun secret, corpus ou changement produit.

Un accusé de réception de mutation ne remplace pas la relecture. Après un résultat
incertain, relire avant toute nouvelle tentative. Aucune création de commentaire
GitHub n’est nécessaire à ce contrat.
