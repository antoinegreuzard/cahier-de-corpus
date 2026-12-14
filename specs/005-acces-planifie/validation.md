# Traçabilité et validation : Réception planifiée et calendrier de publication

Chaque entrée relie une exigence à son scénario, à la tâche de formalisation et
aux fichiers contenant les assertions pertinentes. Un fichier de tests peut
vérifier plusieurs aspects ; sa présence ne certifie pas tous les détails UI.

| Exigence / scénario | Parcours / tâche | Preuve disponible ou procédure                                                                                                                                                                                                                                                                |
| ------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-001 / AC-001     | US1 / T003       | [tests/integration/library-sync.test.mjs](../../tests/integration/library-sync.test.mjs)                                                                                                                                                                                                      |
| FR-002 / AC-002     | US1 / T003       | [tests/unit/schedule.test.mjs](../../tests/unit/schedule.test.mjs)<br>[tests/store.test.mjs](../../tests/store.test.mjs)                                                                                                                                                                      |
| FR-003 / AC-003     | US2 / T004       | [tests/store.test.mjs](../../tests/store.test.mjs)                                                                                                                                                                                                                                            |
| FR-004 / AC-004     | US2 / T004       | [tests/integration/corpus.test.mjs](../../tests/integration/corpus.test.mjs)                                                                                                                                                                                                                  |
| FR-005 / AC-005     | US3 / T005       | **Contrôle opérationnel** : Vérifier l’accès Work et le rejeu, puis le silence et les notifications sur l’appareil cible.                                                                                                                                                                     |
| FR-006 / AC-006     | US3 / T005       | **Contrôle opérationnel** : Vérifier que le calendrier de réception et le fuseau correspondent à la configuration de test.                                                                                                                                                                    |
| FR-007 / AC-007     | US2 / T004       | [tests/cloud/content-index.test.mjs](../../tests/cloud/content-index.test.mjs)<br>[tests/cloud/preview.test.mjs](../../tests/cloud/preview.test.mjs)<br>[tests/cloud/worker.test.mjs](../../tests/cloud/worker.test.mjs)                                                                      |
| FR-008 / AC-008     | US3 / T005       | [tests/integration/corpus.test.mjs](../../tests/integration/corpus.test.mjs) : reçu courant silencieux et reçu historique distinct.<br> **Contrôle opérationnel** : Sur un corpus fictif, vérifier les notifications de changement et d’incident et le silence lors d’un rejeu sans incident. |

## Portée des preuves

- Les tests référencés sont présents dans le dépôt et vérifient des données fictives.
- Rejouer `npm run verify` et suivre le [guide de validation](../validation.md).
- Les critères de succès SC couvrent les critères AC du parcours correspondant.
- Chromium ne constitue pas une validation sur appareil Safari/iPhone réel.
- Les contrôles manuels ci-dessus sont des procédures de recette, jamais des preuves de succès.

## Recette sur un environnement Work de test

Suivre le [guide de validation](../validation.md) et relever les observations sur les reçus de test, la reprise et les notifications.
