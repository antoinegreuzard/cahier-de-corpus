# Traçabilité et validation : Transfert, publication et conservation du corpus

Chaque entrée relie une exigence à son scénario, à la tâche de formalisation et
aux fichiers contenant les assertions pertinentes. Un fichier de tests peut
vérifier plusieurs aspects ; sa présence ne certifie pas tous les détails UI.

| Exigence / scénario | Parcours / tâche | Preuve disponible ou procédure                                                                                                                                                                                                                                   |
| ------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-001 / AC-001     | US1 / T003       | [tests/integration/corpus.test.mjs](../../tests/integration/corpus.test.mjs)                                                                                                                                                                                     |
| FR-002 / AC-002     | US1 / T003       | [tests/cloud/corpus-resume.test.mjs](../../tests/cloud/corpus-resume.test.mjs)<br>[tests/integration/corpus.test.mjs](../../tests/integration/corpus.test.mjs)<br>[tests/integration/corpus-counters.test.mjs](../../tests/integration/corpus-counters.test.mjs) |
| FR-003 / AC-003     | US1 / T003       | [tests/integration/corpus-upload-atomic.test.mjs](../../tests/integration/corpus-upload-atomic.test.mjs)<br>[tests/integration/corpus-storage.test.mjs](../../tests/integration/corpus-storage.test.mjs)                                                         |
| FR-004 / AC-004     | US2 / T004       | [tests/integration/corpus.test.mjs](../../tests/integration/corpus.test.mjs)                                                                                                                                                                                     |
| FR-005 / AC-005     | US2 / T004       | [tests/integration/corpus.test.mjs](../../tests/integration/corpus.test.mjs)                                                                                                                                                                                     |
| FR-006 / AC-006     | US3 / T005       | [tests/integration/corpus-retention.test.mjs](../../tests/integration/corpus-retention.test.mjs)<br>[tests/integration/corpus-storage.test.mjs](../../tests/integration/corpus-storage.test.mjs)                                                                 |
| FR-007 / AC-007     | US3 / T005       | [tests/integration/corpus-retention.test.mjs](../../tests/integration/corpus-retention.test.mjs)                                                                                                                                                                 |
| FR-008 / AC-008     | US3 / T005       | [tests/cloud/corpus-html-security.test.mjs](../../tests/cloud/corpus-html-security.test.mjs)<br>[tests/integration/corpus-read-release.test.mjs](../../tests/integration/corpus-read-release.test.mjs)                                                           |
| FR-009 / AC-009     | US3 / T007       | [tests/cloud/corpus.test.mjs](../../tests/cloud/corpus.test.mjs)<br>[tests/integration/corpus-retention.test.mjs](../../tests/integration/corpus-retention.test.mjs)                                                                                             |
| FR-010 / AC-010     | US3 / T008       | [tests/integration/corpus-retention.test.mjs](../../tests/integration/corpus-retention.test.mjs)<br>[tests/cloud/corpus.test.mjs](../../tests/cloud/corpus.test.mjs)                                                                                             |
| FR-011 / AC-011     | US4 / T009       | [tests/integration/corpus-r2-budget.test.mjs](../../tests/integration/corpus-r2-budget.test.mjs)                                                                                                                                                                 |
| FR-012 / AC-012     | US4 / T010       | [tests/cloud/corpus-r2-storage.test.mjs](../../tests/cloud/corpus-r2-storage.test.mjs)<br>[tests/cloud/corpus-r2-rollout.test.mjs](../../tests/cloud/corpus-r2-rollout.test.mjs)                                                                                 |
| FR-013 / AC-013     | US4 / T011       | [tests/cloud/corpus-r2-rollout.test.mjs](../../tests/cloud/corpus-r2-rollout.test.mjs)                                                                                                                                                                           |
| FR-014 / AC-014     | US4 / T012       | [tests/cloud/corpus-r2-rollout.test.mjs](../../tests/cloud/corpus-r2-rollout.test.mjs)                                                                                                                                                                           |

## Portée des preuves

- Les tests référencés sont présents dans le dépôt et vérifient des données fictives.
- Rejouer `npm run verify` et suivre le [guide de validation](../validation.md).
- Les critères de succès SC couvrent les critères AC du parcours correspondant.
- Chromium ne constitue pas une validation sur appareil Safari/iPhone réel.
- Les contrôles manuels ci-dessus sont des procédures de recette, jamais des preuves de succès.
- Vérifier la reprise dans un espace Work de test : relever l’état sans `runId`, suivre le `run.id` lors d’une attente de capacité puis vérifier que la reprise utilise la même session, sans créer une tâche supplémentaire. Le passage dans le runtime Work réel dépend de la mise en service du prompt versionné.
- Vérifier le stockage privé R2 avec des données fictives : relever l’usage du compte et valider le plafond, les transferts pilotes, la publication, la copie complète et le retour arrière, selon la [procédure](../../docs/corpus-r2-rollout.md). Ces éléments demandent leurs propres preuves de production.
