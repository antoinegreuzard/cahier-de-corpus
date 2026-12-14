# Validation reproductible : Navigation, accessibilité et confidentialité des mesures

À la racine du dépôt, utiliser Node selon `.node-version` et `npm ci`.
Les tests n’utilisent que des fixtures ; ne pas injecter de secrets de production.
Un seul build/test navigateur à la fois : les suites Playwright partagent `.next`
et les ports 3100/3101/3102. Laisser se terminer tout serveur de test déjà lancé.

```sh
node --test tests/unit/navigation.test.mjs tests/unit/telemetry.test.mjs
npm run build:test
npm run build:cloud
npx playwright install chromium
E2E_BACKEND=cloud npx playwright test tests/browser/application.spec.mjs tests/browser/loading.spec.mjs tests/browser/responsive.spec.mjs tests/browser/search-navigation.spec.mjs tests/browser/ssr.spec.mjs tests/browser/telemetry.spec.mjs
npm run test:speckit
```

Résultat attendu : aucun test en échec, aucune fuite de données privées, respect
des résultats AC cités dans [validation.md](validation.md). Pour la livraison
complète, exécuter `npm run verify`, incluant les seuils de couverture existants.

## Contrôle Spec Kit

```sh
SPECIFY_FEATURE_DIRECTORY="$PWD/specs/010-navigation-accessibilite" SPECIFY_FEATURE_NO_PERSIST=1 bash .specify/scripts/bash/check-prerequisites.sh --json --require-spec --require-tasks --include-tasks
```

Les éventuelles recettes manuelles sont décrites dans validation.md ; elles sont
conditionnelles à un accès et une autorisation distincts pour l’environnement cible.
