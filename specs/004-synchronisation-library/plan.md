# Plan : Synchronisation CLI historique des quatre documents

**Date** : 31 octobre 2026 · **Spécification** : [spec.md](spec.md)

## Résumé et périmètre

Consolider le contrat existant et sa traçabilité pour `004-synchronisation-library`. Il s’agit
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

- [scripts/library-sync.ts](../../scripts/library-sync.ts)
- [scripts/library-sync/core.ts](../../scripts/library-sync/core.ts)
- [scripts/library-sync/backend.ts](../../scripts/library-sync/backend.ts)
- [scripts/library-sync/scope.ts](../../scripts/library-sync/scope.ts)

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

Vérifier l’échec du deuxième original, la conservation du premier import et la reprise sans doublon. Le test `tests/integration/library-sync.test.mjs` complète la preuve de FR-008 sur données fictives. Exécuter les tests ciblés puis `npm run verify` ; conserver les résultats dans [le rapport](../validation.md). Aucun changement de comportement applicatif prévu.

## Décision d’exploitation du 31 octobre 2026

Ne pas développer d’adaptateur CLI pour le parcours actuel. L’entrée
`npm run sync:library` reste une commande historique explicite ; aucun workflow
`.github/workflows/` ne l’invoque. La tâche Work active utilise le prompt corpus
v3, les originaux natifs Library et OAuth MCP. Elle a déjà validé le corpus sans
cet adaptateur. FR-007 et la recette T009 deviennent conditionnelles à une future
réactivation du CLI. Aucun faux adaptateur ni secret supplémentaire n’est créé.

Conserver le code et les tests : `worker/connection.ts` importe `BACKEND_URL`
depuis `scripts/library-sync/scope.ts`, et `server/library-transfer.ts` réutilise
`SCOPE`, `sourceKey` et `sourceUrl`. Aucun retrait de ces interfaces n’est demandé.
