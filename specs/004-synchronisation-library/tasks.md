# Tâches : couverture de Synchronisation CLI historique des quatre documents

**Entrées** : [spec.md](spec.md), [plan.md](plan.md), [validation.md](validation.md).
Les cases concernent ce lot de formalisation ; elles ne reconstituent pas les
travaux historiques d’implémentation. Aucune tâche ci-dessous ne modifie la production.

## Phase 1 — Inventaire

- [x] T001 Relire les sources citées dans `specs/004-synchronisation-library/research.md` et délimiter le périmètre dans `specs/004-synchronisation-library/spec.md`.

## Phase 2 — Contrats communs

- [x] T002 Décrire les entités et interfaces dans `specs/004-synchronisation-library/data-model.md` et `specs/004-synchronisation-library/contracts/interface.md` ; contrôler les cinq principes dans `specs/004-synchronisation-library/plan.md`.

## Phase 3 — US1 : Valider la source avant écriture

- [x] T003 [US1] Formaliser FR-001, FR-002 et SC-001 dans `specs/004-synchronisation-library/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/004-synchronisation-library/validation.md`.

## Phase 4 — US2 : Importer sans doublon

- [x] T004 [US2] Formaliser FR-003, FR-004, FR-008 et SC-002 dans `specs/004-synchronisation-library/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/004-synchronisation-library/validation.md`.

## Phase 5 — US3 : Reprendre sans ambiguïté

- [x] T005 [US3] Formaliser FR-005, FR-006, FR-007 et SC-003 dans `specs/004-synchronisation-library/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/004-synchronisation-library/validation.md`.

## Phase 6 — Vérification documentaire

- [x] T006 Vérifier `specs/004-synchronisation-library/quickstart.md`, les prérequis Spec Kit et la matrice `specs/coverage.json` ; remplir `specs/004-synchronisation-library/checklists/requirements.md`.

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

- [x] T007 [US2] Vérifier l’échec du deuxième original, la conservation du premier import et la reprise sans doublon. Ajouter les assertions de FR-008 dans `tests/integration/library-sync.test.mjs`.
- [x] T008 Exécuter `npm run verify` avec ces assertions et consigner les résultats dans `specs/validation.md`. Dépend de T007.

- T009 [US3] **Non retenue pour l’exploitation actuelle** : recette FR-007 avec adaptateur natif et registre persistant. À rouvrir uniquement si le CLI historique doit être activé ; cette recette n’a pas été exécutée.
- [x] T010 [US3] Vérifier la nécessité de l’adaptateur dans `package.json`, `.github/workflows/`, `scripts/library-sync.ts`, `worker/connection.ts`, `server/library-transfer.ts` et la tâche Work ; consigner dans `specs/004-synchronisation-library/spec.md` son absence de rôle dans le parcours v3 et les usages partagés à conserver.
