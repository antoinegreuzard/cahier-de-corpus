# Traçabilité et validation : Synchronisation CLI historique des quatre documents

Chaque entrée relie une exigence à son scénario, à la tâche de formalisation et
aux fichiers contenant les assertions pertinentes. Un fichier de tests peut
vérifier plusieurs aspects ; sa présence ne certifie pas tous les détails UI.

| Exigence / scénario | Parcours / tâche | Preuve disponible ou procédure                                                                                   |
| ------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| FR-001 / AC-001     | US1 / T003       | [tests/integration/library-sync.test.mjs](../../tests/integration/library-sync.test.mjs)                         |
| FR-002 / AC-002     | US1 / T003       | [tests/integration/library-sync.test.mjs](../../tests/integration/library-sync.test.mjs)                         |
| FR-003 / AC-003     | US2 / T004       | [tests/integration/library-sync.test.mjs](../../tests/integration/library-sync.test.mjs)                         |
| FR-004 / AC-004     | US2 / T004       | [tests/integration/library-sync.test.mjs](../../tests/integration/library-sync.test.mjs)                         |
| FR-005 / AC-005     | US3 / T005       | [tests/integration/library-sync.test.mjs](../../tests/integration/library-sync.test.mjs)                         |
| FR-006 / AC-006     | US3 / T005       | [tests/integration/library-sync.test.mjs](../../tests/integration/library-sync.test.mjs)                         |
| FR-007 / AC-007     | US3 / T005       | **Contrôle opérationnel** : Vérifier l’adaptateur CLI et la persistance du registre avant d’activer ce parcours. |
| FR-008 / AC-008     | US2 / T004       | [tests/integration/library-sync.test.mjs](../../tests/integration/library-sync.test.mjs)                         |

## Portée des preuves

- Les tests référencés sont présents dans le dépôt et vérifient des données fictives.
- Rejouer `npm run verify` et suivre le [guide de validation](../validation.md).
- Les critères de succès SC couvrent les critères AC du parcours correspondant.
- Chromium ne constitue pas une validation sur appareil Safari/iPhone réel.
- Les contrôles manuels ci-dessus sont des procédures de recette, jamais des preuves de succès.

## Exécution complémentaire du 31 octobre 2026

Vérifier l’échec du deuxième original, la conservation du premier import et la reprise sans doublon. Tests dédiés réussis avec des données fictives. Voir le [rapport d’exécution](../validation.md).
