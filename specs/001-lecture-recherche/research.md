# Décisions : Lecture, recherche et accueil

## Décision

Prendre le code et ses tests comme référence du comportement existant, et séparer
spécification fonctionnelle, contrat technique et états historiques.

## Justification

La demande concerne la couverture documentaire. Une nouvelle architecture ou une
réimplémentation ajouterait un périmètre non demandé. Les sources relues sont :

- [src/Documents.tsx](../../src/Documents.tsx)
- [src/Corpus.tsx](../../src/Corpus.tsx)
- [src/FilePreview.tsx](../../src/FilePreview.tsx)
- [src/IndexAdmin.tsx](../../src/IndexAdmin.tsx)
- [src/HomeDocumentsAdmin.tsx](../../src/HomeDocumentsAdmin.tsx)
- [server/content-index.ts](../../server/content-index.ts)
- [server/document-catalog.ts](../../server/document-catalog.ts)
- [server/home-documents.ts](../../server/home-documents.ts)

## Alternatives écartées

- Déplacer seulement les anciennes procédures : insuffisant pour tracer les exigences.
- Reconstituer des tâches historiques d’implémentation marquées terminées : preuves absentes.
- Assimiler tests synthétiques et mise en service : ne démontre ni accès réel ni exécution planifiée.

## Résultat de recherche

Les contrats et exceptions retenus sont explicités dans spec.md et validation.md.
Les dépendances techniques existantes sont conservées ; aucune inconnue de choix
d’architecture ne bloque ce lot. Les preuves opérationnelles absentes sont recensées
comme telles, sans hypothèse de réussite.

## Décision après audit du 31 octobre 2026

Le croisement tests/specs a reproduit un écart à FR-003. La demande suivante autorise
sa correction applicative au-delà de la formalisation initiale. La recherche conserve tous les termes et leurs caractères dans la requête bornée par les routes existantes. Les tokens restent cités pour neutraliser les opérateurs FTS ; le plafond de résultats reste inchangé.
