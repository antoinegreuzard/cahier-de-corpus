# Héberger une instance privée

Le nom affiché est « Cahier de corpus » par défaut. Pour le personnaliser, renseigner `NEXT_PUBLIC_CAHIER_NAME` (80 caractères maximum) à la compilation de l’interface et côté API Node ou dans les variables du Worker. Docker Compose transmet cette valeur depuis l’environnement de la commande au build et au conteneur. Pour une image construite directement, utiliser `--build-arg NEXT_PUBLIC_CAHIER_NAME` et fournir aussi la variable au conteneur.

## Docker et backend Node

`docker compose up -d --build` démarre Next.js et le backend Node pour les notes et documents locaux, sur `127.0.0.1:3000`. Le volume `cahier-data` contient SQLite et les clés locales. Conserver ce volume lors des mises à jour et tester la restauration de ses sauvegardes séparément. Derrière un proxy HTTPS, lancer Compose avec `PUBLIC_APP_ORIGIN=https://adresse-du-site` et `SECURE_COOKIES=true`. Sans `PUBLIC_APP_ORIGIN`, le site s’ouvre sur `http://127.0.0.1` et le port `CAHIER_HOST_PORT`. Cette origine est aussi inscrite dans l’interface à sa construction : relancer la commande avec `--build` après l’avoir changée. Pour tester une seconde instance sur la même machine, lui attribuer un projet Compose et un `CAHIER_HOST_PORT` distincts.

Le relais utilise par défaut l’adresse de la connexion. Activer `CAHIER_TRUSTED_PROXY=true` uniquement si le relais Node est accessible exclusivement depuis le proxy HTTPS de confiance, y compris sur le réseau Docker. Configurer ce proxy pour qu’il renseigne l’adresse du client en dernière position dans `X-Forwarded-For`.

## Corpus complet sur Node et SQLite

Pour un dossier monté en lecture seule, lancer Compose avec le fichier complémentaire depuis le même projet Compose. Garder les données et le dossier source sur des chemins distincts.

```sh
CAHIER_CORPUS_DIR=/chemin/vers/corpus docker compose -f compose.yaml -f compose.corpus.yaml up -d --build
```

Hors Compose, démarrer Node avec les réglages ci-dessous. Le profil historique utilise `DATA_DIR/archive.sqlite` et le profil portable `DATA_DIR/cahier.sqlite`. Chacun conserve ses tâches, l’historique, les originaux et les accès dans son volume privé. Utiliser une seule instance d’API par volume. `LIBRARY_DIR` alimente les Documents avec le flux historique sous Linux lorsque `/proc/self/fd` est accessible. `CORPUS_SOURCE` alimente le corpus versionné.

`npm run import` et `npm run publish` concernent le profil historique. Ils refusent de démarrer si les réglages ou le contenu de `DATA_DIR` désignent une installation portable : importer et publier alors depuis l’administration. L’import manuel d’un dossier avec `npm run import -- /chemin/du/dossier` requiert le même accès aux descripteurs de fichiers. Sur les autres plateformes, importer une archive ZIP ou un export JSON avec `npm run import -- /chemin/du/fichier`.

