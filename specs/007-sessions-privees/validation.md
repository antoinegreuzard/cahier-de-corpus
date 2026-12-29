# Traçabilité et validation : Sessions et confidentialité

Chaque entrée relie une exigence à son scénario, à la tâche de formalisation et
aux fichiers contenant les assertions pertinentes. Un fichier de tests peut
vérifier plusieurs aspects ; sa présence ne certifie pas tous les détails UI.

| Exigence / scénario | Parcours / tâche | Preuve disponible ou procédure                                                                                                                                                                                                                                                                                                       |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| FR-001 / AC-001     | US1 / T003       | [tests/integration/reader-access.test.mjs](../../tests/integration/reader-access.test.mjs)<br>[tests/integration/security.test.mjs](../../tests/integration/security.test.mjs)<br>[tests/api.test.mjs](../../tests/api.test.mjs)                                                                                                     |
| FR-002 / AC-002     | US1 / T003       | [tests/browser/ssr.spec.mjs](../../tests/browser/ssr.spec.mjs)<br>[tests/integration/page-data.test.mjs](../../tests/integration/page-data.test.mjs)<br>[tests/api.test.mjs](../../tests/api.test.mjs)                                                                                                                               |
| FR-003 / AC-003     | US1 / T003       | [tests/integration/security.test.mjs](../../tests/integration/security.test.mjs)<br>[tests/browser/application.spec.mjs](../../tests/browser/application.spec.mjs)                                                                                                                                                                   |
| FR-004 / AC-004     | US2 / T004       | [tests/browser/application.spec.mjs](../../tests/browser/application.spec.mjs)                                                                                                                                                                                                                                                       |
| FR-005 / AC-005     | US2 / T004       | [tests/browser/application.spec.mjs](../../tests/browser/application.spec.mjs)<br>[tests/browser/ssr.spec.mjs](../../tests/browser/ssr.spec.mjs)                                                                                                                                                                                     |
| FR-006 / AC-006     | US2 / T004       | [tests/browser/ssr.spec.mjs](../../tests/browser/ssr.spec.mjs)<br>[tests/browser/session-return.spec.mjs](../../tests/browser/session-return.spec.mjs)<br>[tests/unit/history-guard.test.mjs](../../tests/unit/history-guard.test.mjs)<br>[tests/integration/reader-access.test.mjs](../../tests/integration/reader-access.test.mjs) |
| FR-007 / AC-007     | US3 / T005       | [tests/integration/security.test.mjs](../../tests/integration/security.test.mjs)<br>[tests/integration/reader-access.test.mjs](../../tests/integration/reader-access.test.mjs)<br>[tests/cloud/worker.test.mjs](../../tests/cloud/worker.test.mjs)                                                                                   |
| FR-008 / AC-008     | US3 / T005       | [tests/integration/security.test.mjs](../../tests/integration/security.test.mjs)<br>[tests/cloud/security-availability.test.mjs](../../tests/cloud/security-availability.test.mjs)                                                                                                                                                   |
| FR-009 / AC-009     | US3 / T009       | [tests/browser/outage.spec.mjs](../../tests/browser/outage.spec.mjs)                                                                                                                                                                                                                                                                 |
| FR-010 / AC-010     | US2 / T010       | [tests/browser/outage.spec.mjs](../../tests/browser/outage.spec.mjs)                                                                                                                                                                                                                                                                 |
| FR-011 / AC-011     | US2 / T011       | [tests/browser/session-return.spec.mjs](../../tests/browser/session-return.spec.mjs)                                                                                                                                                                                                                                                 |
| FR-012 / AC-012     | US2 / T011       | [tests/browser/session-return.spec.mjs](../../tests/browser/session-return.spec.mjs)                                                                                                                                                                                                                                                 |

## Portée des preuves

- Les tests référencés sont présents dans le dépôt et vérifient des données fictives.
- Rejouer `npm run verify` et suivre le [guide de validation](../validation.md).
- Les critères de succès SC couvrent les critères AC du parcours correspondant.
- Chromium ne constitue pas une validation sur appareil Safari/iPhone réel.
- Les contrôles manuels ci-dessus sont des procédures de recette, jamais des preuves de succès.

## Exécution complémentaire du 31 octobre 2026

Vérifier les huit heures non glissantes et l’invalidation du cookie précédent lors de la reconnexion, pour les lecteurs et administrateurs. Tests dédiés réussis avec des données fictives. Voir le [rapport d’exécution](../validation.md).
