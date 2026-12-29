# Cahier de corpus

Cahier de corpus est un carnet de recherche privé. Il permet de lire et de rechercher des documents, de conserver leurs originaux et leurs versions, et de suivre les publications dans un journal. Le dépôt contient le logiciel et un corpus de démonstration fictif. Chaque installation conserve ses documents, comptes et clés dans son propre environnement.

[Essayer la démo en ligne](https://demo.antoinegreuzard.fr/corpus) pour consulter le corpus fictif en lecture seule.

## Essayer en local

Utiliser la version de Node indiquée dans [`.node-version`](.node-version), puis lancer :

```sh
npm ci
npm run dev:corpus
```

Ouvrir [le corpus de démonstration](http://127.0.0.1:3000/corpus). Le superviseur démarre Next.js et un Worker simulé par Miniflare, puis importe les fichiers de démonstration dans le stockage local. Les formats de démonstration comprennent Markdown, PDF, HTML, ZIP, CSV, JSON, Python et DOCX. La commande fonctionne sans compte Cloudflare, Vercel ou Work et sans identifiants de production.

Dans `.local/dev-corpus/access.json`, copier `reader` pour la consultation ou `admin` pour l’administration, puis coller la valeur dans « Clé d’accès ». Le fichier et l’état du corpus dans `.local/dev-corpus/state` persistent entre les démarrages. `Ctrl+C` arrête les deux processus. Pour démarrer une seconde instance, choisir un dossier vide avec `CAHIER_DEV_CORPUS_DIR` et des ports libres avec `PORT` et `API_PORT`.

## Fonctionnement

L’interface Next.js utilise l’App Router, React, TypeScript et SCSS. Les métadonnées et les états de session sont rendus côté serveur à chaque requête. Le backend conserve les versions, les sessions, l’index de recherche et les publications dans la base choisie. Les relais `/api/*` permettent au navigateur de lire et de télécharger les fichiers depuis le backend.

Les lecteurs prennent en charge le texte et plusieurs formats structurés. Les images et PDF sont consultables, les atlas HTML sont isolés dans une iframe et les originaux peuvent être téléchargés. La recherche couvre les noms, chemins et textes indexables. Les PDF et images ne font pas l’objet d’un OCR. [Spécification de lecture et de recherche](specs/001-lecture-recherche/spec.md)

Les connexions par clé ouvrent des sessions de huit heures. Les profils historiques Node et Cloudflare acceptent également les comptes OAuth. L’administration peut déléguer des accès en consultation et les révoquer. La publication rend les nouvelles versions accessibles aux lecteurs autorisés. [Spécification des comptes](specs/006-connexion-comptes/spec.md) · [Spécification des sessions](specs/007-sessions-privees/spec.md)

Le connecteur MCP reçoit le corpus depuis ChatGPT Work ou depuis Claude, dans le profil Cloudflare historique. Les nouvelles installations peuvent synchroniser un dossier, Google Drive, OneDrive ou Amazon S3. Les transferts reprennent les fichiers déjà vérifiés et la publication s’effectue après validation du lot. [Transfert du corpus](specs/002-corpus-complet/spec.md) · [Connexion Work/MCP](specs/003-connecteur-work/spec.md)

## Développer et vérifier

`npm run dev` démarre le backend Node et Next.js pour les notes et documents locaux. `npm run dev:corpus` utilise le Worker simulé, qui fournit aussi le stockage et la recherche du corpus.

La suite complète requiert Python 3 et Chromium :

```sh
npm ci
npx playwright install --with-deps chromium
npm run verify
```

`CHROMIUM_PATH` permet de choisir un Chromium déjà installé. `npm run verify:code` lance la même suite sans l’analyse des dépendances. La suite complète couvre cette analyse, les types, le lint, le formatage, les backends Node et Cloudflare local, les parcours navigateur et la couverture. [Méthode de couverture](docs/coverage.md) · [Catalogue des spécifications](specs/README.md) · [Guide Spec Kit](docs/spec-kit.md)

`npm run test:portable-matrix` utilise Docker pour vérifier les profils Node, Cloudflare et Vercel sur les trois moteurs avec les quatre sources. [Recette de portabilité](specs/013-portabilite-corpus/validation.md)

## Héberger une instance privée

`docker compose up -d --build` démarre le mode Notes et Documents avec un volume persistant. Pour une nouvelle instance avec synchronisation du corpus, les profils Node, Cloudflare et Vercel proposent SQLite, PostgreSQL et MariaDB. L’interface peut utiliser une API HTTPS hébergée séparément. Derrière un proxy HTTPS, configurer l’origine publique et les cookies sécurisés. [Configuration de l’hébergement](docs/hosting.md) · [Stockage R2](docs/corpus-r2-rollout.md)

Pour mettre à jour une installation existante et retrouver sa configuration et ses données, suivre la [migration](docs/migration-installation.md).

L’export des notes et documents historiques ne couvre pas l’intégralité du corpus. Conserver les originaux, les manifestes et les sauvegardes de l’instance dans un stockage privé et vérifier leur restauration sur une installation isolée.

## Contribuer et signaler un problème

Utiliser des données fictives dans les issues, les pull requests, les captures et les tests. Pour signaler une vulnérabilité ou une fuite, utiliser le canal privé indiqué dans la politique de sécurité. [Guide de contribution](CONTRIBUTING.md) · [Politique de sécurité](SECURITY.md)

Les points de contrôle de mise en visibilité du dépôt sont décrits dans le [guide de publication](docs/publication.md).
