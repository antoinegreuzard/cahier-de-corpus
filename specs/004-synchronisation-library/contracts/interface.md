# Contrat d’interface : Synchronisation CLI historique des quatre documents

- CLI --inspect / --dry-run / --apply ; --apply exige un adaptateur de confiance explicite.
- L’adaptateur doit fournir des originaux cohérents et leur provenance ; aucune API Library publique supposée.
- Les justificatifs sont injectés ; aucun repli vers un ancien fichier de clé.

## Résultats et erreurs

Les critères AC de [la spécification](../spec.md) décrivent les entrées, opérations
et résultats observables. Une réponse invalide ou un refus reste distinct d’une
opération terminée. Les droits sont appliqués côté serveur, pas seulement par
la visibilité des contrôles.

## Sources exactes

- [scripts/library-sync.ts](../../../scripts/library-sync.ts)
- [scripts/library-sync/core.ts](../../../scripts/library-sync/core.ts)
- [scripts/library-sync/backend.ts](../../../scripts/library-sync/backend.ts)
- [scripts/library-sync/scope.ts](../../../scripts/library-sync/scope.ts)

Ce contrat documente les interfaces existantes sans renommer leurs champs ni
modifier les codes de réponse. Les tests associés sont dans [validation.md](../validation.md).
