# Checklist de qualité : recette d’une issue GitHub de test

**Objectif** : vérifier que la spécification est complète et prête pour la planification.
**Création** : 2026-10-31
**Fonctionnalité** : [spec.md](../spec.md)

Les cases attestent la qualité des exigences après revue, pas l’exécution de la recette.

## Qualité du contenu

- [x] Aucun détail d’implémentation imposé.
- [x] Besoin et valeur pour le responsable du dépôt explicités.
- [x] Texte accessible aux parties prenantes non techniques.
- [x] Toutes les sections obligatoires renseignées.

## Complétude des exigences

- [x] Aucun point de clarification bloquant.
- [x] Exigences testables et non ambiguës.
- [x] Critères de succès mesurables.
- [x] Critères indépendants de la solution d’implémentation.
- [x] Scénarios d’acceptation définis.
- [x] Cas limites identifiés.
- [x] Périmètre clairement délimité.
- [x] Hypothèses et dépendances explicites.

## Préparation de la fonctionnalité

- [x] Chaque exigence FR-001 à FR-006 possède son critère AC correspondant.
- [x] Les deux parcours couvrent identification et clôture de la recette.
- [x] Les résultats SC-001 à SC-004 sont vérifiables par les scénarios.
- [x] Aucun choix technique ne remplace l’expression du besoin.

## Notes de revue

Revue effectuée le 31 octobre 2026 : 16 critères satisfaits.
« La reprise de cette recette DOIT réutiliser l’issue #71 » borne le test à un
seul témoin. « Les contrôles de conversion des tâches non effectués » évite
un succès indûment généralisé à l’extension. FR-006 applique les contraintes
de confidentialité et d’exploitation de la constitution.

Aucune clarification bloquante. Prochaine étape : `$speckit-plan`.
