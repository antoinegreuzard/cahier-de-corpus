# Décisions : Transfert, publication et conservation du corpus

## Décision

Prendre le code et ses tests comme référence du comportement existant, et séparer
spécification fonctionnelle, contrat technique et états historiques.

## Justification

La demande concerne la couverture documentaire. Une nouvelle architecture ou une
réimplémentation ajouterait un périmètre non demandé. Les sources relues sont :

- [server/corpus.ts](../../server/corpus.ts)
- [server/corpus-storage.ts](../../server/corpus-storage.ts)
- [server/corpus-retention.ts](../../server/corpus-retention.ts)
- [server/corpus-reader.ts](../../server/corpus-reader.ts)
- [worker/corpus-transfer.ts](../../worker/corpus-transfer.ts)

## Alternatives écartées

- Déplacer seulement les anciennes procédures : insuffisant pour tracer les exigences.
- Reconstituer des tâches historiques d’implémentation marquées terminées : preuves absentes.
- Assimiler tests synthétiques et mise en service : ne démontre ni accès réel ni exécution planifiée.

## Résultat de recherche

Les contrats et exceptions retenus sont explicités dans spec.md et validation.md.
Les dépendances techniques existantes sont conservées ; aucune inconnue de choix
d’architecture ne bloque ce lot. Les preuves opérationnelles absentes sont recensées
comme telles, sans hypothèse de réussite.
