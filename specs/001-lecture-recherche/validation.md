# Traçabilité et validation : Lecture, recherche et accueil

Chaque entrée relie une exigence à son scénario, à la tâche de formalisation et
aux fichiers contenant les assertions pertinentes. Un fichier de tests peut
vérifier plusieurs aspects ; sa présence ne certifie pas tous les détails UI.

| Exigence / scénario | Parcours / tâche | Preuve disponible ou procédure                                                                                                                                                                                                                                           |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| FR-001 / AC-001     | US1 / T003       | [tests/integration/document-catalog.test.mjs](../../tests/integration/document-catalog.test.mjs)                                                                                                                                                                         |
| FR-002 / AC-002     | US1 / T003       | [tests/browser/reading.spec.mjs](../../tests/browser/reading.spec.mjs)<br>[tests/browser/search-navigation.spec.mjs](../../tests/browser/search-navigation.spec.mjs)                                                                                                     |
| FR-003 / AC-003     | US1 / T003       | [tests/integration/content-index.test.mjs](../../tests/integration/content-index.test.mjs)                                                                                                                                                                               |
| FR-004 / AC-004     | US2 / T004       | [tests/browser/formats.spec.mjs](../../tests/browser/formats.spec.mjs)<br>[tests/unit/file-preview.test.mjs](../../tests/unit/file-preview.test.mjs)<br>[tests/integration/file-preview.test.mjs](../../tests/integration/file-preview.test.mjs)                         |
| FR-005 / AC-005     | US2 / T004       | [tests/browser/reading.spec.mjs](../../tests/browser/reading.spec.mjs)<br>[tests/integration/content-index.test.mjs](../../tests/integration/content-index.test.mjs)                                                                                                     |
| FR-006 / AC-006     | US3 / T005       | [tests/integration/coverage-details.test.mjs](../../tests/integration/coverage-details.test.mjs)<br>[tests/browser/home-coverage.spec.mjs](../../tests/browser/home-coverage.spec.mjs)                                                                                   |
| FR-007 / AC-007     | US3 / T005       | [tests/integration/content-index.test.mjs](../../tests/integration/content-index.test.mjs)<br>[tests/integration/coverage-details.test.mjs](../../tests/integration/coverage-details.test.mjs)<br>[tests/browser/reading.spec.mjs](../../tests/browser/reading.spec.mjs) |
| FR-008 / AC-008     | US3 / T005       | [tests/integration/home-documents.test.mjs](../../tests/integration/home-documents.test.mjs)<br>[tests/browser/home-coverage.spec.mjs](../../tests/browser/home-coverage.spec.mjs)                                                                                       |
| FR-009 / AC-009     | US2 / T004       | [tests/unit/file-preview.test.mjs](../../tests/unit/file-preview.test.mjs)<br>[tests/browser/formats.spec.mjs](../../tests/browser/formats.spec.mjs)                                                                                                                     |

## Portée des preuves

- Les tests référencés sont présents dans le dépôt et vérifient des données fictives.
- Rejouer `npm run verify` et suivre le [guide de validation](../validation.md).
- Les critères de succès SC couvrent les critères AC du parcours correspondant.
- Chromium ne constitue pas une validation sur appareil Safari/iPhone réel.
- Les contrôles manuels ci-dessus sont des procédures de recette, jamais des preuves de succès.

## Non-régression après croisement tests/specs

FR-003 : le test `content search requires every term beyond eight words and preserves long tokens`
dans `tests/integration/content-index.test.mjs` vérifie le neuvième terme,
son absence, les accents et la casse, deux mots distincts après le 80e caractère,
ainsi qu’une requête de 300 caractères. Tous les termes doivent participer au
filtrage ; une absence ne doit pas être masquée par une troncature.

Les résultats avant/après et les validations globales sont consignés dans
[le rapport d’exécution](../validation.md).
