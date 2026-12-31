# Couverture des tests

La couverture indique le code exécuté par les tests, pas l’absence de bugs ni une garantie de sécurité. Un parcours exécuté ne prouve pas que toutes ses sorties ont été vérifiées.

## Exécution

```sh
npm ci
npx playwright install --with-deps chromium
npm run coverage:full
# Ou avec le navigateur installé dans l’environnement :
CHROMIUM_PATH=/usr/bin/chromium npm run coverage:full
```

Cette commande reconstruit l’application pour les tests, exécute les suites Node, Worker, Chromium sur les deux backends et livraison, puis produit `coverage/report/summary.md` et `summary.json`. Les sous-dossiers `v8` et `worker` contiennent les rapports HTML détaillés, JSON et LCOV. Ouvrir leurs fichiers `index.html` pour consulter les lignes et branches non parcourues.

`npm run verify` conserve toute la chaîne de vérification existante, puis exécute cette collecte complète. Le backend Node conserve ses seuils natifs : **95 % de lignes, 85 % de branches et 95 % de fonctions** sur les modules chargés de `server/**` et `worker/storage.ts`. Ces seuils historiques ne représentent pas la couverture de toute l’application.

Sur macOS, les tests d’import réservés à Linux sont ignorés : la mesure est plus basse que sur la CI et proche du seuil des fonctions. Si un seuil n’est pas atteint sans test en échec, lancer séparément les scripts suivants de `verify:code` et se fier au résultat de la CI. Ne pas baisser les seuils.

Sur GitHub Actions, le tableau est ajouté au résumé du job. Aucun rapport n’est joint à l’exécution : lancer `npm run coverage:full` en local pour consulter les détails. Les rapports contiennent le code source du dépôt : les conserver avec les mêmes droits d’accès que celui-ci.

## Périmètre et méthode

| Périmètre            | Sources                                          | Mesure                                                               |
| -------------------- | ------------------------------------------------ | -------------------------------------------------------------------- |
| Interface            | `src/**`                                         | V8, exécutions React côté serveur et Chromium                        |
| Next.js              | `app/**`, `lib/**`, `proxy.ts`, `next.config.ts` | V8, serveur Next et navigateur                                       |
| Backend Node         | `server/**`                                      | V8, suites Node et parcours navigateur                               |
| Modules partagés     | `shared/**`                                      | V8, Node, Next et navigateur                                         |
| Scripts et livraison | `scripts/**`                                     | V8, suites de livraison et processus de test                         |
| Worker Cloudflare    | `worker/**`, dont `worker/portable.ts`           | Istanbul, suites Miniflare et parcours Chromium sur Cloudflare local |

L’inventaire inclut tous les fichiers JavaScript, TypeScript et TSX de ces répertoires, même jamais chargés par un test. Les cartes de sources ramènent les mesures aux fichiers d’origine. Les fichiers contenant uniquement des types n’ajoutent pas de lignes exécutables. Les dépendances, déclarations générées, tests, outils de collecte, styles et utilitaires Python sont hors de cette mesure JavaScript. Les rapports ne prétendent donc pas mesurer le CSS ou Python.

Les résultats V8 et Istanbul restent séparés : les deux moteurs n’identifient pas exactement les mêmes branches. Le tableau reprend les mesures natives du rapport HTML et du JSON V8 (`coverage-report.json`), pondérées par les totaux exécutables. L’export compatible Istanbul (`coverage-final.json` et LCOV) compte les débuts d’instructions pour les lignes ; il peut donc afficher un autre pourcentage de lignes pour un même fichier. Il sert aux outils qui attendent ce format, pas au calcul du tableau V8.

Les différents processus V8 sont fusionnés par source, pas additionnés comme autant de fichiers. Un même scénario Chromium exécuté sur Node puis Cloudflare compte comme deux exécutions, pas deux scénarios distincts. La validation navigateur porte sur Chromium, pas Safari ni un iPhone réel.

La transformation des fichiers TS/TSX jamais exécutés et des modules Worker instrumentés utilise esbuild 0.28.2, avec une cible ES2022, des modules ESM et la transformation JSX automatique. Les cartes de sources conservent le chemin absolu et le texte original ; l’élimination des fonctions inutilisées est désactivée. Cette étape ne dépend plus de l’API TypeScript 6. La vérification des types reste assurée séparément par TypeScript 7. Un changement de transformateur peut modifier les totaux de branches et de fonctions générées : comparer les rapports avec cette réserve, sans interpréter une variation comme un gain de tests.

Les tests du rapport vérifient notamment qu’un fichier TypeScript ou TSX jamais exécuté apparaît à zéro. La génération échoue si un collecteur manque, si l’inventaire est incomplet ou si les modules témoins du navigateur, du serveur Next, du proxy, du backend Node ou de l’un des deux Workers n’ont aucune fonction exécutée. Les pourcentages des nouveaux périmètres sont des mesures observées ; aucun seuil arbitraire n’est ajouté avant d’avoir établi leur référence.

## Isolation

La collecte utilise exclusivement des données fictives et des clés temporaires. La commande retire les jetons et secrets hérités de l’environnement avant de lancer les tests. Aucun accès au corpus de production ni appel de déploiement n’est nécessaire.

Les cartes de sources Next sont activées seulement avec `CAHIER_COVERAGE=true` ; cette option est refusée sur Vercel. Les scripts de compilation ne sont pas comptés comme exécution des composants qu’ils compilent. Playwright termine les serveurs avec `SIGTERM` pour permettre l’écriture des mesures et la fermeture de Miniflare.

Les Workers instrumentés sont construits à partir des sources de test dans `.local/coverage-src/`. Le bundle historique est généré dans `.local/coverage-worker/` et les bundles du Worker portable sont compilés dans les répertoires temporaires de ses tests. Les compteurs des deux Workers sont récupérés par leurs inspecteurs locaux. `.local/worker-bundle/index.js` est le seul bundle envoyé aux aperçus et la construction vérifie qu’il ne contient pas les compteurs d’instrumentation. Les suites Miniflare sont aussi exécutées avec les Workers sans instrumentation.
