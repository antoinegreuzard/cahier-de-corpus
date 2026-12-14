# Traçabilité et validation : Navigation, accessibilité et confidentialité des mesures

Chaque entrée relie une exigence à son scénario, à la tâche de formalisation et
aux fichiers contenant les assertions pertinentes. Un fichier de tests peut
vérifier plusieurs aspects ; sa présence ne certifie pas tous les détails UI.

| Exigence / scénario | Parcours / tâche | Preuve disponible ou procédure                                                                                                                                 |
| ------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-001 / AC-001     | US1 / T003       | [tests/browser/ssr.spec.mjs](../../tests/browser/ssr.spec.mjs)<br>[tests/browser/spec-validation.spec.mjs](../../tests/browser/spec-validation.spec.mjs)       |
| FR-002 / AC-002     | US1 / T003       | [tests/unit/navigation.test.mjs](../../tests/unit/navigation.test.mjs)<br>[tests/browser/ssr.spec.mjs](../../tests/browser/ssr.spec.mjs)                       |
| FR-003 / AC-003     | US2 / T004       | [tests/browser/responsive.spec.mjs](../../tests/browser/responsive.spec.mjs)                                                                                   |
| FR-004 / AC-004     | US2 / T004       | [tests/browser/responsive.spec.mjs](../../tests/browser/responsive.spec.mjs)<br>[tests/browser/application.spec.mjs](../../tests/browser/application.spec.mjs) |
| FR-005 / AC-005     | US3 / T005       | [tests/browser/loading.spec.mjs](../../tests/browser/loading.spec.mjs)<br>[tests/browser/ssr.spec.mjs](../../tests/browser/ssr.spec.mjs)                       |
| FR-006 / AC-006     | US3 / T005       | [tests/browser/search-navigation.spec.mjs](../../tests/browser/search-navigation.spec.mjs)                                                                     |
| FR-007 / AC-007     | US3 / T005       | [tests/unit/telemetry.test.mjs](../../tests/unit/telemetry.test.mjs)<br>[tests/browser/telemetry.spec.mjs](../../tests/browser/telemetry.spec.mjs)             |

## Portée des preuves

- Les tests référencés sont présents dans le dépôt et vérifient des données fictives.
- Rejouer `npm run verify` et suivre le [guide de validation](../validation.md).
- Les critères de succès SC couvrent les critères AC du parcours correspondant.
- Chromium ne constitue pas une validation sur appareil Safari/iPhone réel.
- Les contrôles manuels ci-dessus sont des procédures de recette, jamais des preuves de succès.

## Exécution complémentaire du 31 octobre 2026

Vérifier le statut 404 et l’absence de données privées dans les réponses HTML/RSC anonymes et authentifiées, ainsi que le message et le lien de retour. Tests dédiés réussis avec des données fictives. Voir le [rapport d’exécution](../validation.md).
