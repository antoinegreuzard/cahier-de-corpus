# Contrat d’interface : Connexion et transferts Work

- OAuth/PKCE ouvre le connecteur MCP ; lecteur et consentement intersite refusés.
- Applications acceptées : ChatGPT et Claude, chacune avec ses propres outils. Claude utilise `cahier_files_list`, `cahier_files_begin`, `cahier_files_inventory`, `PUT /api/connect/upload/<identifiant>` et `cahier_files_commit`.
- Le contrat historique à quatre fichiers reste distinct du transfert corpus v3 de 002.
- Téléchargements Work vérifiés côté serveur ; secrets et URL sensibles absents des messages d’erreur.

## Résultats et erreurs

Les critères AC de [la spécification](../spec.md) décrivent les entrées, opérations
et résultats observables. Une réponse invalide ou un refus reste distinct d’une
opération terminée. Les droits sont appliqués côté serveur, pas seulement par
la visibilité des contrôles.

## Sources exactes

- [worker/connection.ts](../../../worker/connection.ts)
- [worker/mcp.ts](../../../worker/mcp.ts)
- [server/library-transfer.ts](../../../server/library-transfer.ts)
- [server/work-file.ts](../../../server/work-file.ts)
- [server/sync-status.ts](../../../server/sync-status.ts)

Ce contrat documente les interfaces existantes sans renommer leurs champs ni
modifier les codes de réponse. Les tests associés sont dans [validation.md](../validation.md).
