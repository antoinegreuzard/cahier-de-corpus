# Décisions : Cycle des notes et export du carnet

## Décision

Prendre le code et ses tests comme référence du comportement existant, et séparer
spécification fonctionnelle, contrat technique et états historiques.

## Justification

La demande concerne la couverture documentaire. Une nouvelle architecture ou une
réimplémentation ajouterait un périmètre non demandé. Les sources relues sont :

- [src/Admin.tsx](../../src/Admin.tsx)
- [src/Reader.tsx](../../src/Reader.tsx)
- [server/archive.ts](../../server/archive.ts)
- [server/importer.ts](../../server/importer.ts)
- [server/archive-export.ts](../../server/archive-export.ts)
- [server/schedule.ts](../../server/schedule.ts)
- [shared/types.ts](../../shared/types.ts)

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

Le croisement tests/specs a reproduit un écart à FR-002. La demande suivante autorise
sa correction applicative au-delà de la formalisation initiale. Le CRC est calculé sur les octets décompressés avant leur ajout au lot. Une erreur rejette toute la lecture du ZIP avant appel à l’import transactionnel. Les limites de taille et exclusions existantes restent appliquées.
