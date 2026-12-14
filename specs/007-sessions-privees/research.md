# Décisions : Sessions et confidentialité

## Décision

Prendre le code et ses tests comme référence du comportement existant, et séparer
spécification fonctionnelle, contrat technique et états historiques.

## Justification

La demande concerne la couverture documentaire. Une nouvelle architecture ou une
réimplémentation ajouterait un périmètre non demandé. Les sources relues sont :

- [src/SessionBoundary.tsx](../../src/SessionBoundary.tsx)
- [src/PrivateGate.tsx](../../src/PrivateGate.tsx)
- [src/data.tsx](../../src/data.tsx)
- [server/app.ts](../../server/app.ts)
- [worker/storage.ts](../../worker/storage.ts)
- [server/login-limit.ts](../../server/login-limit.ts)

## Alternatives écartées

- Déplacer seulement les anciennes procédures : insuffisant pour tracer les exigences.
- Reconstituer des tâches historiques d’implémentation marquées terminées : preuves absentes.
- Assimiler tests synthétiques et mise en service : ne démontre ni accès réel ni exécution planifiée.

## Résultat de recherche

Les contrats et exceptions retenus sont explicités dans spec.md et validation.md.
Les dépendances techniques existantes sont conservées ; aucune inconnue de choix
d’architecture ne bloque ce lot. Les preuves opérationnelles absentes sont recensées
comme telles, sans hypothèse de réussite.
