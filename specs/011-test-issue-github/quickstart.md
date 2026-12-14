# Guide de validation

Le [protocole](recette.md) décrit les résultats à relever. Dans les commandes, remplacer `OWNER/REPOSITORY` et le numéro d’issue par les valeurs du dépôt de test contrôlé pour cette recette.

## Prérequis documentaires

Depuis la racine d’une copie à jour de `011-test-issue-github`, avec Bash, Git,
Node correspondant à `package.json` et les dépendances déjà installées :

```sh
git branch --show-current
export SPECIFY_FEATURE_DIRECTORY="$PWD/specs/011-test-issue-github"
bash "$PWD/.specify/scripts/bash/check-prerequisites.sh" --paths-only --json
bash "$PWD/.specify/scripts/bash/check-prerequisites.sh" --json --require-spec --require-tasks --include-tasks
npx --no-install prettier --check specs/011-test-issue-github
git diff --check
```

Attendus : branche correcte, chemins vers le dossier 011, spécification et plan
présents, tâches détectées et formatage valide.
`.specify/feature.json` reste local et ignoré.

Contrôles de l’outillage et de couverture documentaire du dépôt :

```sh
npm run test:speckit
```

Les sept tests doivent réussir, y compris la traçabilité des six exigences de 011.
Ce succès documentaire ne valide pas la recette GitHub. Consigner les résultats
dans [validation.md](validation.md), sans modifier les seuils ni désactiver de test.
`npm run verify` reste le contrôle de livraison existant ; ce lot documentaire
peut utiliser les vérifications ciblées prévues par la constitution IV.

## Préparer une reprise de recette

Après revue des tâches et de leur traçabilité, disposer d’un accès autorisé
au dépôt permettant la lecture et la fermeture. Utiliser le connecteur GitHub ou
ouvrir directement :

`https://github.example.com/OWNER/REPOSITORY/issues/71`

Alternative si `gh` est déjà installé et authentifié :

```sh
gh issue view 71 --repo OWNER/REPOSITORY --json number,title,body,url,state
```

Ne pas afficher de jeton ni copier de contenu privé dans les preuves. Respecter le
[contrat](contracts/github-recipe.md) et le [modèle](data-model.md).

## Scénarios de recette

| Scénario        | Action                                                                                                                       | Résultat attendu                                                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| AC-001 / FR-001 | Consulter l’URL fixe, comparer dépôt, numéro, titre et description à la demande.                                             | Identité conforme et visibilité observée, ou écart consigné.                                                                     |
| AC-002 / FR-002 | Reprendre la recette sur #71.                                                                                                | Aucune création d’issue ; aucune substitution dans un autre dépôt.                                                               |
| AC-003 / FR-003 | Traiter une consultation refusée ou indisponible, si elle survient ; sinon revoir le chemin d’échec sans provoquer de panne. | Non vérifié avec raison observable ; aucune réussite inventée. Une revue du chemin d’échec ne vaut pas panne réellement exercée. |
| AC-004 / FR-004 | Consigner les observations puis fermer seulement si ouvert ; relire l’état. Si déjà fermé, le conserver.                     | Bilan consultable et fermé confirmé ; réponse incertaine maintenue non confirmée jusqu’à relecture.                              |
| AC-005 / FR-005 | Relire les limites du bilan.                                                                                                 | Création/visibilité distinguées de conversion, ordre des dépendances et déduplication de conversion non effectués.               |
| AC-006 / FR-006 | Revoir les données conservées, le diff et les actions.                                                                       | Zéro secret, document privé ou changement de produit/exploitation ; contenu fictif public seulement.                             |

Pour AC-004, lors de l’exécution autorisée seulement, le parcours CLI alternatif
utilise `gh issue close 71 --repo OWNER/REPOSITORY`, après la lecture
initiale et la consignation des contrôles. Relancer la commande de lecture pour
confirmer l’état. En cas de réponse incertaine, commencer par cette lecture avant
toute répétition. Si l’accès échoue ou si l’identité diffère, ne pas fermer.

## Bilan et conditions de succès

Actualiser [recette.md](recette.md) lors d’une nouvelle observation avec lien,
méthode réellement utilisée, contrôles, observations, résultats, état final et
limites. Relever uniquement des dates effectivement observées.

- SC-001 : exactement le témoin #71, zéro issue supplémentaire créée à la reprise.
- SC-002 : lien, résultat de consultation et fermeture confirmée consignés ; sinon
  résultat partiel et cause explicite.
- SC-003 : les trois contrôles de conversion non effectués sont nommés.
- SC-004 : aucune donnée privée, secret ou modification de production.

Arrêter la recette et documenter l’écart si un contrôle indispensable échoue.
Ne pas fermer de force, rouvrir, créer une autre issue ou étendre la recette à
l’extension. Ce guide ne demande aucune mutation de calendrier, synchronisation,
publication ou déploiement.
