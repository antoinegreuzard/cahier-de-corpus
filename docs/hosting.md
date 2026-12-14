# Héberger une instance privée

## Docker et backend Node

`docker compose up -d --build` démarre Next.js et le backend Node pour les notes et documents locaux, sur `127.0.0.1:3000`. Le volume `maria-data` contient SQLite et les clés locales. Conserver ce volume lors des mises à jour et tester la restauration de ses sauvegardes séparément. Derrière un proxy HTTPS, définir l’origine publique de l’instance et activer `SECURE_COOKIES=true`.

## Cloudflare et Vercel

Créer ses propres projets et ressources. Conserver la configuration Wrangler de l’installation dans un fichier privé et l’utiliser pour le premier déploiement du Worker. Pour les mises à jour, fournir ce fichier à `scripts/deploy-worker.ts` via `WRANGLER_CONFIG`. Le script examine la version active du Worker pour préserver sa configuration R2. Utiliser [`.env.example`](../.env.example) pour identifier les variables et définir explicitement `MARIA_BACKEND_URL` sur l’origine de son propre Worker, par exemple `https://maria-demo.exemple.workers.dev`. Définir `PUBLIC_APP_ORIGIN` sur l’origine HTTPS de l’interface, sans barre oblique finale. Renseigner les clés de lecture et d’administration dans le magasin de secrets du Worker. Consulter les guides [OAuth](../specs/006-connexion-comptes/reference.md), [BotID](botid.md) et [R2](corpus-r2-rollout.md) pour les options correspondantes.

Les builds et les tests publics utilisent des données fictives. Configurer `MARIA_BACKEND_URL` pendant le build et à l’exécution sur Vercel. Pour le connecteur Work, configurer `OAUTH_KV`, `MARIA_BACKEND_URL` et `MARIA_CORPUS_FOLDER_ID` côté Worker. `NEXT_PUBLIC_MARIA_LINK_ORIGINS` accepte les anciennes origines de l’instance, séparées par des virgules, pour reconnaître les anciens liens. Configurer séparément la procédure de livraison de son installation. Avant la promotion, vérifier le Worker et une version isolée du frontend avec des identifiants propres à cet environnement. Vérifier l’absence de données privées dans les réponses anonymes et la séparation des accès de consultation et d’administration.

```sh
npm run smoke -- https://maria-demo.exemple.workers.dev --backend
npm run smoke -- https://maria-demo.example.com --vercel
```

Conserver la dernière version testée et un accès de restauration. Contrôler les quotas de l’hébergement, les coûts du stockage et le bon fonctionnement des sauvegardes avant d’ouvrir l’instance à des lecteurs.
