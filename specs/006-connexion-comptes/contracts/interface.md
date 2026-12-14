# Contrat d’interface : Comptes et autorisations de consultation

- Fournisseurs activables indépendamment ; configuration partielle refusée.
- Google et GitHub autorisent l’administrateur défini ; GitHub ne crée pas de lecteur.
- La gestion des autorisations est réservée à l’administrateur ; les sessions sont détaillées dans 007.

## Résultats et erreurs

Les critères AC de [la spécification](../spec.md) décrivent les entrées, opérations
et résultats observables. Une réponse invalide ou un refus reste distinct d’une
opération terminée. Les droits sont appliqués côté serveur, pas seulement par
la visibilité des contrôles.

## Sources exactes

- [server/account-login.ts](../../../server/account-login.ts)
- [server/oauth-state.ts](../../../server/oauth-state.ts)
- [server/reader-access.ts](../../../server/reader-access.ts)
- [src/ReaderAccessAdmin.tsx](../../../src/ReaderAccessAdmin.tsx)
- [src/PrivateGate.tsx](../../../src/PrivateGate.tsx)
- [worker/index.ts](../../../worker/index.ts)

Ce contrat documente les interfaces existantes sans renommer leurs champs ni
modifier les codes de réponse. Les tests associés sont dans [validation.md](../validation.md).
