# Contrat d’interface : Sessions et confidentialité

- Authentification par clé ou compte autorisé ; droits définis dans 006.
- Session privée sans cache partagé ; les originaux et exports ne sont pas publics.
- Persistance des sessions dans Cloudflare ; aucune promesse de persistance de la mémoire du serveur Node local.

## Résultats et erreurs

Les critères AC de [la spécification](../spec.md) décrivent les entrées, opérations
et résultats observables. Une réponse invalide ou un refus reste distinct d’une
opération terminée. Les droits sont appliqués côté serveur, pas seulement par
la visibilité des contrôles.

## Sources exactes

- [src/SessionBoundary.tsx](../../../src/SessionBoundary.tsx)
- [src/PrivateGate.tsx](../../../src/PrivateGate.tsx)
- [src/data.tsx](../../../src/data.tsx)
- [server/app.ts](../../../server/app.ts)
- [worker/storage.ts](../../../worker/storage.ts)
- [server/login-limit.ts](../../../server/login-limit.ts)

Ce contrat documente les interfaces existantes sans renommer leurs champs ni
modifier les codes de réponse. Les tests associés sont dans [validation.md](../validation.md).
