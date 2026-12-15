# Publier le code de Cahier de corpus

Préparer la version publique à partir d'un commit validé sur la branche de
préparation. Initialiser un dépôt Git indépendant pour publier les fichiers de
ce commit. Utiliser le dépôt d'exploitation pour administrer l'instance privée.

## Préparer une copie indépendante

Depuis le dossier de travail de la branche de préparation, vérifier que les
changements à livrer sont tous dans le commit courant.

```sh
git status --short
publication_dir=$(mktemp -d)
git archive --format=tar HEAD | tar -xf - -C "$publication_dir"
cd "$publication_dir"
git init -b main
```

- Vérifier les droits de redistribution du code, des fichiers repris de Spec
  Kit et des autres ressources. Choisir la licence et ajouter les mentions
  requises avant de publier une version open source. Si une image ou un bundle
  est distribué, contrôler aussi le contenu effectivement embarqué. Conserver
  la [licence MIT de Spec Kit](../.specify/LICENSE) avec les fichiers repris.
- Vérifier la liste des fichiers, lancer un scanner de secrets et relire les
  exemples, fixtures, liens et données personnelles. Le corpus de démonstration
  utilise des fichiers fictifs. Conserver les données de l'instance dans ses
  propres espaces privés.
- Depuis la copie indépendante, sélectionner la version de Node indiquée dans
  `.node-version`, puis lancer `npm ci`, `npm run dev:corpus`,
  `npm run test:speckit` et `npm run verify`. Arrêter le serveur de démonstration
  avant de lancer les tests. Voir les [prérequis du README](../README.md).
- Configurer l'identité Git qui figurera dans le premier commit public. Ajouter
  les fichiers contrôlés, vérifier le diff indexé et créer le commit initial.

## Vérifier le dépôt public

- Configurer les règles de branche, les contrôles CI requis et l'approbation des
  exécutions provenant de forks. Donner aux tests des PR un jeton GitHub en
  lecture seule et des données fictives.
- Activer le signalement privé des vulnérabilités, le scan des secrets et la
  protection des pushes. Activer les alertes sur les dépendances et l'analyse
  de code. Vérifier la visibilité des journaux, résumés et artefacts de CI.
- Depuis un compte externe, vérifier que le code et la documentation se
  consultent et qu'une PR de test lance uniquement les vérifications prévues.
  Vérifier les autorisations du domaine et de l'adresse directe du Worker
  avec les profils anonyme, lecteur et administrateur.
- Dans les consoles de l'instance privée, vérifier les droits des partages
  Library/Work, les protections Vercel, les accès Cloudflare et le bucket R2.
  Vérifier que l'OIDC reste limité au dépôt et au workflow d'exploitation.

## Si le dépôt d'exploitation doit devenir public

Contrôler au préalable chaque branche, tag, référence de PR, ancien commit et
métadonnée d'auteur. Étendre cette vérification aux issues, commentaires,
revues, pièces jointes, anciennes exécutions Actions et déploiements. Révoquer
ou renouveler les secrets exposés. Traiter les références et caches résiduels
après toute réécriture nécessaire. Le changement de visibilité expose les
journaux conservés et permet la création de forks publics. [Visibilité du
dépôt](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)
· [Purge de données sensibles](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
