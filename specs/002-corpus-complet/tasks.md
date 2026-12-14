# Tâches : couverture de Transfert, publication et conservation du corpus

**Entrées** : [spec.md](spec.md), [plan.md](plan.md), [validation.md](validation.md).
Les cases concernent ce lot de formalisation ; elles ne reconstituent pas les
travaux historiques d’implémentation. Aucune tâche ci-dessous ne modifie la production.

## Phase 1 — Inventaire

- [x] T001 Relire les sources citées dans `specs/002-corpus-complet/research.md` et délimiter le périmètre dans `specs/002-corpus-complet/spec.md`.

## Phase 2 — Contrats communs

- [x] T002 Décrire les entités et interfaces dans `specs/002-corpus-complet/data-model.md` et `specs/002-corpus-complet/contracts/interface.md` ; contrôler les cinq principes dans `specs/002-corpus-complet/plan.md`.

## Phase 3 — US1 : Recevoir un inventaire cohérent

- [x] T003 [US1] Formaliser FR-001, FR-002, FR-003 et SC-001 dans `specs/002-corpus-complet/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/002-corpus-complet/validation.md`.

## Phase 4 — US2 : Publier un lot validé

- [x] T004 [US2] Formaliser FR-004, FR-005 et SC-002 dans `specs/002-corpus-complet/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/002-corpus-complet/validation.md`.

## Phase 5 — US3 : Conserver et consulter les originaux

- [x] T005 [US3] Formaliser FR-006, FR-007, FR-008 et SC-003 dans `specs/002-corpus-complet/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/002-corpus-complet/validation.md`.

## Phase 6 — Vérification documentaire

- [x] T006 Vérifier `specs/002-corpus-complet/quickstart.md`, les prérequis Spec Kit et la matrice `specs/coverage.json` ; remplir `specs/002-corpus-complet/checklists/requirements.md`.

## Évolution de la rétention — issue #121

- [ ] T007 [US3] Mettre en œuvre et vérifier FR-009 dans `server/corpus-retention.ts`, `worker/index.ts` et `docs/work-corpus-prompt.txt`. Couvrir les passes, leur reprise et la validation atomique d’un gros transfert avec des données fictives.
- [ ] T008 [US3] Mettre en œuvre et vérifier FR-010 dans `shared/corpus.ts`, `src/CorpusStorageAdmin.tsx`, `tests/integration/corpus-retention.test.mjs` et `tests/browser/reading.spec.mjs`. Documenter les budgets et l’option R2 dans `docs/corpus-capacity.md`.

## Dépendances et stratégie

### Stockage R2 privé — issue #124

- [ ] T009 [US4] Vérifier FR-011 dans `server/corpus-r2-budget.ts` et `tests/integration/corpus-r2-budget.test.mjs`, documenter la revue de compte et les limites dans `docs/corpus-r2-rollout.md`.
- [ ] T010 [US4] Vérifier FR-012 dans `worker/corpus-r2.ts` et `worker/index.ts` avec un pilote synthétique, un refus d’intégrité et les téléchargements privés.
- [ ] T011 [US4] Vérifier FR-013 avec une copie par objet, un rejeu, la réconciliation et une bascule gardant les versions du lot publié.
- [ ] T012 [US4] Vérifier FR-014 avec le repli SQLite et la reprise de publication. Laisser l’activation réelle et la migration du corpus à la procédure d’exploitation.
- [ ] T013 [US4] Vérifier FR-013 dans `tests/cloud/corpus-r2-rollout.test.mjs` avec la priorité du lot publié, le refus de bascule avant vérification, la reprise de l'historique et ses lectures sur SQLite.

### Couverture initiale

T001 → T002 → T003 → T004 → T005 → T006. Les parcours sont vérifiables
indépendamment avec les fixtures de validation.md, mais leurs tâches de rédaction
modifient les mêmes fichiers : ne pas les exécuter en parallèle dans ce dossier.
Les revues en lecture seule de dossiers différents peuvent être faites séparément.

## Mise en service hors de ce lot

Les procédures manuelles de validation.md restent non attestées tant que leurs
preuves ne sont pas fournies. Elles ne sont pas cochées implicitement par une
tâche documentaire terminée et ne sont pas une autorisation de déploiement.
