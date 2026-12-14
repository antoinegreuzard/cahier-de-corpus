# Contrat d’interface : Cycle des notes et export du carnet

- Import manuel de fichiers, dossier, ZIP ou manifeste ; seuls les administrateurs écrivent.
- Consultation/comparaison et téléchargement limités aux versions publiées.
- Export JSON du carnet puis réimport ; /feed.xml reste retiré (410 vide).
- L’import dossier/ZIP du carnet filtre les formats admis ; il ne suit pas la règle de tous formats du corpus v3.

## Résultats et erreurs

Les critères AC de [la spécification](../spec.md) décrivent les entrées, opérations
et résultats observables. Une réponse invalide ou un refus reste distinct d’une
opération terminée. Les droits sont appliqués côté serveur, pas seulement par
la visibilité des contrôles.

## Sources exactes

- [src/Admin.tsx](../../../src/Admin.tsx)
- [src/Reader.tsx](../../../src/Reader.tsx)
- [server/archive.ts](../../../server/archive.ts)
- [server/importer.ts](../../../server/importer.ts)
- [server/archive-export.ts](../../../server/archive-export.ts)
- [server/schedule.ts](../../../server/schedule.ts)
- [shared/types.ts](../../../shared/types.ts)

Ce contrat documente les interfaces existantes sans renommer leurs champs ni
modifier les codes de réponse. Les tests associés sont dans [validation.md](../validation.md).
