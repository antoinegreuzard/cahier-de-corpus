# Décisions : Journal et historique des publications

## Décision

Prendre le code et ses tests comme référence du comportement existant, et séparer
spécification fonctionnelle, contrat technique et états historiques.

## Justification

La demande concerne la couverture documentaire. Une nouvelle architecture ou une
réimplémentation ajouterait un périmètre non demandé. Les sources relues sont :

- [src/Journal.tsx](../../src/Journal.tsx)
- [src/data.tsx](../../src/data.tsx)
- [server/publication-catalog.ts](../../server/publication-catalog.ts)
- [app/journal/page.tsx](../../app/journal/page.tsx)
- [app/historique/page.tsx](../../app/historique/page.tsx)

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
sa correction applicative au-delà de la formalisation initiale. Le catalogue expose le jour Paris de la publication effective, comme pour le corpus. La date théorique stockée et `lastDailyDate` restent dédiées au calendrier et à son idempotence ; aucune migration ni modification du planificateur.
