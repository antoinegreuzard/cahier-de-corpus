# Validation reproductible : Transfert, publication et conservation du corpus

À la racine du dépôt, utiliser Node selon `.node-version` et `npm ci`.
Les tests n’utilisent que des fixtures ; ne pas injecter de secrets de production.
Un seul build/test navigateur à la fois : les suites Playwright partagent `.next`
et les ports 3100/3101/3102. Laisser se terminer tout serveur de test déjà lancé.

```sh
node --test tests/integration/corpus-counters.test.mjs tests/integration/corpus-read-release.test.mjs tests/integration/corpus-retention.test.mjs tests/integration/corpus-storage.test.mjs tests/integration/corpus-upload-atomic.test.mjs tests/integration/corpus.test.mjs
npm run build:test
npm run build:cloud
node --test tests/cloud/corpus-html-security.test.mjs tests/cloud/corpus-resume.test.mjs
node --test tests/integration/corpus-r2-budget.test.mjs
node --test tests/cloud/corpus-r2-storage.test.mjs tests/cloud/corpus-r2-rollout.test.mjs
npm run test:speckit
```

Résultat attendu : aucun test en échec, aucune fuite de données privées, respect
des résultats AC cités dans [validation.md](validation.md). Pour la livraison
complète, exécuter `npm run verify`, incluant les seuils de couverture existants.

## Contrôle Spec Kit

```sh
SPECIFY_FEATURE_DIRECTORY="$PWD/specs/002-corpus-complet" SPECIFY_FEATURE_NO_PERSIST=1 bash .specify/scripts/bash/check-prerequisites.sh --json --require-spec --require-tasks --include-tasks
```

Les éventuelles recettes manuelles sont décrites dans validation.md ; elles sont
conditionnelles à un accès et une autorisation distincts pour l’environnement cible.
