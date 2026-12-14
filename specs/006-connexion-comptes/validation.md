# Traçabilité et validation : Comptes et autorisations de consultation

Chaque entrée relie une exigence à son scénario, à la tâche de formalisation et
aux fichiers contenant les assertions pertinentes. Un fichier de tests peut
vérifier plusieurs aspects ; sa présence ne certifie pas tous les détails UI.

| Exigence / scénario | Parcours / tâche | Preuve disponible ou procédure                                                                                                                                                   |
| ------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-001 / AC-001     | US1 / T003       | [tests/integration/account-login.test.mjs](../../tests/integration/account-login.test.mjs)<br>[tests/browser/application.spec.mjs](../../tests/browser/application.spec.mjs)     |
| FR-002 / AC-002     | US1 / T003       | [tests/integration/account-login.test.mjs](../../tests/integration/account-login.test.mjs)<br>[tests/unit/oauth-state.test.mjs](../../tests/unit/oauth-state.test.mjs)           |
| FR-003 / AC-003     | US1 / T003       | [tests/browser/account-login.spec.mjs](../../tests/browser/account-login.spec.mjs)                                                                                               |
| FR-004 / AC-004     | US2 / T004       | [tests/integration/reader-access.test.mjs](../../tests/integration/reader-access.test.mjs)<br>[tests/browser/reader-access.spec.mjs](../../tests/browser/reader-access.spec.mjs) |
| FR-005 / AC-005     | US2 / T004       | [tests/integration/reader-access.test.mjs](../../tests/integration/reader-access.test.mjs)<br>[tests/cloud/reader-access.test.mjs](../../tests/cloud/reader-access.test.mjs)     |
| FR-006 / AC-006     | US3 / T005       | [tests/integration/reader-access.test.mjs](../../tests/integration/reader-access.test.mjs)<br>[tests/browser/reader-access.spec.mjs](../../tests/browser/reader-access.spec.mjs) |
| FR-007 / AC-007     | US1 / T003       | [tests/integration/reader-access.test.mjs](../../tests/integration/reader-access.test.mjs)                                                                                       |

## Portée des preuves

- Les tests référencés sont présents dans le dépôt et vérifient des données fictives.
- Rejouer `npm run verify` et suivre le [guide de validation](../validation.md).
- Les critères de succès SC couvrent les critères AC du parcours correspondant.
- Chromium ne constitue pas une validation sur appareil Safari/iPhone réel.
- Les contrôles manuels ci-dessus sont des procédures de recette, jamais des preuves de succès.
