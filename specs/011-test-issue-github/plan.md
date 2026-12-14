# Plan : recette d’une issue GitHub de test

**Branche** : `011-test-issue-github` | **Date** : 2026-10-31 | **Spécification** : [spec.md](spec.md)

**Entrée** : `specs/011-test-issue-github/spec.md`

## Summary

Préparer la recette de l’unique témoin `OWNER/REPOSITORY#71` :
vérifier son identité et sa visibilité, puis prévoir un bilan consultable et une
fermeture confirmée. Réutiliser les interfaces GitHub existantes, sans créer de
nouvelle issue, dépendance ou automatisation. La recherche et la conception sont
terminées. Les tâches et la traçabilité sont désormais préparées pour corriger la
CI. Voir le [protocole de recette](recette.md) pour les résultats à relever.

## Technical Context

**Language/Version** : Markdown en français ; scripts Bash Spec Kit 1.2.5 existants.
Node 24 (`package.json` : `>=24.13.0 <25`) pour les contrôles documentaires.

**Primary Dependencies** : GitHub et un accès autorisé au dépôt ; connecteur GitHub
pour la consultation et, lors de l’exécution ultérieure, la fermeture. Navigateur
GitHub ou CLI `gh` déjà authentifiée comme parcours manuel alternatif.
L’extension GitHub Spec Kit 1.0.3 est du contexte, pas une dépendance à exercer.

**Storage** : documents versionnés dans le dossier actif ; issue conservée dans
GitHub ; sélection locale ignorée `.specify/feature.json`. Aucun stockage applicatif.

**Testing** : revue FR-001 à FR-006 et AC-001 à AC-006 ; contrôle de résolution
Spec Kit, formatage, liens locaux et absence de modifications hors documents ;
future recette décrite dans [quickstart.md](quickstart.md).

**Target Platform** : dépôt GitHub `OWNER/REPOSITORY`, issue 71,
branche de PR existante `011-test-issue-github`.

**Project Type** : procédure documentaire de recette d’une interface externe existante.

**Performance Goals** : aucun objectif de latence applicative ; une seule issue
témoin, zéro création supplémentaire, résultats observables et reproductibles.

**Constraints** : contenu fictif et public uniquement ; aucun secret, corpus,
déploiement, changement d’abonnement ou de calendrier. Aucune conversion de tâches
en issues. Ne pas fermer #71 pendant la planification.

**Scale/Scope** : deux scénarios utilisateur, six exigences et six critères
d’acceptation ; cinq documents de conception. Aucun changement de code.

## Constitution Check

Contrôle initial avant recherche, puis réévaluation après conception :

| Principe                                           | Évaluation initiale                                                           | Preuve prévue par la conception                                                                                                           | Après conception                                                     |
| -------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| I. Confidentialité et contrôle des accès           | Conforme : accès GitHub existant, aucune surface d’authentification modifiée. | Revue du bilan et du diff ; données fictives publiques uniquement ; ne jamais copier de jeton ni de message contenant un secret (FR-006). | Conforme.                                                            |
| II. Intégrité et traçabilité                       | Conforme : aucune action sur les documents ou le corpus.                      | Identité dépôt + numéro, observations séparées, motif d’échec et fermeture relue ; aucun succès ni horodatage inventé (FR-001 à FR-004).  | Conforme ; modèle et contrat rendent les états indépendants.         |
| III. Architecture existante et simplicité          | Conforme : procédure manuelle, zéro dépendance ajoutée.                       | Diff limité aux documents Spec Kit et à leur matrice ; aucun changement Next.js, Worker, backend ou contrat applicatif.                   | Conforme ; seul le contrat de procédure GitHub existante est décrit. |
| IV. Vérification proportionnée et reproductible    | Conforme : contrôles ciblés permis pour ce lot documentaire.                  | Scénarios AC-001 à AC-006 dans le quickstart ; formatage et prérequis Spec Kit ; limites des contrôles consignées.                        | Conforme ; aucun contrôle ni seuil de couverture n’est diminué.      |
| V. Expérience de lecture et exploitation maîtrisée | Conforme : aucune modification de produit ou d’exploitation.                  | Revue du périmètre et du diff ; aucune synchronisation, publication, import ou modification de calendrier.                                | Conforme.                                                            |

**Résultat des gates** : aucun écart constitutionnel, aucune clarification ouverte.
Les autorisations de consultation et de fermeture seront vérifiées lors de la
future recette ; leur indisponibilité a un résultat défini et ne bloque pas la
conception. Ce plan ne vaut pas autorisation de déployer ou de modifier la production.