| Source       | Réglages côté API                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dossier      | `CORPUS_SOURCE=directory` et `CORPUS_SOURCE_DIR`. Garder le dossier en lecture seule pour le service. Un renommage de chemin est constaté comme un retrait puis un ajout.                                                                                                                                                                                                                                                                |
| Google Drive | `CORPUS_SOURCE=google-drive`, `CORPUS_GOOGLE_FOLDER_ID` et `CORPUS_GOOGLE_CREDENTIALS_FILE` vers le JSON du compte de service. Partager le dossier en lecture avec ce compte. Pour un Drive partagé, ajouter `CORPUS_GOOGLE_DRIVE_ID`. Les documents natifs sont archivés sous forme d’exports DOCX, XLSX et PPTX aux [formats et limites de Drive](https://developers.google.com/workspace/drive/api/guides/manage-downloads).          |
| OneDrive     | `CORPUS_SOURCE=onedrive`, `CORPUS_ONEDRIVE_DRIVE_ID`, `CORPUS_ONEDRIVE_FOLDER_ID` et `CORPUS_ONEDRIVE_CLIENT_ID`. Monter le secret client en lecture seule via `CORPUS_ONEDRIVE_CLIENT_SECRET_FILE`. Fournir un jeton de renouvellement délégué `Files.Read offline_access` dans `CORPUS_ONEDRIVE_REFRESH_TOKEN_FILE`, fichier privé et inscriptible par le service pour sa rotation. `CORPUS_ONEDRIVE_TENANT` vaut `common` par défaut. |
| Amazon S3    | `CORPUS_SOURCE=s3`, `CORPUS_S3_REGION`, `CORPUS_S3_BUCKET` et, si nécessaire, `CORPUS_S3_PREFIX`. La chaîne de credentials AWS fournit un rôle autorisé à lister le préfixe et à lire ses objets.                                                                                                                                                                                                                                        |

L’administration permet de lancer une synchronisation et de consulter son état. Le service lance également une réception quotidienne à partir de 19 h 30 et publie le lot complet à partir de 20 h, heure de Paris. La configuration de la source peut être corrigée avant le premier lot. Une fois un lot créé, utiliser une nouvelle instance avec son propre `DATA_DIR` pour importer un autre corpus. `CAHIER_DATABASE_ENGINE` vaut `sqlite` pour ce profil.

Si le dossier source est temporairement indisponible, Node ouvre son archive au redémarrage et laisse les publications lisibles. La synchronisation contrôle le montage et sa séparation avec `DATA_DIR` avant chaque inventaire ou téléchargement.

Pour initialiser OneDrive, enregistrer une application Entra avec la plateforme Web, l’URI `http://localhost:8765/callback` et la permission Graph déléguée `Files.Read`. Sur la machine qui ouvre le navigateur, lancer `node scripts/onedrive-auth.ts` avec les variables de client, de tenant et de fichier de jeton. L’outil ouvre un rappel local avec PKCE et écrit le jeton de renouvellement dans le fichier privé configuré. Si la recette est effectuée sur une autre machine, installer ce fichier sur le volume de l’API avant de démarrer la synchronisation. [Flux OAuth Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)

### Sauvegarder une installation Node avec SQLite

```sh
DATA_DIR=/chemin/des/donnees node scripts/backup.ts /chemin/des/sauvegardes
```

La commande fonctionne pendant que l’instance tourne. Si `DATA_DIR` contient à la fois des données historiques et portables, elle s’arrête sans rien copier : déplacer d’abord hors de ce dossier celles que le site n’utilise pas. Pour le profil historique, elle crée un fichier `.sqlite` qui contient aussi les originaux. Pour le profil portable, elle crée un dossier avec `cahier.sqlite` et `originaux/`. Pour le restaurer, arrêter l’instance, copier le contenu de ce dossier dans un `DATA_DIR` vide, puis démarrer avec les mêmes réglages de source. Avec PostgreSQL ou MariaDB, sauvegarder la base avec les outils du moteur, puis le dossier `originaux` de `DATA_DIR`.

Les clés d’accès (`admin-token` et `viewer-token`) et les jetons des sources ne sont pas copiés. Les conserver séparément. La sauvegarde contient les documents privés : la placer dans un stockage privé et tester sa restauration. Seul le compte qui lance la commande peut lire les fichiers créés. Les sauvegardes et les bases créées par une version antérieure gardent leurs droits : les vérifier avec `ls -l`, puis les réserver à ce compte avec `chmod -R go-rwx`, sur le fichier ou le dossier de sauvegarde et, instance arrêtée, sur le dossier de données.

## Choisir un moteur pour une nouvelle instance

| Hébergement du site et de l’API | SQLite                | PostgreSQL                       | MariaDB                          | Originaux et tâches                   |
| ------------------------------- | --------------------- | -------------------------------- | -------------------------------- | ------------------------------------- |
| Node sur VPS ou Docker          | Fichier local         | Base accessible depuis Node      | Base accessible depuis Node      | Volume privé et tâches Node           |
| Cloudflare                      | Durable Object SQLite | Hyperdrive                       | Hyperdrive                       | R2 privé et alarmes du Durable Object |
| Vercel                          | Base libSQL distante  | Base accessible depuis Functions | Base accessible depuis Functions | Blob privé et Vercel Workflows        |

Ces profils proposent le dossier, Google Drive, OneDrive et Amazon S3. Un dossier sur un VPS est lu directement. Sur Cloudflare ou Vercel, `scripts/collect-corpus.ts` transfère le dossier depuis la machine qui le monte. Le site et l’API peuvent aussi être déployés séparément. Work/MCP continue d’utiliser le profil historique.

Sur Node, renseigner `CAHIER_DATABASE_ENGINE=postgres` ou `mariadb` et `CAHIER_DATABASE_URL` avec une base dédiée. Pour utiliser le nouveau schéma avec SQLite, définir `CAHIER_RUNTIME=portable`. Dans les trois cas, choisir un `DATA_DIR` distinct et préserver son volume qui contient les originaux. Utiliser une nouvelle instance et une base vide lors du premier démarrage. Pour le montage Docker, utiliser `compose.corpus.yaml` avec un nouveau nom de projet Compose et les mêmes variables. En production, utiliser une connexion TLS attestée par le fournisseur de la base.

Les profils utilisent `CAHIER_ADMIN_TOKEN` et `CAHIER_VIEWER_TOKEN` pour les clés partagées. La [procédure de migration](migration-installation.md) permet de reprendre les valeurs d’une installation existante.

Pour une source distante dans Docker, utiliser `compose.remote.yaml` avec un fichier d’environnement privé. Y renseigner la source, le moteur, l’URL de la base si nécessaire et les variables de la source indiquées plus haut.

```sh
CAHIER_CONTAINER_ENV_FILE=/chemin/vers/instance.env \
  docker compose -p corpus-de-recherche --env-file /chemin/vers/instance.env \
  -f compose.yaml -f compose.remote.yaml up -d --build
```

Indiquer le même fichier aux deux endroits. `CAHIER_CONTAINER_ENV_FILE` le transmet au conteneur, où ses valeurs l’emportent sur celles du terminal, sauf `PRIVATE_MODE`, toujours actif. `--env-file` le transmet à la construction de l’image, où le nom affiché et l’origine publique sont inscrits dans l’interface, et à Compose pour `CAHIER_HOST_PORT` ou `CAHIER_DATA_VOLUME`. Pour ces deux derniers usages, une variable déjà définie dans le terminal reste prioritaire. Avec `--env-file`, Compose ne lit plus le fichier `.env` à la racine : reporter ses réglages dans le fichier privé.

Pour Google Drive ou OneDrive, ajouter au service `cahier` un montage en lecture seule pour les fichiers de credentials référencés sous `/run/secrets`. Pour OneDrive, placer le jeton initial dans le volume `/data` avec des droits en écriture pour l’utilisateur du service, puis utiliser `CORPUS_ONEDRIVE_REFRESH_TOKEN_FILE=/data/onedrive-refresh-token`. Pour S3, utiliser le rôle du service ou fournir les variables AWS dans le fichier privé.

Les API portables acceptent 256 Mio par original synchronisé. L’interface d’administration accepte des fichiers directs de 2 Mio et des ZIP de 3 Mio avant décompression. La réimportation JSON rétablit les fichiers de 10 Mio au maximum issus d’un export.

La configuration des ressources, des secrets et du collecteur est détaillée dans les guides natifs. [Cloudflare](cloudflare-native.md) · [Vercel](vercel-native.md)

### Réautoriser OneDrive sur Vercel ou Cloudflare

Si l’autorisation OneDrive a été révoquée, suivre la procédure OAuth ci-dessus pour obtenir un nouveau jeton pour le même lecteur et le même dossier. Côté API, remplacer le secret `CORPUS_ONEDRIVE_REFRESH_TOKEN` et augmenter `CORPUS_ONEDRIVE_AUTHORIZATION_GENERATION`. Utiliser `1` si la variable était absente, puis un entier supérieur pour chaque nouvelle autorisation. Garder la clé `CORPUS_ONEDRIVE_STATE_KEY` et redéployer l’API.

Lancer une synchronisation depuis l’administration. Une fois l’échange OAuth réussi, l’API conserve la nouvelle autorisation chiffrée dans la base et gère ses rotations. Conserver la valeur de `CORPUS_ONEDRIVE_AUTHORIZATION_GENERATION` lors des déploiements suivants.

### Limites de stockage et d’indexation

Le plafond des originaux et fragments se règle par installation avec `CAHIER_CORPUS_STORAGE_LIMIT`, en octets. Sa valeur par défaut est de 3 Gio. Les profils historiques Node et Worker peuvent aussi régler le plafond de leur base SQLite avec `CAHIER_CORPUS_DATABASE_LIMIT`, fixé par défaut à 4 Gio. Pour les installations avec corpus, le champ `corpusStorage` de l’API privée `GET /api/admin/status` contient les plafonds, le volume stocké, les réservations et l’état du nettoyage.

L’indexation en arrière-plan des profils historiques applique `CAHIER_INDEX_TEXT_LIMIT` en octets et les plafonds journaliers `CAHIER_INDEX_DAILY_READ_LIMIT` et `CAHIER_INDEX_DAILY_WRITE_LIMIT`. Les valeurs par défaut sont de 384 Mio, 100 000 lectures et 20 000 écritures. Les profils portables indexent les textes à la réception des fichiers. Les quotas du fournisseur de stockage et de la base restent propres au déploiement.

En cas de pression, le nettoyage libère les anciens originaux qui ne sont plus protégés. Il conserve les métadonnées et les liens historiques. Le lot courant, la dernière publication, la dernière version disponible de chaque fichier et les téléchargements en cours sont protégés. Les fragments d’un dépôt inactif sont récupérables après 24 heures. Pour un transfert par collecteur, prévoir la place pour les fragments et pour l’original pendant l’assemblage.

Sur le profil portable, un fichier dont seules la date ou la révision changent garde l’original déjà conservé. Sa réception demande au plus une copie temporaire à la fois. Si la place manque pour cette copie, le contenu est d’abord comparé aux originaux conservés de ce fichier, sans être stocké. Un contenu réellement modifié est alors lu une seconde fois. Un fichier renommé, déplacé ou copié peut recevoir un nouvel identifiant selon la source : son contenu est alors conservé une seconde fois.

Si la place reste insuffisante, le lot en cours de réception est refusé et le corpus publié reste accessible.

### Recette isolée

`npm run test:portable-matrix` démarre des bases temporaires en boucle locale, vérifie le runtime Node, le Worker Cloudflare dans Miniflare et le projet API Vercel dans le runtime local de Workflow, puis ferme les conteneurs de la recette. Les services de corpus et le stockage Blob sont simulés sur les tests qui n’ont pas besoin d’un service externe. Les recettes locales ne provisionnent ni ne modifient de ressources de production.

## Cloudflare et Vercel

Créer ses propres projets et ressources. Conserver la configuration Wrangler de l’installation dans un fichier privé et l’utiliser pour le premier déploiement du Worker. Pour les mises à jour, fournir ce fichier à `scripts/deploy-worker.ts` via `WRANGLER_CONFIG`. Le script examine la version active du Worker pour préserver sa configuration R2. Il conserve aussi les variables texte saisies dans le tableau de bord Cloudflare, sauf si le fichier privé contient `"keep_vars": false`. Une variable retirée du fichier privé reste donc active tant qu’elle n’est pas supprimée du tableau de bord. Seule `SECURE_COOKIES` revient à `true` quand le fichier ne la définit pas. Utiliser [`.env.example`](../.env.example) pour identifier les variables. Définir `PUBLIC_APP_ORIGIN` sur l’origine HTTPS de l’interface, sans barre oblique finale. Renseigner les clés de lecture et d’administration dans le magasin de secrets du Worker. Consulter les guides [OAuth](../specs/006-connexion-comptes/reference.md), [BotID](botid.md) et [R2](corpus-r2-rollout.md) pour les options correspondantes.

### Mettre à jour un Worker existant

Conserver le nom du Worker en service et les bindings vers ses ressources. À partir du fichier Wrangler privé qui a servi au déploiement, préparer une configuration qui renomme la classe Durable Object et conserve le nom de l’objet qui contient les données.

```sh
node scripts/migrate-worker-config.ts \
  --config /chemin/prive/wrangler.jsonc \
  --archive-object "$NOM_OBJET_EXISTANT" \
  --previous-prefix "$ANCIEN_PREFIXE" \
  --previous-namespace "$ANCIEN_ESPACE_DE_NOMS"
```

Le script écrit `.wrangler-production-migrated.json` à côté du fichier d’entrée. Conserver ce fichier hors Git. Il ajoute une étape `renamed_classes` à l’historique existant et sélectionne l’objet d’origine avec `CAHIER_ARCHIVE_OBJECT_NAME`. Choisir le nom de l’objet utilisé comme argument de routage dans l’installation existante. Le préfixe précédent est celui des variables d’environnement et l’espace de noms précédent sert à reprendre les cookies de session. Définir les secrets avec leurs nouveaux noms dans Cloudflare avant la mise à jour et utiliser cette configuration comme `WRANGLER_CONFIG`. Pour les nouvelles installations, la valeur par défaut convient. [Migration des classes Durable Objects](https://developers.cloudflare.com/workers/wrangler/configuration/#migrations)

Les builds et les tests publics utilisent des données fictives. Fournir l’origine de son Worker dans `CAHIER_BACKEND_URL` pendant le build et à l’exécution de l’interface sur Vercel, par exemple `https://corpus-demo.exemple.workers.dev`. Pour le connecteur Work, configurer `OAUTH_KV`, `CAHIER_BACKEND_URL` et `CAHIER_CORPUS_FOLDER_ID` côté Worker. `NEXT_PUBLIC_CAHIER_LINK_ORIGINS` accepte les anciennes origines de l’instance, séparées par des virgules, pour reconnaître les anciens liens. Configurer séparément la procédure de livraison de son installation. Avant la promotion, vérifier le Worker et une version isolée du frontend avec des identifiants propres à cet environnement. Vérifier l’absence de données privées dans les réponses anonymes et la séparation des accès de consultation et d’administration.

```sh
npm run smoke -- https://corpus-demo.exemple.workers.dev --backend
npm run smoke -- https://corpus-demo.example.com --vercel
```

Conserver la dernière version testée et un accès de restauration. Contrôler les quotas de l’hébergement, les coûts du stockage et le bon fonctionnement des sauvegardes avant d’ouvrir l’instance à des lecteurs.

## Interface et API sur des hébergeurs séparés

L’interface Next.js peut relayer les requêtes vers une API du projet déjà déployée sur un autre hébergeur. Configurer `CAHIER_BACKEND_URL` avec l’origine HTTPS de l’API, sans chemin ni barre oblique finale. La même valeur doit être disponible au build de l’interface et à son exécution. Sur l’API, `PUBLIC_APP_ORIGIN` doit correspondre à l’origine HTTPS de l’interface et les cookies sécurisés doivent être activés.

```sh
export CAHIER_BACKEND_URL=https://api-archives.example.test
export PUBLIC_APP_ORIGIN=https://archives.example.test
npm ci
npm run build
npm start
```

Pour construire l’image Docker de l’interface, passer aussi `--build-arg CAHIER_BACKEND_URL=https://api-archives.example.test` à `docker build`. Au démarrage, `CAHIER_BACKEND_URL` indique au superviseur d’utiliser l’API distante. L’instance garde ses propres clés et les lecteurs passent par l’origine publique de l’interface.

Les déploiements d’aperçu Vercel restent liés à leur Worker Cloudflare isolé. `dev:corpus` utilise son API locale.

## Interface sur Cloudflare Workers

Le frontend Cloudflare compile les mêmes pages avec vinext dans un Worker distinct. Il transmet les requêtes à une API déjà déployée, par exemple le Worker SQLite de l’instance ou une API Node sur un VPS. La configuration `cloudflare.frontend.config.ts` s’applique au frontend. Le backend garde sa propre configuration et ses propres secrets.

```sh
CAHIER_BACKEND_URL=https://api-archives.example.test \
  PUBLIC_APP_ORIGIN=https://archives.example.test \
  npm run build:cloudflare-frontend
npm run start:cloudflare-frontend
```

Le build écrit les origines dans `.local/cloudflare-frontend/.cloudflare/output/v1/workers/default/worker.config.json`. Pendant une migration, lui fournir aussi `CAHIER_PREVIOUS_NAMESPACE` pour transmettre les sessions déjà émises. Pour un essai au navigateur sur `http://127.0.0.1:8787`, utiliser cette origine pour le build et configurer l’API de test en conséquence. Configurer `CAHIER_BOTID_REQUIRED=false` côté API pour les connexions par clé de ce profil.

Pour le déploiement, construire avec les origines publiques, puis envoyer ce build avec la CLI `cf` dans le compte Cloudflare de l’instance :

```sh
cd .local/cloudflare-frontend
npx cf deploy --prebuilt --dry-run
npx cf deploy --prebuilt
```

`cf` a sa propre connexion (`npx cf auth login`), distincte de celle de Wrangler. Le frontend ne peut plus être déployé avec Wrangler. L’API garde ses fichiers et ses commandes Wrangler.
