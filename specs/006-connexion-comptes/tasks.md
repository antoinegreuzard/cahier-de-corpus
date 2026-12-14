# Tâches : couverture de Comptes et autorisations de consultation

**Entrées** : [spec.md](spec.md), [plan.md](plan.md), [validation.md](validation.md).
Les cases concernent ce lot de formalisation ; elles ne reconstituent pas les
travaux historiques d’implémentation. Aucune tâche ci-dessous ne modifie la production.

## Phase 1 — Inventaire

- [x] T001 Relire les sources citées dans `specs/006-connexion-comptes/research.md` et délimiter le périmètre dans `specs/006-connexion-comptes/spec.md`.

## Phase 2 — Contrats communs

- [x] T002 Décrire les entités et interfaces dans `specs/006-connexion-comptes/data-model.md` et `specs/006-connexion-comptes/contracts/interface.md` ; contrôler les cinq principes dans `specs/006-connexion-comptes/plan.md`.

## Phase 3 — US1 : Se connecter avec un compte autorisé

- [x] T003 [US1] Formaliser FR-001, FR-002, FR-003, FR-007 et SC-001 dans `specs/006-connexion-comptes/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/006-connexion-comptes/validation.md`.

## Phase 4 — US2 : Gérer les accès individuels

- [x] T004 [US2] Formaliser FR-004, FR-005 et SC-002 dans `specs/006-connexion-comptes/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/006-connexion-comptes/validation.md`.

## Phase 5 — US3 : Révoquer sans affecter les autres

- [x] T005 [US3] Formaliser FR-006 et SC-003 dans `specs/006-connexion-comptes/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/006-connexion-comptes/validation.md`.

## Phase 6 — Vérification documentaire

- [x] T006 Vérifier `specs/006-connexion-comptes/quickstart.md`, les prérequis Spec Kit et la matrice `specs/coverage.json` ; remplir `specs/006-connexion-comptes/checklists/requirements.md`.

## Dépendances et stratégie

T001 → T002 → T003 → T004 → T005 → T006. Les parcours sont vérifiables
indépendamment avec les fixtures de validation.md, mais leurs tâches de rédaction
modifient les mêmes fichiers : ne pas les exécuter en parallèle dans ce dossier.
Les revues en lecture seule de dossiers différents peuvent être faites séparément.

## Mise en service hors de ce lot

Les procédures manuelles de validation.md restent non attestées tant que leurs
preuves ne sont pas fournies. Elles ne sont pas cochées implicitement par une
tâche documentaire terminée et ne sont pas une autorisation de déploiement.
