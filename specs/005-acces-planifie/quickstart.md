# Validation reproductible : Réception planifiée et calendrier de publication

À la racine du dépôt, utiliser Node selon `.node-version` et `npm ci`.
Les tests n’utilisent que des fixtures ; ne pas injecter de secrets de production.
Un seul build/test navigateur à la fois : les suites Playwright partagent `.next`
et les ports 3100/3101/3102. Laisser se terminer tout serveur de test déjà lancé.

```sh
node --test tests/integration/corpus.test.mjs tests/integration/library-sync.test.mjs tests/store.test.mjs tests/unit/schedule.test.mjs
npm run build:test
npm run build:cloud
node --test tests/cloud/content-index.test.mjs tests/cloud/preview.test.mjs tests/cloud/worker.test.mjs
npm run test:speckit
```

Résultat attendu : aucun test en échec, aucune fuite de données privées, respect
des résultats AC cités dans [validation.md](validation.md). Pour la livraison
complète, exécuter `npm run verify`, incluant les seuils de couverture existants.

## Contrôle Spec Kit

```sh
SPECIFY_FEATURE_DIRECTORY="$PWD/specs/005-acces-planifie" SPECIFY_FEATURE_NO_PERSIST=1 bash .specify/scripts/bash/check-prerequisites.sh --json --require-spec --require-tasks --include-tasks
```

Les éventuelles recettes manuelles sont décrites dans validation.md ; elles sont
conditionnelles à un accès et une autorisation distincts pour l’environnement cible.

## Recette des messages et du canal Push

1. Relever les réglages ChatGPT et macOS avant l'essai : autorisation de l'app,
   affichage dans le Centre de notifications et blocage éventuel pendant le
   partage d'écran. Un canal désactivé invalide un contrôle négatif. Toute
   modification temporaire du partage d'écran doit être autorisée puis restaurée.
2. Utiliser un contrôle Work ponctuel clairement nommé comme test, sans accès ni
   écriture au corpus. Tester séparément un résultat fictif `notify=true` et un
   échec fictif ; le texte doit commencer par « TEST », décrire la simulation et
   préciser qu'aucun document réel n'a changé. Vérifier la réception de chaque
   Push sur l'appareil, pas seulement la présence d'une réponse dans Work.
3. Conserver ces notifications comme témoins. Lancer la tâche de synchronisation
   existante sans changer les documents. Observer le nouveau passage jusqu'à sa
   fin : aucun commentaire de démarrage/progression rédigé, aucun message final
   si le résultat courant est inchangé et sans incident/nettoyage, aucun nouveau
   Push lié à ce passage. Les intitulés automatiques des outils restent permis.
4. Relire l'état serveur et consigner les observations, leurs heures, les témoins
   et leurs limites. Un incident récupéré invalide le cas sans incident, sans
   invalider la synchronisation. Un témoin fictif prouve le transport, pas un
   changement du corpus réel ; le contrat `notify` reste couvert séparément par
   les tests d'intégration et les reçus disponibles.
5. Ne laisser aucune récurrence de test active. Ne cocher T009 que si témoins
   positifs et contrôle négatif sont observés avec un canal autorisé. Ne cocher
   T014 qu'après observation du passage avec le prompt renforcé.
