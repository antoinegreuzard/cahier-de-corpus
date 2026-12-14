# Contrat d’interface : Navigation, accessibilité et confidentialité des mesures

- Routes /, /documents, /documents/[id], /corpus, /journal, /historique, /administration et page inconnue.
- Conversion des anciens signets #/… ; liens externes séparés des routes internes.
- Mesures uniquement sur les hôtes prévus ; pas de télémétrie sur localhost/aperçus.

## Résultats et erreurs

Les critères AC de [la spécification](../spec.md) décrivent les entrées, opérations
et résultats observables. Une réponse invalide ou un refus reste distinct d’une
opération terminée. Les droits sont appliqués côté serveur, pas seulement par
la visibilité des contrôles.

## Sources exactes

- [src/Shell.tsx](../../../src/Shell.tsx)
- [src/AppLink.tsx](../../../src/AppLink.tsx)
- [src/ReadingTools.tsx](../../../src/ReadingTools.tsx)
- [src/Telemetry.tsx](../../../src/Telemetry.tsx)
- [shared/navigation.ts](../../../shared/navigation.ts)
- [shared/telemetry.ts](../../../shared/telemetry.ts)
- [app/not-found.tsx](../../../app/not-found.tsx)

Ce contrat documente les interfaces existantes sans renommer leurs champs ni
modifier les codes de réponse. Les tests associés sont dans [validation.md](../validation.md).
