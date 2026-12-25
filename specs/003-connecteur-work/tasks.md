# Tâches : couverture de Connexion et transferts Work

**Entrées** : [spec.md](spec.md), [plan.md](plan.md), [validation.md](validation.md).
Les cases concernent ce lot de formalisation ; elles ne reconstituent pas les
travaux historiques d’implémentation. Aucune tâche ci-dessous ne modifie la production.

## Phase 1 — Inventaire

- [x] T001 Relire les sources citées dans `specs/003-connecteur-work/research.md` et délimiter le périmètre dans `specs/003-connecteur-work/spec.md`.

## Phase 2 — Contrats communs

- [x] T002 Décrire les entités et interfaces dans `specs/003-connecteur-work/data-model.md` et `specs/003-connecteur-work/contracts/interface.md` ; contrôler les cinq principes dans `specs/003-connecteur-work/plan.md`.

## Phase 3 — US1 : Consentir à une connexion limitée

- [x] T003 [US1] Formaliser FR-001, FR-002, FR-008 et SC-001 dans `specs/003-connecteur-work/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/003-connecteur-work/validation.md`.

## Phase 4 — US2 : Vérifier et réceptionner un transfert

- [x] T004 [US2] Formaliser FR-003, FR-004, FR-007, FR-009 et SC-002 dans `specs/003-connecteur-work/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/003-connecteur-work/validation.md`.

## Phase 5 — US3 : Interpréter les reçus

- [x] T005 [US3] Formaliser FR-005, FR-006 et SC-003 dans `specs/003-connecteur-work/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/003-connecteur-work/validation.md`.

## Phase 6 — Vérification documentaire

- [x] T006 Vérifier `specs/003-connecteur-work/quickstart.md`, les prérequis Spec Kit et la matrice `specs/coverage.json` ; remplir `specs/003-connecteur-work/checklists/requirements.md`.

## Dépendances et stratégie

T001 → T002 → T003 → T004 → T005 → T006. Les parcours sont vérifiables
indépendamment avec les fixtures de validation.md, mais leurs tâches de rédaction
modifient les mêmes fichiers : ne pas les exécuter en parallèle dans ce dossier.
Les revues en lecture seule de dossiers différents peuvent être faites séparément.

## Mise en service hors de ce lot

Les procédures manuelles de validation.md restent non attestées tant que leurs
preuves ne sont pas fournies. Elles ne sont pas cochées implicitement par une
tâche documentaire terminée et ne sont pas une autorisation de déploiement.

## Recette complémentaire

- [x] T007 [US3] Contrôler la connexion du plugin et lire le dernier reçu avec `get_profile` et `cahier_sync_status` ; consigner la preuve partielle de FR-006 dans `specs/validation.md`.
- [x] T008 [US3] Décrire deux essais Work v3 pour FR-006 : transfert de fichiers fictifs et rejeu des mêmes données. Vérifier les reçus et préciser le périmètre de la recette dans `specs/validation.md`.
- [x] T009 [US1] FR-010 — Autoriser Claude dans `worker/connection.ts` et `worker/connection-clients.ts` ; tests dans `tests/cloud/claude-connection.test.mjs`.
- [x] T010 [US2] FR-011 — Recevoir et fusionner les envois directs dans `worker/mcp.ts`, `worker/upload-ticket.ts` et `server/corpus.ts` ; tests cloud et intégration.
