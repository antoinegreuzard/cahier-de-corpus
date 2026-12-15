# Héberger l’API native sur Vercel

Le profil sépare l’interface et l’API dans deux projets Vercel. Pour l’API, sélectionner `deploy/vercel` comme **Root Directory**, inclure les sources hors de ce répertoire et garder la commande de build du workspace. Le projet de l’interface utilise la racine du dépôt. Lui fournir l’origine HTTPS de l’API dans `CAHIER_BACKEND_URL`, au build et à l’exécution. [Monorepos Vercel](https://vercel.com/docs/monorepos)

Dans le projet API, configurer `PUBLIC_APP_ORIGIN` avec l’origine HTTPS de l’interface, puis fournir deux clés distinctes d’au moins 32 caractères dans `CAHIER_ADMIN_TOKEN` et `CAHIER_VIEWER_TOKEN`. Pour une recette isolée, utiliser des projets dédiés avec des données fictives. Les aperçus Vercel historiques restent associés à leur Worker Cloudflare isolé.

Les déploiements Git automatiques sont désactivés dans les deux configurations. Depuis la racine du dépôt, lier les projets avec `vercel link --repo`. Sélectionner le projet API pour sa première publication explicite, puis le projet de l’interface après avoir configuré `CAHIER_BACKEND_URL`. Utiliser `vercel --prod` sur les projets de recette dédiés pour tester aussi le cron. [Lier un monorepo avec la CLI](https://vercel.com/docs/monorepos#add-a-monorepo-through-vercel-cli)

## Données et stockage

- Sélectionner `CAHIER_DATABASE_ENGINE=sqlite`, `postgres` ou `mariadb`. Fournir `CAHIER_DATABASE_URL` vers la base distante. SQLite utilise un service libSQL et demande aussi `CAHIER_DATABASE_AUTH_TOKEN`.
- Attacher un magasin **Private Blob** au projet API et fournir `BLOB_READ_WRITE_TOKEN` côté serveur. Les originaux transitent dans l’API après contrôle de la session. Si le service Blob renvoie l’objet complet à une demande de plage, l’API sélectionne les octets en flux et annule le flux amont dès la fin de la plage. Une plage située loin dans un fichier peut donc lire une partie importante de l’original en amont. [Stockage privé Vercel](https://vercel.com/docs/vercel-blob/private-storage) · [SDK Blob](https://vercel.com/docs/vercel-blob/using-blob-sdk)
- Le Workflow reprend le nettoyage du stockage. Le budget est configurable en octets avec `CAHIER_CORPUS_STORAGE_LIMIT`. [Rétention du corpus portable](hosting.md#rétention-du-corpus-portable)

## Sources

- **Dossier local**. Configurer `CORPUS_SOURCE=directory`, une identité `CORPUS_SOURCE_ID` stable et la clé dédiée `CAHIER_INGEST_TOKEN` côté API. Exécuter `node scripts/collect-corpus.ts` près des fichiers avec l’origine HTTPS de l’API dans `CAHIER_BACKEND_URL`, le chemin à lire dans `CORPUS_SOURCE_DIR` et la même clé dédiée. Pour un envoi périodique, planifier le collecteur sur cette machine.
- **Google Drive**. Configurer `CORPUS_SOURCE=google-drive`, `CORPUS_GOOGLE_FOLDER_ID`, éventuellement `CORPUS_GOOGLE_DRIVE_ID`, et le JSON du compte de service dans `CORPUS_GOOGLE_CREDENTIALS`. Ce compte doit avoir accès au dossier en lecture.
- **OneDrive**. Configurer `CORPUS_SOURCE=onedrive`, `CORPUS_ONEDRIVE_DRIVE_ID`, `CORPUS_ONEDRIVE_FOLDER_ID`, `CORPUS_ONEDRIVE_CLIENT_ID`, `CORPUS_ONEDRIVE_CLIENT_SECRET` et `CORPUS_ONEDRIVE_TENANT` si nécessaire. Pour le premier import, générer le jeton initial avec `node scripts/onedrive-auth.ts`, le fournir dans `CORPUS_ONEDRIVE_REFRESH_TOKEN` et configurer une clé aléatoire de 32 octets encodée en base64url dans `CORPUS_ONEDRIVE_STATE_KEY`. La base conserve les jetons renouvelés sous forme chiffrée. [Configuration OAuth OneDrive](hosting.md#corpus-complet-sur-node-et-sqlite)
- **Amazon S3**. Configurer `CORPUS_SOURCE=s3`, `CORPUS_S3_REGION`, `CORPUS_S3_BUCKET`, éventuellement `CORPUS_S3_PREFIX`, et les identifiants `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` et `AWS_SESSION_TOKEN` si la session AWS est temporaire. Limiter les permissions à la lecture des objets et à la liste du préfixe.

Si l’autorisation OneDrive expire ou est révoquée, renouveler le jeton et sa génération. [Réautoriser OneDrive](hosting.md#réautoriser-onedrive-sur-vercel-ou-cloudflare)

## Réception et publication

Fournir un secret `CRON_SECRET` au projet API. Le cron quotidien appelle l’API à 16 h UTC, puis Vercel Workflow suspend les exécutions jusqu’à 19 h 30 et 20 h en heure de Paris. L’administration peut également démarrer une réception. Si une opération attend la libération d’un traitement en cours ou l’heure de publication, le workflow programme la reprise à l’heure indiquée par l’API. Les secrets sont lus côté serveur au moment du traitement. [Vercel Cron Jobs](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs) · [Vercel Workflow](https://vercel.com/docs/workflows)

Les inventaires Google Drive et OneDrive sont enregistrés page par page, puis appliqués à l’archive par lots. En cas d’interruption, le Workflow reprend à la dernière page enregistrée. Un nouveau parcours confirme le contenu de la source avant la publication. Le nombre de pages et de fichiers contribue au nombre d’événements Workflow. [Événements Workflow](https://vercel.com/docs/workflows/pricing#events)

## Recette

Depuis la racine du dépôt, `npm -w @cahier-de-corpus/vercel-api run build` compile le workspace de l’API. `node --test tests/deployment/vercel-native.test.mjs` vérifie localement l’authentification du cron, les horaires Paris, l’adaptateur Blob simulé et la remise des tâches au runtime local de Workflow.

Les mêmes tests vérifient la santé de l’API, les rôles et la révocation des sessions sur chaque base SQL locale dédiée dont l’adresse est fournie dans `CAHIER_TEST_VERCEL_POSTGRES_URL`, `CAHIER_TEST_VERCEL_MARIADB_URL` ou `CAHIER_TEST_VERCEL_LIBSQL_URL`. Pour libSQL, `CAHIER_TEST_VERCEL_LIBSQL_AUTH_TOKEN` permet de remplacer le jeton des données de test. Cette recette SQL utilise un adaptateur Blob simulé. La recette sur deux projets Vercel isolés a vérifié le Workflow, les sessions et le téléchargement en flux et par plage d’un original de 256 Mio avec libSQL et Blob privé. [Recette](../specs/013-portabilite-corpus/validation.md) · [Vérifications restantes](../specs/013-portabilite-corpus/plan.md#vérifications-restantes)
