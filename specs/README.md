# Catalogue fonctionnel Spec Kit

Le comportement existant est formalisé dans **10 domaines et 83 exigences**,
avec scénarios d’acceptation, critères de succès, plans, contrats, tâches de
formalisation et liens vers les tests ou recettes manuelles. Le périmètre couvre
les routes et parcours du dépôt au 31 octobre 2026. Il ne prétend pas couvrir
une fonctionnalité future ni certifier la production.

| Domaine                                                                                          | Exigences | Artefacts                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Lecture, recherche et accueil](001-lecture-recherche/spec.md)                                   | 9         | [Plan](001-lecture-recherche/plan.md) · [Tâches](001-lecture-recherche/tasks.md) · [Validation](001-lecture-recherche/validation.md)                      |
| [Transfert, publication et conservation du corpus](002-corpus-complet/spec.md)                   | 8         | [Plan](002-corpus-complet/plan.md) · [Tâches](002-corpus-complet/tasks.md) · [Validation](002-corpus-complet/validation.md)                               |
| [Connexion et transferts Work](003-connecteur-work/spec.md)                                      | 11        | [Plan](003-connecteur-work/plan.md) · [Tâches](003-connecteur-work/tasks.md) · [Validation](003-connecteur-work/validation.md)                            |
| [Synchronisation CLI historique des quatre documents](004-synchronisation-library/spec.md)       | 8         | [Plan](004-synchronisation-library/plan.md) · [Tâches](004-synchronisation-library/tasks.md) · [Validation](004-synchronisation-library/validation.md)    |
| [Réception planifiée et calendrier de publication](005-acces-planifie/spec.md)                   | 8         | [Plan](005-acces-planifie/plan.md) · [Tâches](005-acces-planifie/tasks.md) · [Validation](005-acces-planifie/validation.md)                               |
| [Comptes et autorisations de consultation](006-connexion-comptes/spec.md)                        | 7         | [Plan](006-connexion-comptes/plan.md) · [Tâches](006-connexion-comptes/tasks.md) · [Validation](006-connexion-comptes/validation.md)                      |
| [Sessions et confidentialité](007-sessions-privees/spec.md)                                      | 8         | [Plan](007-sessions-privees/plan.md) · [Tâches](007-sessions-privees/tasks.md) · [Validation](007-sessions-privees/validation.md)                         |
| [Cycle des notes et export du carnet](008-notes-carnet/spec.md)                                  | 10        | [Plan](008-notes-carnet/plan.md) · [Tâches](008-notes-carnet/tasks.md) · [Validation](008-notes-carnet/validation.md)                                     |
| [Journal et historique des publications](009-journal-historique/spec.md)                         | 7         | [Plan](009-journal-historique/plan.md) · [Tâches](009-journal-historique/tasks.md) · [Validation](009-journal-historique/validation.md)                   |
| [Navigation, accessibilité et confidentialité des mesures](010-navigation-accessibilite/spec.md) | 7         | [Plan](010-navigation-accessibilite/plan.md) · [Tâches](010-navigation-accessibilite/tasks.md) · [Validation](010-navigation-accessibilite/validation.md) |

## Recette d’outillage GitHub

Le dossier [011 — Issue GitHub de test](011-test-issue-github/spec.md) ajoute
six exigences de procédure aux 83 exigences produit. Son [plan](011-test-issue-github/plan.md),
ses [tâches](011-test-issue-github/tasks.md) et sa [validation](011-test-issue-github/validation.md)
sont référencés dans la matrice. Le [protocole de recette](011-test-issue-github/recette.md) décrit les contrôles sur un dépôt de test et distingue la vérification d’une issue de la conversion de tâches.

## Ce qui est couvert

Les domaines couvrent lecture/recherche/accueil, corpus, Work/MCP, CLI Library, calendriers, comptes, sessions, notes/export, journal/historique, navigation et BotID.
La [matrice structurée](coverage.json) relie chaque FR à son scénario AC, son
parcours US, sa tâche et ses preuves. Toutes les routes `app/` ont un domaine
principal ; l’administration réunit les capacités de plusieurs domaines.

Les documents `reference.md` des domaines 001 à 006 détaillent les contrats et la configuration. Les documents d’hébergement, d’aperçus et de couverture sont dans `docs/`.

## Exécution des recettes

Exécuter les [recettes de validation](validation.md) sur des données fictives. Les procédures propres à Work, à l’hébergeur et à la réception de notifications demandent des contrôles dans un environnement de test disposant des services concernés.

## Maintenance et contrôle

```sh
npm run test:speckit
```

Ce contrôle détecte les domaines sans artefacts, exigences sans scénario/tâche/preuve,
références cassées et routes absentes de la matrice ; il exécute aussi les prérequis
Spec Kit pour chaque domaine sans changer la sélection locale. Il ne remplace pas
la revue sémantique ni les tests applicatifs de `npm run verify`.

Pour une évolution, sélectionner son dossier selon [le guide](../docs/spec-kit.md),
actualiser la spécification et ses critères, puis ajouter de nouvelles tâches au
plan sans modifier rétroactivement les tâches de formalisation terminées.

- [012 — BotID pour les connexions par clé](012-botid-login/spec.md) : intégration optionnelle et activation coordonnée.
- [013 — Portabilité du corpus](013-portabilite-corpus/spec.md) · [Plan](013-portabilite-corpus/plan.md) · [Tâches](013-portabilite-corpus/tasks.md) · [Validation](013-portabilite-corpus/validation.md)
