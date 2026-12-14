# Décisions : Comptes et autorisations de consultation

## Décision

Prendre le code et ses tests comme référence du comportement existant, et séparer
spécification fonctionnelle, contrat technique et états historiques.

## Justification

La demande concerne la couverture documentaire. Une nouvelle architecture ou une
réimplémentation ajouterait un périmètre non demandé. Les sources relues sont :

- [server/account-login.ts](../../server/account-login.ts)
- [server/oauth-state.ts](../../server/oauth-state.ts)
- [server/reader-access.ts](../../server/reader-access.ts)
- [src/ReaderAccessAdmin.tsx](../../src/ReaderAccessAdmin.tsx)
- [src/PrivateGate.tsx](../../src/PrivateGate.tsx)
- [worker/index.ts](../../worker/index.ts)

## Alternatives écartées

- Déplacer seulement les anciennes procédures : insuffisant pour tracer les exigences.
- Reconstituer des tâches historiques d’implémentation marquées terminées : preuves absentes.
- Assimiler tests synthétiques et mise en service : ne démontre ni accès réel ni exécution planifiée.

## Résultat de recherche

Les contrats et exceptions retenus sont explicités dans spec.md et validation.md.
Les dépendances techniques existantes sont conservées ; aucune inconnue de choix
d’architecture ne bloque ce lot. Les preuves opérationnelles absentes sont recensées
comme telles, sans hypothèse de réussite.
