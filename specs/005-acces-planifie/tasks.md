# Tâches : couverture de Réception planifiée et calendrier de publication

**Entrées** : [spec.md](spec.md), [plan.md](plan.md), [validation.md](validation.md).
Les tâches T001 à T006 concernent la formalisation ; elles ne reconstituent pas
les travaux historiques d’implémentation. Les recettes et corrections qui suivent
répondent aux demandes opérationnelles explicites du 31 octobre.

## Phase 1 — Inventaire

- [x] T001 Relire les sources citées dans `specs/005-acces-planifie/research.md` et délimiter le périmètre dans `specs/005-acces-planifie/spec.md`.

## Phase 2 — Contrats communs

- [x] T002 Décrire les entités et interfaces dans `specs/005-acces-planifie/data-model.md` et `specs/005-acces-planifie/contracts/interface.md` ; contrôler les cinq principes dans `specs/005-acces-planifie/plan.md`.

## Phase 3 — US1 : Respecter les horaires locaux

- [x] T003 [US1] Formaliser FR-001, FR-002 et SC-001 dans `specs/005-acces-planifie/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/005-acces-planifie/validation.md`.

## Phase 4 — US2 : Gérer retard et redémarrage

- [x] T004 [US2] Formaliser FR-003, FR-004, FR-007 et SC-002 dans `specs/005-acces-planifie/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/005-acces-planifie/validation.md`.

## Phase 5 — US3 : Autoriser la mise en service sur preuves

- [x] T005 [US3] Formaliser FR-005, FR-006, FR-008 et SC-003 dans `specs/005-acces-planifie/spec.md`, relire les assertions liées et consigner leurs limites dans `specs/005-acces-planifie/validation.md`.

## Phase 6 — Vérification documentaire

- [x] T006 Vérifier `specs/005-acces-planifie/quickstart.md`, les prérequis Spec Kit et la matrice `specs/coverage.json` ; remplir `specs/005-acces-planifie/checklists/requirements.md`.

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

- [x] T007 [US3] Vérifier la joignabilité du connecteur et la présence du reçu durable, puis consigner les limites de FR-005 dans `specs/validation.md`.
- [x] T008 [US3] Inspecter le contexte Work cible pour FR-005 et FR-006 : accès source, tâche unique et échéance locale ; consigner la limite de visibilité du fuseau IANA et les preuves encore partielles de FR-005 dans `specs/validation.md`.
- [x] T009 [US3] Attester FR-008 sur un appareil de test : vérifier les notifications sur changement ou incident et le silence lors d’un rejeu sans incident. Voir `specs/validation.md`.

## Correction demandée des notifications

- [x] T010 [US3] Préciser la règle FR-008 dans `docs/work-corpus-prompt.txt` et le contrat : reçu courant prioritaire, publication ancienne non notifiable, silence sans message de progression.
- [x] T011 [US3] Appliquer cette seule règle à la tâche Work existante et relire sa configuration ; conserver horaire, accès et tâches de recherche.
- [x] T012 [US3] Vérifier un passage Work réel après correction et consigner le résultat dans `specs/validation.md`, puis exécuter les tests du contrat et Spec Kit. Dépend de T011.
- [x] T013 [US3] Consigner les essais supplémentaires de 17 min 51 s (erreur HTTP 524 récupérée) et de 14 min 43 s (sans incident signalé ni réponse finale), ainsi que la limite des observations Push avant autorisation macOS.
- [x] T014 [US3] Placer la consigne de silence au début de `docs/work-corpus-prompt.txt`, l'appliquer à la tâche existante puis vérifier l'absence de messages de démarrage et de réponse finale sur un passage sans incident. Distinguer les intitulés d'outils automatiques des messages rédigés. Passage réel de 15 min 21 s terminé sans message de démarrage, progression ni fin ; détails techniques relus.
