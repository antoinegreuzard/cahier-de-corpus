# Spec Kit

Le dépôt utilise [GitHub Spec Kit](https://github.com/github/spec-kit) **1.2.5**,
avec l'intégration Codex en skills et les scripts Bash. La CLI est un outil de
développement séparé des dépendances npm et du déploiement.

## Installation reproductible

Avec `uv` et Python 3.11 ou supérieur :

```sh
uv tool install specify-cli --from git+https://github.com/github/spec-kit.git@v1.2.5
specify version
```

La configuration du projet est déjà présente dans Git : ne pas relancer
l'initialisation après chaque clone. La commande utilisée pour cette installation
était `specify init --here --force --non-interactive --integration codex --script sh`.
Une réinitialisation doit être précédée d'une revue des modifications locales.

## Utilisation dans Codex

Ouvrir une nouvelle session Codex à la racine du dépôt pour charger les skills.
La [constitution](../.specify/memory/constitution.md) est déjà renseignée à partir
des contraintes du projet. Pour une nouvelle fonctionnalité, enregistrer d'abord
le travail en cours, puis utiliser dans la conversation Codex :

1. `$speckit-specify Décrire ici le besoin et les résultats attendus.`
2. `$speckit-clarify` si des points restent ambigus.
3. `$speckit-plan` pour définir la solution et les validations.
4. `$speckit-tasks` pour découper le travail.
5. `$speckit-analyze` pour contrôler la cohérence avant réalisation.
6. `$speckit-implement` pour exécuter les tâches.

`$speckit-constitution` permet de faire évoluer les principes ;
`$speckit-checklist` et `$speckit-converge` complètent les contrôles.
La création d'une fonctionnalité prépare son répertoire numéroté
`specs/011-nom/` (numéro suivant disponible) et l'état local
`.specify/feature.json`. Avec cette installation 1.2.5, elle ne crée pas de branche
Git : créer explicitement la branche de travail si nécessaire. La branche d'installation
`chore/setup-spec-kit` ne représente pas une fonctionnalité produit.
Les références fonctionnelles existantes sont regroupées dans [le catalogue](../specs/README.md).
Dix domaines possèdent désormais spécification, plan, tâches de formalisation,
contrats et traçabilité. Les documents historiques restent dans `reference.md` ;
les tâches cochées décrivent ce lot documentaire, pas une implémentation passée.

## Utilisation dans Claude Code

Les mêmes skills sont disponibles avec `/` au lieu de `$`, par exemple
`/speckit-specify`. `.claude/skills/` contient un lien symbolique par skill vers
`.agents/skills/`, qui reste la seule copie à modifier. Après l'ajout d'un skill,
créer son lien :

```sh
ln -s ../../.agents/skills/nom .claude/skills/nom
```

`npm run test:speckit` signale un lien absent ou cassé. Claude Code lit directement
`AGENTS.md` : ne pas créer de `CLAUDE.md`, qui le remplacerait. Sous Windows, activer
`core.symlinks` dans Git avant de cloner.

## Fichiers et maintenance

- `.agents/skills/speckit-*/` : skills fournis par Spec Kit et son extension GitHub.
- `.agents/skills/audit/` et `.claude/agents/` : audit propre au projet, hors Spec Kit.
- `.claude/skills/` : liens vers `.agents/skills/` pour Claude Code.
- `.specify/memory/constitution.md` : principes de Cahier de corpus.
- `.specify/templates/` et `.specify/scripts/bash/` : modèles et scripts amont.
- `.specify/integration.json` et `init-options.json` : intégration et version.
- `.specify/integrations/` : empreintes des fichiers gérés par l'outil.
- `.specify/workflows/` : workflow SDD fourni par Spec Kit.
- `specs/` : références fonctionnelles migrées et nouvelles spécifications.

Les ressources amont sont exclues de Prettier pour éviter les changements de
formatage. Les skills portent les correctifs locaux décrits ci-dessous ; les
empreintes des manifestes restent celles de la distribution 1.2.5 pour que
l’outil puisse détecter ces modifications locales.
La constitution et les documents de fonctionnalités restent formatés.
`.specify/feature.json` est un état local ignoré par Git. Ne pas y ajouter de secret.

Contrôles de l'installation :

```sh
specify version
specify integration list
specify workflow list
bash .specify/scripts/bash/create-new-feature.sh --dry-run --json --short-name exemple 'Exemple de fonctionnalité'
```

Le dernier contrôle calcule des chemins sans créer de branche ni de spécification.
Le contrôle `check-prerequisites.sh` complet se lance après la création d'une
fonctionnalité et de son plan ; l'absence de plan sur la branche d'installation
est normale. Les commandes Spec Kit s'ajoutent aux validations du projet décrites
dans le README.

## Reprendre une référence existante

Le nom de la branche Git ne sélectionne pas automatiquement la fonctionnalité.
Pour préparer une évolution à partir d’une référence, dans le même terminal :

```sh
export SPECIFY_FEATURE_DIRECTORY="$PWD/specs/001-lecture-recherche"
bash .specify/scripts/bash/check-prerequisites.sh --paths-only --json
```

Dans la demande à Codex, indiquer aussi le chemin `specs/001-lecture-recherche`
pour que le skill utilise `SPECIFY_FEATURE_DIRECTORY` dans ses commandes.
Puis utiliser `$speckit-plan`, `$speckit-tasks` et `$speckit-analyze`.
Le plan doit distinguer les comportements déjà documentés des changements demandés.
Les dix domaines possèdent leurs artefacts et passent le contrôle complet.
Pour un nouveau dossier, les prérequis continuent de refuser un plan ou des tâches
absents ; une checklist peut précéder la planification.

## Test reproductible

```sh
npm run test:speckit
```

Le test copie l’outillage dans un répertoire temporaire, sans réseau ni corpus :
création réelle d’une fonctionnalité, persistance de sa sélection, préparation
du plan, résolution du modèle de tâches et contrôle des prérequis. Il vérifie
aussi les refus en l’absence de plan/tâches, la conservation d’un plan existant,
la numérotation après migration et l’absence d’écriture en simulation.
Les tests sont également inclus dans `npm test` et `npm run verify` via la suite Node.
Ils vérifient aussi les artefacts des dix domaines, la matrice `specs/coverage.json`,
la traçabilité de chaque exigence et les routes. La qualité sémantique des textes
reste une revue dans Codex. La CLI optionnelle se vérifie avec les commandes ci-dessus.

## Correctifs locaux : Spec Kit 1.2.5 et extension GitHub 1.0.3

- `speckit-checklist` résout les chemins avec `--paths-only`, vérifie la présence
  de la spécification puis charge le modèle avec `resolve-template.sh`. La revue
  des exigences fonctionne avant la création de `plan.md` et `tasks.md` ; les
  prérequis d’implémentation restent stricts. Ce parcours est testé par
  `npm run test:speckit`.
- `speckit-taskstoissues` identifie chaque tâche par le couple chemin relatif de
  fonctionnalité + identifiant (`specs/007-search`, `T001`). Les issues ouvertes
  et fermées d’une autre fonctionnalité ne provoquent plus de faux doublon. Le
  titre, le marqueur dans le corps et le lien vers les tâches portent cette
  identité ; les anciens titres seuls restent ambigus. Cette correction porte
  sur les instructions du skill. Le [protocole de recette](spec-kit-github-conversion.md)
  décrit comment vérifier l’ordre des dépendances, la déduplication et les reprises
  après une réponse incertaine dans un dépôt de test.

Le même correctif est reporté dans
`.agents/skills/speckit-github-taskstoissues/SKILL.md` et sa commande source
`.specify/extensions/github/commands/speckit.github.taskstoissues.md`. Les deux
entrées emploient la même identité, y compris pour les issues fermées et les
reprises après une réponse de création incertaine. Une régénération du skill
doit conserver les instructions corrigées de la commande source.

À chaque mise à jour ou réinitialisation de Spec Kit ou de son extension GitHub,
comparer ces skills et la commande source
avec la nouvelle distribution et conserver les correctifs tant que l’amont ne
les fournit pas. Ne pas actualiser les empreintes amont pour masquer ces écarts.
