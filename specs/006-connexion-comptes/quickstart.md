# Validation reproductible : Comptes et autorisations de consultation

À la racine du dépôt, utiliser Node selon `.node-version` et `npm ci`.
Les tests n’utilisent que des fixtures ; ne pas injecter de secrets de production.
Un seul build/test navigateur à la fois : les suites Playwright partagent `.next`
et les ports 3100/3101/3102. Laisser se terminer tout serveur de test déjà lancé.

```sh
node --test tests/integration/account-login.test.mjs tests/integration/reader-access.test.mjs tests/unit/oauth-state.test.mjs
npm run build:test
npm run build:cloud
node --test tests/cloud/reader-access.test.mjs
npx playwright install chromium
E2E_BACKEND=cloud npx playwright test tests/browser/account-login.spec.mjs tests/browser/application.spec.mjs tests/browser/reader-access.spec.mjs
npm run test:speckit
```

Résultat attendu : aucun test en échec, aucune fuite de données privées, respect
des résultats AC cités dans [validation.md](validation.md). Pour la livraison
complète, exécuter `npm run verify`, incluant les seuils de couverture existants.

## Contrôle Spec Kit

```sh
SPECIFY_FEATURE_DIRECTORY="$PWD/specs/006-connexion-comptes" SPECIFY_FEATURE_NO_PERSIST=1 bash .specify/scripts/bash/check-prerequisites.sh --json --require-spec --require-tasks --include-tasks
```

Les éventuelles recettes manuelles sont décrites dans validation.md ; elles sont
conditionnelles à un accès et une autorisation distincts pour l’environnement cible.
