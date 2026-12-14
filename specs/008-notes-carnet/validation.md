# Traçabilité et validation : Cycle des notes et export du carnet

Chaque entrée relie une exigence à son scénario, à la tâche de formalisation et
aux fichiers contenant les assertions pertinentes. Un fichier de tests peut
vérifier plusieurs aspects ; sa présence ne certifie pas tous les détails UI.

| Exigence / scénario | Parcours / tâche | Preuve disponible ou procédure                                                                                                                                                                                                                                       |
| ------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-001 / AC-001     | US1 / T003       | [tests/browser/application.spec.mjs](../../tests/browser/application.spec.mjs)<br>[tests/unit/validation.test.mjs](../../tests/unit/validation.test.mjs)                                                                                                             |
| FR-002 / AC-002     | US1 / T003       | [tests/importer.test.mjs](../../tests/importer.test.mjs)<br>[tests/integration/security.test.mjs](../../tests/integration/security.test.mjs)                                                                                                                         |
| FR-003 / AC-003     | US1 / T003       | [tests/unit/validation.test.mjs](../../tests/unit/validation.test.mjs)<br>[tests/store.test.mjs](../../tests/store.test.mjs)<br>[tests/integration/migration.test.mjs](../../tests/integration/migration.test.mjs)                                                   |
| FR-004 / AC-004     | US1 / T003       | [tests/store.test.mjs](../../tests/store.test.mjs)                                                                                                                                                                                                                   |
| FR-005 / AC-005     | US2 / T004       | [tests/store.test.mjs](../../tests/store.test.mjs)<br>[tests/api.test.mjs](../../tests/api.test.mjs)                                                                                                                                                                 |
| FR-006 / AC-006     | US2 / T004       | [tests/store.test.mjs](../../tests/store.test.mjs)<br>[tests/integration/security.test.mjs](../../tests/integration/security.test.mjs)                                                                                                                               |
| FR-007 / AC-007     | US2 / T004       | [tests/browser/application.spec.mjs](../../tests/browser/application.spec.mjs)<br>[tests/store.test.mjs](../../tests/store.test.mjs)<br>[tests/api.test.mjs](../../tests/api.test.mjs)                                                                               |
| FR-008 / AC-008     | US3 / T005       | [tests/api.test.mjs](../../tests/api.test.mjs)<br>[tests/integration/security.test.mjs](../../tests/integration/security.test.mjs)<br>[tests/integration/archive-export.test.mjs](../../tests/integration/archive-export.test.mjs)                                   |
| FR-009 / AC-009     | US3 / T005       | [tests/integration/archive-export.test.mjs](../../tests/integration/archive-export.test.mjs)                                                                                                                                                                         |
| FR-010 / AC-010     | US3 / T005       | [tests/api.test.mjs](../../tests/api.test.mjs)<br>[tests/integration/cli.test.mjs](../../tests/integration/cli.test.mjs)<br>[tests/integration/migration.test.mjs](../../tests/integration/migration.test.mjs)<br>[tests/store.test.mjs](../../tests/store.test.mjs) |

## Portée des preuves

- Les tests référencés sont présents dans le dépôt et vérifient des données fictives.
- Rejouer `npm run verify` et suivre le [guide de validation](../validation.md).
- Les critères de succès SC couvrent les critères AC du parcours correspondant.
- Chromium ne constitue pas une validation sur appareil Safari/iPhone réel.
- Les contrôles manuels ci-dessus sont des procédures de recette, jamais des preuves de succès.

## Non-régression après croisement tests/specs

FR-002 : `ZIP import checks decompressed CRC for stored and deflated entries`
dans `tests/importer.test.mjs` vérifie les archives valides puis les CRC altérés,
avec et sans compression. `ZIP corruption in the last entry rejects the entire HTTP import before any write`
dans `tests/integration/security.test.mjs` vérifie un rejet HTTP 400 sans document
ni version en attente, même lorsque la corruption concerne le dernier fichier,
puis la réussite de l’archive valide.

Les résultats avant/après et les validations globales sont consignés dans
[le rapport d’exécution](../validation.md).
