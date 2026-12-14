# Traçabilité et validation : Journal et historique des publications

Chaque entrée relie une exigence à son scénario, à la tâche de formalisation et
aux fichiers contenant les assertions pertinentes. Un fichier de tests peut
vérifier plusieurs aspects ; sa présence ne certifie pas tous les détails UI.

| Exigence / scénario | Parcours / tâche | Preuve disponible ou procédure                                                                                                                                                                             |
| ------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-001 / AC-001     | US1 / T003       | [tests/integration/publication-catalog.test.mjs](../../tests/integration/publication-catalog.test.mjs)                                                                                                     |
| FR-002 / AC-002     | US1 / T003       | [tests/integration/publication-catalog.test.mjs](../../tests/integration/publication-catalog.test.mjs)<br>[tests/browser/spec-validation.spec.mjs](../../tests/browser/spec-validation.spec.mjs)           |
| FR-003 / AC-003     | US2 / T004       | [tests/integration/publication-catalog.test.mjs](../../tests/integration/publication-catalog.test.mjs)                                                                                                     |
| FR-004 / AC-004     | US2 / T004       | [tests/browser/spec-validation.spec.mjs](../../tests/browser/spec-validation.spec.mjs) : sélection directe, retour, pagination et état vide automatisés ; voir le rapport d’exécution.                     |
| FR-005 / AC-005     | US2 / T004       | [tests/integration/publication-catalog.test.mjs](../../tests/integration/publication-catalog.test.mjs)<br>[tests/integration/corpus-retention.test.mjs](../../tests/integration/corpus-retention.test.mjs) |
| FR-006 / AC-006     | US3 / T005       | [tests/browser/journal-refresh.spec.mjs](../../tests/browser/journal-refresh.spec.mjs)                                                                                                                     |
| FR-007 / AC-007     | US3 / T005       | [tests/integration/publication-catalog.test.mjs](../../tests/integration/publication-catalog.test.mjs)<br>[tests/browser/ssr.spec.mjs](../../tests/browser/ssr.spec.mjs)                                   |

## Portée des preuves

- Les tests référencés sont présents dans le dépôt et vérifient des données fictives.
- Rejouer `npm run verify` et suivre le [guide de validation](../validation.md).
- Les critères de succès SC couvrent les critères AC du parcours correspondant.
- Chromium ne constitue pas une validation sur appareil Safari/iPhone réel.
- Les contrôles manuels ci-dessus sont des procédures de recette, jamais des preuves de succès.

## Exécution complémentaire du 31 octobre 2026

Vérifier la sélection directe, le retour à la liste, les deux paginations et les états sans publication. Tests dédiés réussis avec des données fictives. Voir le [rapport d’exécution](../validation.md).

## Non-régression après croisement tests/specs

FR-002 : `late daily releases display their actual Paris date while retaining the scheduled day`
dans `tests/integration/publication-catalog.test.mjs` vérifie les rattrapages
après minuit Paris en hiver et en été, la conservation du jour planifié et
l’idempotence. `journal and history display the actual Paris date of a delayed daily release`
dans `tests/browser/spec-validation.spec.mjs` construit un catalogue réel sur
données fictives puis vérifie la date et l’heure affichées dans les deux pages.

Les résultats avant/après et les validations globales sont consignés dans
[le rapport d’exécution](../validation.md).
