# Tâches : couverture de Cycle des notes et export du carnet

**Entrées** : [spec.md](spec.md), [plan.md](plan.md), [validation.md](validation.md).
Les cases concernent ce lot de formalisation ; elles ne reconstituent pas les
travaux historiques d’implémentation. Aucune tâche ci-dessous ne modifie la production.

## Phase 1 — Inventaire

- [x] T001 Relire les sources citées dans `specs/008-notes-carnet/research.md` et délimiter le périmètre dans `specs/008-notes-carnet/spec.md`.

## Phase 2 — Contrats communs

- [x] T002 Décrire les entités et interfaces dans `specs/008-notes-carnet/data-model.md` et `specs/008-notes-carnet/contracts/interface.md` ; contrôler les cinq principes dans `specs/008-notes-carnet/plan.md`.

## Phase 3 — US1 : Préparer des notes sans les publier

- [x] T003 [US1] Formaliser FR-001, FR-002, FR-003, FR-004 et SC-001 dans `specs/008-notes-carnet/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/008-notes-carnet/validation.md`.

## Phase 4 — US2 : Publier et consulter les versions

- [x] T004 [US2] Formaliser FR-005, FR-006, FR-007 et SC-002 dans `specs/008-notes-carnet/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/008-notes-carnet/validation.md`.

## Phase 5 — US3 : Exporter et restaurer les archives du carnet

- [x] T005 [US3] Formaliser FR-008, FR-009, FR-010 et SC-003 dans `specs/008-notes-carnet/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/008-notes-carnet/validation.md`.

## Phase 6 — Vérification documentaire

- [x] T006 Vérifier `specs/008-notes-carnet/quickstart.md`, les prérequis Spec Kit et la matrice `specs/coverage.json` ; remplir `specs/008-notes-carnet/checklists/requirements.md`.

## Dépendances et stratégie

T001 → T002 → T003 → T004 → T005 → T006. Les parcours sont vérifiables
indépendamment avec les fixtures de validation.md, mais leurs tâches de rédaction
modifient les mêmes fichiers : ne pas les exécuter en parallèle dans ce dossier.
Les revues en lecture seule de dossiers différents peuvent être faites séparément.

## Mise en service hors de ce lot

Les procédures manuelles de validation.md restent non attestées tant que leurs
preuves ne sont pas fournies. Elles ne sont pas cochées implicitement par une
tâche documentaire terminée et ne sont pas une autorisation de déploiement.

## Corrections issues du croisement tests/specs du 31 octobre 2026

- [x] T007 [US1] FR-002 : Vérifier le CRC de chaque original importé dans `server/importer.ts` ; couvrir ZIP stocké/déflaté et corruption tardive sans écriture dans `tests/importer.test.mjs` et `tests/integration/security.test.mjs`.
- [x] T008 Exécuter les tests de non-régression puis `npm run verify` ; mettre à jour la traçabilité et les preuves dans `specs/validation.md`. Dépend de T007.
