# Tâches : couverture de Lecture, recherche et accueil

**Entrées** : [spec.md](spec.md), [plan.md](plan.md), [validation.md](validation.md).
Les cases concernent ce lot de formalisation ; elles ne reconstituent pas les
travaux historiques d’implémentation. Aucune tâche ci-dessous ne modifie la production.

## Phase 1 — Inventaire

- [x] T001 Relire les sources citées dans `specs/001-lecture-recherche/research.md` et délimiter le périmètre dans `specs/001-lecture-recherche/spec.md`.

## Phase 2 — Contrats communs

- [x] T002 Décrire les entités et interfaces dans `specs/001-lecture-recherche/data-model.md` et `specs/001-lecture-recherche/contracts/interface.md` ; contrôler les cinq principes dans `specs/001-lecture-recherche/plan.md`.

## Phase 3 — US1 : Trouver les documents publiés

- [x] T003 [US1] Formaliser FR-001, FR-002, FR-003 et SC-001 dans `specs/001-lecture-recherche/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/001-lecture-recherche/validation.md`.

## Phase 4 — US2 : Lire et suivre les références

- [x] T004 [US2] Formaliser FR-004, FR-005, FR-009 et SC-002 dans `specs/001-lecture-recherche/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/001-lecture-recherche/validation.md`.

## Phase 5 — US3 : Comprendre et administrer la couverture

- [x] T005 [US3] Formaliser FR-006, FR-007, FR-008 et SC-003 dans `specs/001-lecture-recherche/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/001-lecture-recherche/validation.md`.

## Phase 6 — Vérification documentaire

- [x] T006 Vérifier `specs/001-lecture-recherche/quickstart.md`, les prérequis Spec Kit et la matrice `specs/coverage.json` ; remplir `specs/001-lecture-recherche/checklists/requirements.md`.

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

- [x] T007 [US1] FR-003 : Supprimer les troncatures silencieuses à huit mots et à 80 caractères par mot dans `server/content-index.ts` ; couvrir neuvième terme absent, accents et mots longs dans `tests/integration/content-index.test.mjs`.
- [x] T008 Exécuter les tests de non-régression puis `npm run verify` ; mettre à jour la traçabilité et les preuves dans `specs/validation.md`. Dépend de T007.
