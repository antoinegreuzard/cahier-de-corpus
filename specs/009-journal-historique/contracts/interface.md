# Contrat d’interface : Journal et historique des publications

- Catalogue privé fusionnant corpus et carnet ; accueil et journal partagent la source.
- Pagination de 20 publications et 50 changements ; ?publication= sélectionne un événement.
- Actualisation toutes les 60 secondes ; publication sans nouveauté n’ajoute aucun événement.

## Résultats et erreurs

Les critères AC de [la spécification](../spec.md) décrivent les entrées, opérations
et résultats observables. Une réponse invalide ou un refus reste distinct d’une
opération terminée. Les droits sont appliqués côté serveur, pas seulement par
la visibilité des contrôles.

## Sources exactes

- [src/Journal.tsx](../../../src/Journal.tsx)
- [src/data.tsx](../../../src/data.tsx)
- [server/publication-catalog.ts](../../../server/publication-catalog.ts)
- [app/journal/page.tsx](../../../app/journal/page.tsx)
- [app/historique/page.tsx](../../../app/historique/page.tsx)

Ce contrat documente les interfaces existantes sans renommer leurs champs ni
modifier les codes de réponse. Les tests associés sont dans [validation.md](../validation.md).
