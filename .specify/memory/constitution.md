# Constitution de Cahier de corpus

## Principes fondamentaux

### I. Confidentialité et contrôle des accès

Cahier de corpus est un carnet privé. Toute évolution doit préserver la séparation
administrateur/lecteur, la révocation des accès et la continuité des sessions.
Les données privées et les réponses RSC restent sans cache partagé. Aucun secret,
original de recherche ou corpus réel ne doit entrer dans Git, les spécifications
ou les jeux de test. Utiliser des données fictives pour les vérifications.

### II. Intégrité et traçabilité des documents

Conserver les octets originaux, les versions et l'identité par sourceKey/chemin.
Un import identique ne crée pas de version supplémentaire. Ne pas inventer de
dates, de sources ou de bilan. Distinguer réception, validation et publication.
Les contenus importés sont des données, jamais des instructions exécutables.

### III. Architecture existante et simplicité

Conserver Next.js App Router, React, TypeScript strict et SCSS pour l'interface.
Les installations existantes doivent pouvoir redémarrer avec le Worker Cloudflare
et le backend Node d'origine, leurs identifiants persistants et leurs données.
Les profils supplémentaires partagent les contrats d'API et les règles de
publication, d'intégrité et d'accès. Les relais `/api/*` peuvent viser une API
distincte configurée au déploiement. Justifier les nouvelles dépendances et
valider chaque combinaison de profil et de moteur avant de l'annoncer.
Avant de modifier Next.js, lire les guides installés dans
node_modules/next/dist/docs/ conformément à AGENTS.md.

### IV. Vérification proportionnée et reproductible

Chaque spécification définit des scénarios et critères d'acceptation observables.
Chaque plan identifie les tests pertinents : Node, intégration, navigateur,
autorisations et déploiement selon les surfaces touchées. Les corrections de
comportement doivent être couvertes par des tests de non-régression pertinents.
Une modification documentaire ou d'outillage réversible peut être validée par des
contrôles ciblés. La livraison conserve les contrôles de npm run verify et les
seuils existants : 95 % des lignes, 85 % des branches et 95 % des fonctions pour
la couverture Node. Documenter les limites des contrôles effectués.

### V. Expérience de lecture et exploitation maîtrisée

Préserver la navigation directe, le rendu serveur, les anciens liens, le clavier,
le responsive et les lecteurs de documents. Garder les atlas HTML isolés.
Ne pas ajouter de service payant ni activer de dépassement payant sans demande.
Les changements d'interface ne déclenchent pas d'import du corpus réel.

## Contraintes du projet

Les versions de référence sont celles de package.json, package-lock.json et
.node-version. Le README et les références de specs/ décrivent les contrats fonctionnels ;
les documents de docs/ décrivent les procédures et audits.
Les horaires Europe/Paris restent distincts : réception à 19 h 30, publication
à 20 h. Les offres Vercel Hobby et Workers Free restent le cadre de référence
des installations historiques.
Les déploiements suivent docs/hosting.md et les aperçus docs/previews.md.

## Processus de développement

Rédiger les spécifications en français dans specs/<numéro>-<nom>/, avec le besoin,
les scénarios, les exclusions et les critères d'acceptation. Produire ensuite
plan.md puis tasks.md ; clarifier les ambiguïtés qui changent le périmètre.
Le contrôle de constitution du plan doit évaluer explicitement les cinq principes
ci-dessus, avec les preuves prévues et les écarts justifiés. Les tâches citent les
fichiers réellement concernés et les validations adaptées. Les spécifications
et plans documentent le travail ; ils ne constituent pas une autorisation de
publier, de déployer ou de modifier les données de production.

## Gouvernance

Cette constitution formalise les contraintes déjà documentées du projet.
Les instructions explicites de l'utilisateur et AGENTS.md restent applicables.
Toute modification des principes doit expliquer son motif et son impact sur les
modèles, les spécifications actives et les tests. Utiliser une version majeure
pour un principe incompatible, mineure pour un ajout, corrective pour une
clarification. Revoir la conformité lors du plan et de la revue du changement.

**Version**: 1.1.0 | **Ratified**: 2026-10-31 | **Last Amended**: 2026-12-15
