# Traçabilité et validation : recette de l’issue GitHub #71

## Portée

Cette matrice relie les six exigences aux scénarios, aux tâches de recette et aux
procédures manuelles du [guide](quickstart.md). Les procédures restent reproductibles ; les
observations effectuées sont consignées dans [recette.md](recette.md). Aucun test
automatique n’est présenté comme preuve d’accès, de visibilité ou de fermeture.

| Exigence / scénario | Parcours / tâche | Procédure manuelle                                                                                                                                                                          | État de la recette               |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| FR-001 / AC-001     | US1 / T003       | Consulter #71 et comparer dépôt, numéro, titre et description à la demande ; consigner la méthode et les observations sans contenu privé.                                                   | Identité et visibilité vérifiées |
| FR-002 / AC-002     | US1 / T004       | Reprendre la consultation de #71 et vérifier les actions réalisées : zéro nouvelle issue, aucun remplacement ni réouverture.                                                                | Reprise sans création            |
| FR-003 / AC-003     | US1 / T005       | Consigner tout échec observable comme non vérifié avec sa raison ; sans incident, revoir le chemin d’échec et le déclarer non exercé réellement.                                            | Chemin revu ; panne non exercée  |
| FR-004 / AC-004     | US2 / T006       | Consigner le bilan, fermer uniquement le témoin ouvert et conforme lors de la recette autorisée, puis relire ; conserver une fermeture existante et signaler toute confirmation impossible. | Fermé confirmé après relecture   |
| FR-005 / AC-005     | US2 / T007       | Relire le bilan et distinguer création/visibilité de conversion des tâches, ordre des dépendances et déduplication de conversion non effectués.                                             | Limites vérifiées                |
| FR-006 / AC-006     | US2 / T008       | Revoir le bilan, le diff et les actions : contenu fictif public uniquement, zéro secret ou document privé, aucun changement applicatif ou d’exploitation.                                   | Périmètre revu                   |

Le [bilan de recette](recette.md) conserve le retour utilisateur, les lectures
GitHub et la clôture confirmée, selon le [modèle](data-model.md) et le
[contrat](contracts/interface.md).
Si aucun incident ne survient, distinguer la revue du chemin d’échec AC-003 d’un
échec réellement exercé. Un résultat partiel ne vaut jamais succès global SC-002.

## Revue de cohérence documentaire

Les six FR correspondent aux six AC et à deux parcours ; chacun possède une tâche
de recette (T003 à T008) et une procédure explicite. L’entrée `contracts/interface.md`
renvoie au contrat existant sans le dupliquer. Le plan et le guide distinguent
préparation documentaire et exécution. Les cinq principes constitutionnels restent
respectés : aucun code, accès, donnée de production ou dépendance n’est modifié.

La création/visibilité du témoin ne valide pas la conversion de `tasks.md`, son
ordre de dépendances ou sa déduplication. Une CI verte atteste les contrôles du
dépôt ; elle ne valide pas automatiquement les six procédures ci-dessus.

## Correction du constat P2 — Déduplication

La déduplication est documentée dans le skill et sa commande source. T010 reporte le bloc
existant de `speckit-taskstoissues`, sans modifier les empreintes amont.

Revue des instructions, sans création d’issue :

| Situation                                                                                                          | Décision prescrite dans les deux entrées corrigées                                                                        |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Même T001, fonctionnalité différente, issue ouverte ou fermée                                                      | Ne pas compter cette issue comme doublon.                                                                                 |
| Même chemin et même T001, issue ouverte ou fermée                                                                  | Réutiliser l’issue existante et rapporter son URL et son état.                                                            |
| T100 et T1000                                                                                                      | Comparer les identifiants complets, sans correspondance par préfixe.                                                      |
| Ancienne issue sans marqueur, lien explicite vers les tâches de la même fonctionnalité et ID complet dans le titre | Reconnaître la paire existante.                                                                                           |
| Ancien titre T001 seul                                                                                             | Signaler l’ambiguïté sans attribuer arbitrairement la tâche ; clarifier si d’autres indices suggèrent un doublon.         |
| Issues d’autres fonctionnalités dans les premières pages                                                           | Continuer la pagination jusqu’aux paires du dossier courant ou à épuisement des pages.                                    |
| Nouvelle issue                                                                                                     | Titre avec chemin et ID, marqueur de paire exact dans le corps et lien vers tasks.md ; mémoriser la paire après création. |
| Réponse de création incertaine                                                                                     | Relire les issues et réconcilier la paire avant un nouvel essai.                                                          |

Contrôles effectués : bloc corrigé identique entre ancien skill, nouveau skill et
commande source ; corps de la commande source identique au skill généré après
résolution des chemins ; deux en-têtes YAML valides et inchangés ; tests Spec Kit
**7/7 réussis**. La revue porte sur les instructions : aucune conversion réelle
n’est déclarée exécutée, aucun algorithme applicatif n’est ajouté pour simuler le
comportement d’un agent.

Le validateur générique `skill-creator/scripts/quick_validate.py`, exécuté avec
le Python de Spec Kit, refuse le champ amont `compatibility` déjà présent avant
la correction. Cette incompatibilité du validateur est conservée explicitement ;
l’en-tête n’est pas supprimé pour obtenir artificiellement un succès.
