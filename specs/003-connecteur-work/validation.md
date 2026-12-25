# Traçabilité et validation : Connexion et transferts Work

Chaque entrée relie une exigence à son scénario, à la tâche de formalisation et
aux fichiers contenant les assertions pertinentes. Un fichier de tests peut
vérifier plusieurs aspects ; sa présence ne certifie pas tous les détails UI.

| Exigence / scénario | Parcours / tâche | Preuve disponible ou procédure                                                                                                                                                                                                                         |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| FR-001 / AC-001     | US1 / T003       | [tests/cloud/connection.test.mjs](../../tests/cloud/connection.test.mjs)                                                                                                                                                                               |
| FR-002 / AC-002     | US1 / T003       | [tests/cloud/connection.test.mjs](../../tests/cloud/connection.test.mjs)                                                                                                                                                                               |
| FR-003 / AC-003     | US2 / T004       | [tests/integration/library-transfer.test.mjs](../../tests/integration/library-transfer.test.mjs)<br>[tests/cloud/connection.test.mjs](../../tests/cloud/connection.test.mjs)                                                                           |
| FR-004 / AC-004     | US2 / T004       | [tests/integration/library-transfer.test.mjs](../../tests/integration/library-transfer.test.mjs)                                                                                                                                                       |
| FR-005 / AC-005     | US3 / T005       | [tests/unit/sync-status.test.mjs](../../tests/unit/sync-status.test.mjs)<br>[tests/browser/application.spec.mjs](../../tests/browser/application.spec.mjs)                                                                                             |
| FR-006 / AC-006     | US3 / T005       | **Contrôle opérationnel** : Vérifier le transfert et son rejeu sur des données fictives dans Work v3.                                                                                                                                                  |
| FR-007 / AC-007     | US2 / T004       | [tests/integration/library-transfer.test.mjs](../../tests/integration/library-transfer.test.mjs)                                                                                                                                                       |
| FR-008 / AC-008     | US1 / T003       | [tests/cloud/connection.test.mjs](../../tests/cloud/connection.test.mjs)<br>[tests/cloud/preview.test.mjs](../../tests/cloud/preview.test.mjs)                                                                                                         |
| FR-009 / AC-009     | US2 / T004       | [tests/integration/library-transfer.test.mjs](../../tests/integration/library-transfer.test.mjs)                                                                                                                                                       |
| FR-010 / AC-010     | US1 / T009       | [tests/cloud/claude-connection.test.mjs](../../tests/cloud/claude-connection.test.mjs)                                                                                                                                                                 |
| FR-011 / AC-011     | US2 / T010       | [tests/cloud/claude-connection.test.mjs](../../tests/cloud/claude-connection.test.mjs)<br>[tests/integration/corpus.test.mjs](../../tests/integration/corpus.test.mjs)<br>[tests/unit/upload-ticket.test.mjs](../../tests/unit/upload-ticket.test.mjs) |

## Portée des preuves

- Les tests référencés sont présents dans le dépôt et vérifient des données fictives.
- Rejouer `npm run verify` et suivre le [guide de validation](../validation.md).
- Les critères de succès SC couvrent les critères AC du parcours correspondant.
- Chromium ne constitue pas une validation sur appareil Safari/iPhone réel.
- Les contrôles manuels ci-dessus sont des procédures de recette, jamais des preuves de succès.

## Recette sur un environnement Work de test

Suivre le [guide de validation](../validation.md) et relever les observations sur les reçus de test, la reprise et les notifications.
