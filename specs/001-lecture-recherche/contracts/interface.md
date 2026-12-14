# Contrat d’interface : Lecture, recherche et accueil

- Catalogue privé commun aux notes et au corpus ; navigation et filtres dans l’URL.
- Lecteurs adaptés aux formats ; téléchargement original toujours distinct de l’aperçu.
- Administration de l’index et sélection de l’accueil réservées à l’administrateur.

## Résultats et erreurs

Les critères AC de [la spécification](../spec.md) décrivent les entrées, opérations
et résultats observables. Une réponse invalide ou un refus reste distinct d’une
opération terminée. Les droits sont appliqués côté serveur, pas seulement par
la visibilité des contrôles.

## Sources exactes

- [src/Documents.tsx](../../../src/Documents.tsx)
- [src/Corpus.tsx](../../../src/Corpus.tsx)
- [src/FilePreview.tsx](../../../src/FilePreview.tsx)
- [src/IndexAdmin.tsx](../../../src/IndexAdmin.tsx)
- [src/HomeDocumentsAdmin.tsx](../../../src/HomeDocumentsAdmin.tsx)
- [server/content-index.ts](../../../server/content-index.ts)
- [server/document-catalog.ts](../../../server/document-catalog.ts)
- [server/home-documents.ts](../../../server/home-documents.ts)

Ce contrat documente les interfaces existantes sans renommer leurs champs ni
modifier les codes de réponse. Les tests associés sont dans [validation.md](../validation.md).
