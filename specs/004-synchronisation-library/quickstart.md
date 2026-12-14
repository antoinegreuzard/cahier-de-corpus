# Validation reproductible : Synchronisation CLI historique des quatre documents

À la racine du dépôt, utiliser Node selon `.node-version` et `npm ci`.
Les tests n’utilisent que des fixtures ; ne pas injecter de secrets de production.
Un seul build/test navigateur à la fois : les suites Playwright partagent `.next`
et les ports 3100/3101/3102. Laisser se terminer tout serveur de test déjà lancé.

```sh
node --test tests/integration/library-sync.test.mjs
npm run test:speckit
```

Résultat attendu : aucun test en échec, aucune fuite de données privées, respect
des résultats AC cités dans [validation.md](validation.md). Pour la livraison
complète, exécuter `npm run verify`, incluant les seuils de couverture existants.

## Contrôle Spec Kit

```sh
SPECIFY_FEATURE_DIRECTORY="$PWD/specs/004-synchronisation-library" SPECIFY_FEATURE_NO_PERSIST=1 bash .specify/scripts/bash/check-prerequisites.sh --json --require-spec --require-tasks --include-tasks
```

Les éventuelles recettes manuelles sont décrites dans validation.md ; elles sont
conditionnelles à un accès et une autorisation distincts pour l’environnement cible.

## Applicabilité opérationnelle

Les tests ci-dessus restent utiles pour la compatibilité historique. Fournir un
adaptateur natif et un registre persistant n’est nécessaire que pour activer le
CLI ; la tâche Work v3 actuelle n’exécute pas cette commande. Voir la
[décision d’exploitation](research.md). Ne pas créer d’adaptateur pour clore
artificiellement une recette devenue conditionnelle.
