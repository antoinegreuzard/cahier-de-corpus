# Tâches : couverture de Sessions et confidentialité

**Entrées** : [spec.md](spec.md), [plan.md](plan.md), [validation.md](validation.md).
Les cases concernent ce lot de formalisation ; elles ne reconstituent pas les
travaux historiques d’implémentation. Aucune tâche ci-dessous ne modifie la production.

## Phase 1 — Inventaire

- [x] T001 Relire les sources citées dans `specs/007-sessions-privees/research.md` et délimiter le périmètre dans `specs/007-sessions-privees/spec.md`.

## Phase 2 — Contrats communs

- [x] T002 Décrire les entités et interfaces dans `specs/007-sessions-privees/data-model.md` et `specs/007-sessions-privees/contracts/interface.md` ; contrôler les cinq principes dans `specs/007-sessions-privees/plan.md`.

## Phase 3 — US1 : Accéder au carnet privé

- [x] T003 [US1] Formaliser FR-001, FR-002, FR-003 et SC-001 dans `specs/007-sessions-privees/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/007-sessions-privees/validation.md`.

## Phase 4 — US2 : Restaurer et revérifier une session

- [x] T004 [US2] Formaliser FR-004, FR-005, FR-006 et SC-002 dans `specs/007-sessions-privees/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/007-sessions-privees/validation.md`.

## Phase 5 — US3 : Terminer ou refuser une session

- [x] T005 [US3] Formaliser FR-007, FR-008 et SC-003 dans `specs/007-sessions-privees/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/007-sessions-privees/validation.md`.

## Phase 6 — Vérification documentaire

- [x] T006 Vérifier `specs/007-sessions-privees/quickstart.md`, les prérequis Spec Kit et la matrice `specs/coverage.json` ; remplir `specs/007-sessions-privees/checklists/requirements.md`.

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

- [x] T007 [US1] Vérifier les huit heures non glissantes et l’invalidation du cookie précédent lors de la reconnexion, pour les lecteurs et administrateurs. Ajouter les assertions de FR-001 dans `tests/api.test.mjs`.
- [x] T008 Exécuter `npm run verify` avec ces assertions et consigner les résultats dans `specs/validation.md`. Dépend de T007.

## Pannes passagères

- [x] T009 [US3] Signaler une déconnexion non confirmée (FR-009) et tester la reprise dans `tests/browser/outage.spec.mjs`.
- [x] T010 [US2] Conserver les données affichées pendant une panne passagère (FR-010) et tester le refus d’accès et l’absence dans `tests/browser/outage.spec.mjs`.

## Retour à l’onglet

- [x] T011 [US2] Garder la page montée et masquée pendant le contrôle (FR-011) et ne plus la recharger pour un lien de section (FR-012) ; tests dans `tests/browser/session-return.spec.mjs`.
- [x] T012 [US2] Recharger la page au retour d’historique même si le routeur l’a gardée (FR-006), ne pas ramener le lecteur à la section lors d’une actualisation (FR-012) et placer le focus sur la page ouverte par le menu mobile quand le contrôle finit avant la navigation (FR-011) ; tests dans `tests/browser/session-return.spec.mjs` et `tests/unit/history-guard.test.mjs`.
