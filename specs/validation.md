# Valider une installation de test

Exécuter `npm run test:speckit` pour vérifier la traçabilité, puis `npm run verify` pour contrôler les implémentations sur des données fictives. Les chemins de preuve détaillés restent dans chaque dossier de spécification.

Les tests couvrent notamment les interruptions de l’import, les limites de session, la récupération après une reconnexion, les parcours historiques et les réponses aux pages absentes. Une vérification Work doit utiliser un connecteur et un dossier de test dédiés. Contrôler les reçus de transfert, le rejeu sans doublon et la séparation réception/publication. Préparer un changement fictif et un passage inchangé pour vérifier les sorties attendues et les notifications sur l’appareil visé.

Consigner les scénarios exercés et les limites observées. Les contrôles Chromium et Miniflare documentent le comportement local. Les services tiers, les appareils et l’hébergement requièrent une recette sur l’environnement correspondant.
