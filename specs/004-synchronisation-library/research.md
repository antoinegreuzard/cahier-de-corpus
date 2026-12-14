# Décisions : Synchronisation CLI historique des quatre documents

## Décision

Prendre le code et ses tests comme référence du comportement existant, et séparer
spécification fonctionnelle, contrat technique et états historiques.

## Justification

La demande concerne la couverture documentaire. Une nouvelle architecture ou une
réimplémentation ajouterait un périmètre non demandé. Les sources relues sont :

- [scripts/library-sync.ts](../../scripts/library-sync.ts)
- [scripts/library-sync/core.ts](../../scripts/library-sync/core.ts)
- [scripts/library-sync/backend.ts](../../scripts/library-sync/backend.ts)
- [scripts/library-sync/scope.ts](../../scripts/library-sync/scope.ts)

## Alternatives écartées

- Déplacer seulement les anciennes procédures : insuffisant pour tracer les exigences.
- Reconstituer des tâches historiques d’implémentation marquées terminées : preuves absentes.
- Assimiler tests synthétiques et mise en service : ne démontre ni accès réel ni exécution planifiée.

## Résultat de recherche

Les contrats et exceptions retenus sont explicités dans spec.md et validation.md.
Les dépendances techniques existantes sont conservées ; aucune inconnue de choix
d’architecture ne bloque ce lot. Les preuves opérationnelles absentes sont recensées
comme telles, sans hypothèse de réussite.

## Décision d’exploitation du 31 octobre 2026

Ne pas développer d’adaptateur CLI pour le parcours actuel. L’entrée
`npm run sync:library` reste une commande historique explicite ; aucun workflow
`.github/workflows/` ne l’invoque. La tâche Work active utilise le prompt corpus
v3, les originaux natifs Library et OAuth MCP. Elle a déjà validé le corpus sans
cet adaptateur. FR-007 et la recette T009 deviennent conditionnelles à une future
réactivation du CLI. Aucun faux adaptateur ni secret supplémentaire n’est créé.

Conserver le code et les tests : `worker/connection.ts` importe `BACKEND_URL`
depuis `scripts/library-sync/scope.ts`, et `server/library-transfer.ts` réutilise
`SCOPE`, `sourceKey` et `sourceUrl`. Aucun retrait de ces interfaces n’est demandé.