## Project Structure

### Documentation de la fonctionnalité

```text
specs/011-test-issue-github/
├── spec.md
├── checklists/requirements.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── tasks.md
├── validation.md
├── recette.md
└── contracts/
    ├── interface.md
    └── github-recipe.md
```

[tasks.md](tasks.md) et [validation.md](validation.md) relient chaque exigence
à une tâche et à une procédure dans `specs/coverage.json`. La revue de cohérence
documentaire est consignée dans la validation. Le [bilan de recette](recette.md)
porte les observations recueillies ensuite, avec leurs limites.

### Source Code (repository root)

Aucun fichier source à modifier. Les scripts existants
`.specify/scripts/bash/setup-plan.sh` et `check-prerequisites.sh` servent à
préparer et vérifier les chemins ; `tests/spec-kit.test.mjs` et
`tests/spec-coverage.test.mjs` portent les contrôles de l’outillage et de couverture
documentaire. Ils restent inchangés.

**Structure Decision** : regrouper toute la conception dans le dossier actif.
Le contrat décrit une procédure sur GitHub, sans nouvel endpoint applicatif.

## Phase 0 — Recherche

[research.md](research.md) résout l’identité du témoin, le moyen de consultation,
la conservation des preuves, les échecs et les alternatives. La recherche est
fondée sur la spécification, la constitution, `docs/spec-kit.md` et l’état de la
PR ; elle ne constitue pas une recette du témoin.

## Phase 1 — Conception et validation prévue

- [data-model.md](data-model.md) : entités documentaires et transitions.
- [contracts/github-recipe.md](contracts/github-recipe.md) : entrées, résultats et invariants de la procédure existante.
- [quickstart.md](quickstart.md) : contrôles documentaires et future recette de bout en bout.

## Phase 2 — Tâches et traçabilité documentaire

La correction CI complète les tâches, la validation, la matrice et l’entrée de
contrat commune. Vérifier les prérequis avec `--require-tasks`, les tests Spec Kit
et le formatage. Cette phase documentaire n’a exécuté aucune action sur #71
ni modification de l’outillage de conversion.

## Phase 3 — Bilan et préparation de fusion

Les neuf tâches de recette et préparation sont terminées. Le [bilan](recette.md) consigne la confirmation
utilisateur, la lecture de #71 et sa clôture confirmée. Le cas d’échec a été revu
sans panne réelle ; la conversion de tâches reste non testée. Mettre la PR en
état prête à relire et attendre la CI du dernier commit avant fusion.

## Complexity Tracking

Aucune violation à justifier ; aucun composant ou service supplémentaire.

## Historique : validation du lot initial de planification

- Préparation par `setup-plan.sh --json` avec sélection explicite du dossier 011 : réussie.
- `check-prerequisites.sh --json --require-spec` : réussi, les quatre catégories de documents de conception sont détectées.
- Prettier sur les cinq documents, liens locaux et absence de marqueurs de modèle : contrôles réussis.
- Hooks avant et après planification : configuration YAML valide, aucun hook enregistré.
- Tests ciblés existants de l’outillage : bloqués par l’environnement (`spawnSync bash EPERM`) ; aucun succès de suite Node n’est revendiqué.
- `npm run test:speckit` complet et `npm run verify` : non exécutés. La couverture complète de 011 reste à établir lors des étapes ultérieures.

Le proxy Git du terminal étant indisponible, les entrées de cette copie de travail
ont été lues sur la branche via le connecteur GitHub. La publication ne contient
que les cinq documents de conception ; les fichiers sources et la sélection
locale ne sont pas publiés.

Les contrôles de la correction CI sont consignés dans [validation.md](validation.md) ;
les limites ci-dessus décrivent uniquement le lot initial de planification.

## Suivi de revue : déduplication de l’extension

La revue P2 relève que le nouveau skill callable conserve une identité de tâche
limitée au numéro, alors que l’ancien skill possède le correctif local requis.
T010 reporte ce correctif dans le skill et sa commande source : paire chemin
relatif + identifiant complet, marqueur stable dans le corps, titre et lien vers
les tâches, prise en compte des issues ouvertes/fermées et relecture avant réessai.
Aucun changement d’API applicative ni nouvelle dépendance. Vérifier la cohérence
des deux instructions et les cas documentés, sans créer d’issue de test.
