# Tâches : couverture de Journal et historique des publications

**Entrées** : [spec.md](spec.md), [plan.md](plan.md), [validation.md](validation.md).
Les cases concernent ce lot de formalisation ; elles ne reconstituent pas les
travaux historiques d’implémentation. Aucune tâche ci-dessous ne modifie la production.

## Phase 1 — Inventaire

- [x] T001 Relire les sources citées dans `specs/009-journal-historique/research.md` et délimiter le périmètre dans `specs/009-journal-historique/spec.md`.

## Phase 2 — Contrats communs

- [x] T002 Décrire les entités et interfaces dans `specs/009-journal-historique/data-model.md` et `specs/009-journal-historique/contracts/interface.md` ; contrôler les cinq principes dans `specs/009-journal-historique/plan.md`.

## Phase 3 — US1 : Comprendre les publications effectives

- [x] T003 [US1] Formaliser FR-001, FR-002 et SC-001 dans `specs/009-journal-historique/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/009-journal-historique/validation.md`.

## Phase 4 — US2 : Explorer les changements

- [x] T004 [US2] Formaliser FR-003, FR-004, FR-005 et SC-002 dans `specs/009-journal-historique/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/009-journal-historique/validation.md`.

## Phase 5 — US3 : Actualiser sans navigation

- [x] T005 [US3] Formaliser FR-006, FR-007 et SC-003 dans `specs/009-journal-historique/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/009-journal-historique/validation.md`.

## Phase 6 — Vérification documentaire

- [x] T006 Vérifier `specs/009-journal-historique/quickstart.md`, les prérequis Spec Kit et la matrice `specs/coverage.json` ; remplir `specs/009-journal-historique/checklists/requirements.md`.

## Dépendances et stratégie

T001 → T002 → T003 → T004 → T005 → T006. Les parcours sont vérifiables
indépendamment avec les fixtures de validation.md, mais leurs tâches de rédaction
modifient les mêmes fichiers : ne pas les exécuter en parallèle dans ce dossier.
Les revues en lecture seule de dossiers différents peuvent être faites séparément.

## Mise en service hors de ce lot

Les procédures manuelles de validation.md restent non attestées tant que leurs
preuves ne sont pas fournies. Elles ne sont pas cochées implicitement par une
tâche documentaire terminée et ne sont pas une autorisation de déploiement.

## Recette complémentaire demandée le 31 octobre 2026

- [x] T007 [US2] Vérifier la sélection directe, le retour à la liste, les deux paginations et les états sans publication. Ajouter les assertions de FR-004 dans `tests/browser/spec-validation.spec.mjs`.
- [x] T008 Exécuter `npm run verify` avec ces assertions et consigner les résultats dans `specs/validation.md`. Dépend de T007.

## Corrections issues du croisement tests/specs du 31 octobre 2026

- [x] T009 [US1] FR-002 : Calculer la date affichée depuis `created_at` dans `server/publication-catalog.ts` ; vérifier les rattrapages à minuit Paris en hiver/été et leur affichage dans Journal/Historique avec `tests/integration/publication-catalog.test.mjs` et `tests/browser/spec-validation.spec.mjs`.
- [x] T010 Exécuter les tests de non-régression puis `npm run verify` ; mettre à jour la traçabilité et les preuves dans `specs/validation.md`. Dépend de T009.
