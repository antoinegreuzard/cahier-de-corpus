# Tâches : recette de l’issue GitHub #71

**Entrées** : [plan](plan.md), [spécification](spec.md), [modèle](data-model.md),
[contrat](contracts/interface.md), [recherche](research.md) et [guide](quickstart.md).

Les neuf tâches de recette et préparation sont terminées ; les observations et leur attribution figurent
dans [recette.md](recette.md). T005 est terminée par revue du chemin d’échec,
comme prévu en l’absence d’incident : aucune panne réelle n’a été provoquée.
Les tests applicatifs ne constituent pas une preuve de l’état réel de GitHub.

## Phase 1 — Préparation documentaire

- [x] T001 Relire les six exigences, les deux parcours et les cinq principes constitutionnels ; aligner l’état de préparation dans `specs/011-test-issue-github/spec.md`, `plan.md` et `quickstart.md`.

## Phase 2 — Traçabilité préalable

- [x] T002 Relier les six exigences aux tâches et aux procédures manuelles dans `specs/coverage.json` et `specs/011-test-issue-github/validation.md` ; rendre le contrat accessible par `specs/011-test-issue-github/contracts/interface.md` sans dupliquer ses règles.

## Phase 3 — US1 : identifier le témoin (P1, MVP)

**But** : constater l’identité et la visibilité du témoin existant.
**Test indépendant** : consulter le lien canonique, comparer l’identité et
consigner un résultat observable, même si l’accès échoue. Aucune fermeture requise.

- [x] T003 [US1] Vérifier FR-001 / AC-001 en consultant exclusivement `OWNER/REPOSITORY#71` ; comparer dépôt, numéro, titre et description à la demande ; créer `specs/011-test-issue-github/recette.md` avec la méthode et les observations. Respecter le modèle : état « ouvert, fermé ou inconnu si la lecture échoue » et moment « date réelle du contrôle si consignée ; jamais une date supposée » ; ne pas recopier un contenu privé.
- [x] T004 [US1] Vérifier FR-002 / AC-002 en reprenant la consultation de #71 sans création supplémentaire ni remplacement ; consigner les actions réellement effectuées dans `specs/011-test-issue-github/recette.md`, avec dépôt et numéro immuables et sans rouvrir une issue fermée.
- [x] T005 [US1] Vérifier FR-003 / AC-003 en consignant tout refus, indisponibilité ou identité différente dans `specs/011-test-issue-github/recette.md` ; utiliser un résultat « vérifié conforme, écart constaté, non vérifié ou non confirmé » et une raison « requise pour écart, non vérifié ou non confirmé ; expurgée de secrets ». Sans incident observé, revoir le chemin d’échec sans provoquer de panne et indiquer qu’il n’a pas été exercé réellement ; ne jamais inventer une réussite.

## Phase 4 — US2 : terminer et borner la recette (P2)

**But** : conserver un bilan limité à cette recette et confirmer l’état final.
**Test indépendant** : relire le bilan et l’issue identifiée par US1 ; constater
une fermeture confirmée et des limites explicites, ou un résultat partiel motivé.

- [x] T006 [US2] Vérifier FR-004 / AC-004 lors de la recette autorisée : consigner les contrôles dans `specs/011-test-issue-github/recette.md`, puis fermer #71 seulement si son identité est conforme et son état ouvert relu ; conserver une fermeture existante et relire après toute réponse incertaine avant de répéter une demande. Consigner l’état final « ouvert, fermé ou inconnu, distinct du résultat de consultation » ; sans confirmation, garder la recette inachevée.
- [x] T007 [US2] Vérifier FR-005 / AC-005 en relisant `specs/011-test-issue-github/recette.md` : séparer création et visibilité observées, et indiquer « conversion, dépendances et déduplication de conversion non effectuées » ; ne pas déduire la validation de l’extension d’une création par connecteur.
- [x] T008 [US2] Vérifier FR-006 / AC-006 par revue du bilan, du diff et des actions réellement effectuées ; consigner dans `specs/011-test-issue-github/recette.md` l’usage exclusif de contenu fictif public, l’absence de secret ou document privé et l’absence de modification applicative, déploiement, synchronisation, calendrier ou abonnement.

## Phase 5 — Contrôles documentaires transversaux

- [x] T009 Exécuter les prérequis complets, `npm run test:speckit`, le formatage et `git diff --check` ; revoir la cohérence FR → AC → US → tâche → procédure et consigner les résultats réellement obtenus dans `specs/011-test-issue-github/validation.md`.

## Dépendances et ordre d’exécution

Préparation : T001 → T002 → T009. Ce lot documentaire peut être livré avant la
recette ; sa validation ne coche aucune tâche de recette.

Recette : T002 → T003 → T004 → T005 → T006 → T007 → T008.
Un accès impossible ou une identité différente bloque T006 ; consigner le résultat
partiel sans fermer. Une revue théorique du chemin d’échec dans T005 doit être
distinguée d’un incident réellement observé.

**Parallélisme** : aucun `[P]` ; les tâches de chaque parcours écrivent le même
`recette.md`. Pour US1, exécuter consultation puis reprise et traitement des échecs
en séquence. Pour US2, confirmer l’état final avant les revues du bilan.

## Stratégie de livraison

Livrer d’abord les artefacts et leurs contrôles. Le MVP opérationnel est US1 :
identifier le témoin et produire une observation vérifiable sans mutation.
Poursuivre ensuite US2 dans une exécution de recette autorisée, puis mettre à jour
les statuts de [validation.md](validation.md) avec les preuves correspondantes.
Ne convertir aucune de ces tâches en nouvelle issue pour cet essai.

## Suivi de revue P2 — Déduplication de l’extension

- [x] T010 Reporter l’identité chemin relatif de fonctionnalité + identifiant complet de tâche de l’ancien skill dans `.agents/skills/speckit-github-taskstoissues/SKILL.md` et `.specify/extensions/github/commands/speckit.github.taskstoissues.md` ; vérifier les deux entrées, les cas de collision et de reprise, puis consigner les limites dans `specs/011-test-issue-github/validation.md`.

T010 suit T009 et traite le constat de revue de la PR #72. Ce correctif de
l’outillage exposé par la PR ne valide pas une conversion réelle ni son ordre
de dépendances et ne crée aucune issue supplémentaire.
