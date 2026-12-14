# Plan : Journal et historique des publications

**Date** : 31 octobre 2026 · **Spécification** : [spec.md](spec.md)

## Résumé et périmètre

Consolider le contrat existant et sa traçabilité pour `009-journal-historique`. Il s’agit
d’une reprise documentaire, pas d’une réimplémentation ni d’un déploiement. Les
tâches terminées attestent uniquement les travaux de formalisation de ce lot.

## Contexte technique

Application privée Next.js 16.4.3 / React 19.3.1, TypeScript 7, Node 24, SCSS ;
backend local Node et Worker Cloudflare avec stockage SQLite/Durable Objects.
Les versions verrouillées restent dans package-lock.json. Aucun ajout de
dépendance, migration de données ou changement des interfaces n’est nécessaire.

## Contrôle de constitution

| Principe                    | Application au lot et preuve                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| I — Confidentialité         | Sources de code et fixtures seulement ; droits et refus inclus dans spec.md. Aucun original ni justificatif collecté.           |
| II — Intégrité              | États et provenance séparés ; pas de date, révision ou preuve de mise en service inventée. validation.md distingue les limites. |
| III — Architecture          | Les composants existants listés ci-dessous restent responsables du comportement. Aucun changement de frontière.                 |
| IV — Vérification           | Chaque FR est reliée à AC, US, tâche et preuve ; exécuter test:speckit et les vérifications pertinentes du quickstart.          |
| V — Lecture et exploitation | Liens, droits, horaires et offres gratuites préservés ; validations manuelles externes conditionnelles.                         |

Contrôle avant et après conception documentaire : conforme, aucune dérogation.

## Sources et structure

- [src/Journal.tsx](../../src/Journal.tsx)
- [src/data.tsx](../../src/data.tsx)
- [server/publication-catalog.ts](../../server/publication-catalog.ts)
- [app/journal/page.tsx](../../app/journal/page.tsx)
- [app/historique/page.tsx](../../app/historique/page.tsx)

Les artefacts associés sont [research.md](research.md), [data-model.md](data-model.md),
[contracts/interface.md](contracts/interface.md), [validation.md](validation.md),
[quickstart.md](quickstart.md), [tasks.md](tasks.md) et la
[checklist de qualité](checklists/requirements.md).

## Séquence de réalisation

1. Relire les sources et les tests, conserver les archives documentaires existantes.
2. Formaliser chaque US et ses exigences, y compris refus et cas limites.
3. Relier les exigences aux tests réellement présents et expliciter les preuves manuelles.
4. Contrôler les prérequis Spec Kit, les liens, la complétude de la matrice et le formatage.

## Validation et limites

Les commandes reproductibles figurent dans quickstart.md. Les tests applicatifs
avaient été validés par `npm run verify` sur d0cc9ff dans cette session ; leur
présence est une preuve disponible, pas une nouvelle exécution pour chaque FR.
Le présent lot documentaire reçoit des contrôles ciblés. Les manipulations de
production, fournisseurs ou tâches Work ne sont pas déclenchées par ce plan.

## Recette complémentaire du 31 octobre 2026

Vérifier la sélection directe, le retour à la liste, les deux paginations et les états sans publication. Le test `tests/browser/spec-validation.spec.mjs` complète la preuve de FR-004 sur données fictives. Exécuter les tests ciblés puis `npm run verify` ; conserver les résultats dans [le rapport](../validation.md). Aucun changement de comportement applicatif prévu.

## Correction du comportement autorisée après audit

Le catalogue expose le jour Paris de la publication effective, comme pour le corpus. La date théorique stockée et `lastDailyDate` restent dédiées au calendrier et à son idempotence ; aucune migration ni modification du planificateur.

Commencer par reproduire le défaut avec des tests en échec, appliquer la correction,
puis exécuter les contrôles ciblés et `npm run verify`. Les tests utilisent uniquement
des données fictives. Constitution : confidentialité préservée (I), intégrité et
traçabilité rétablies (II), architecture et dépendances inchangées (III), tests de
non-régression ajoutés (IV), parcours et calendrier préservés (V).
