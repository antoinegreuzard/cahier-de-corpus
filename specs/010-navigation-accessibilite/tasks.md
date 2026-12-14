# Tâches : couverture de Navigation, accessibilité et confidentialité des mesures

**Entrées** : [spec.md](spec.md), [plan.md](plan.md), [validation.md](validation.md).
Les cases concernent ce lot de formalisation ; elles ne reconstituent pas les
travaux historiques d’implémentation. Aucune tâche ci-dessous ne modifie la production.

## Phase 1 — Inventaire

- [x] T001 Relire les sources citées dans `specs/010-navigation-accessibilite/research.md` et délimiter le périmètre dans `specs/010-navigation-accessibilite/spec.md`.

## Phase 2 — Contrats communs

- [x] T002 Décrire les entités et interfaces dans `specs/010-navigation-accessibilite/data-model.md` et `specs/010-navigation-accessibilite/contracts/interface.md` ; contrôler les cinq principes dans `specs/010-navigation-accessibilite/plan.md`.

## Phase 3 — US1 : Ouvrir et retrouver une page

- [x] T003 [US1] Formaliser FR-001, FR-002 et SC-001 dans `specs/010-navigation-accessibilite/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/010-navigation-accessibilite/validation.md`.

## Phase 4 — US2 : Naviguer au clavier et sur mobile

- [x] T004 [US2] Formaliser FR-003, FR-004 et SC-002 dans `specs/010-navigation-accessibilite/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/010-navigation-accessibilite/validation.md`.

## Phase 5 — US3 : Comprendre les chargements sans divulguer les contenus

- [x] T005 [US3] Formaliser FR-005, FR-006, FR-007 et SC-003 dans `specs/010-navigation-accessibilite/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/010-navigation-accessibilite/validation.md`.

## Phase 6 — Vérification documentaire

- [x] T006 Vérifier `specs/010-navigation-accessibilite/quickstart.md`, les prérequis Spec Kit et la matrice `specs/coverage.json` ; remplir `specs/010-navigation-accessibilite/checklists/requirements.md`.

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

- [x] T007 [US1] Vérifier le statut 404 et l’absence de données privées dans les réponses HTML/RSC anonymes et authentifiées, ainsi que le message et le lien de retour. Ajouter les assertions de FR-001 dans `tests/browser/spec-validation.spec.mjs`.
- [x] T008 Exécuter `npm run verify` avec ces assertions et consigner les résultats dans `specs/validation.md`. Dépend de T007.
