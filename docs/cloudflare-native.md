# Héberger l’API du corpus sur Cloudflare Workers

Le Worker de `wrangler.corpus.jsonc` héberge l’API privée, les tâches de synchronisation et la publication. Le Durable Object `CAHIER_ARCHIVE` coordonne les tâches et gère leurs alarmes. Le compartiment R2 privé `CAHIER_ORIGINALS` contient les originaux. Une vérification planifiée chaque minute relance les tâches en attente et déclenche les publications arrivées à échéance. L’interface cible l’origine HTTPS de ce Worker via `CAHIER_BACKEND_URL`.

## Essai local

Créer un fichier local de secrets Wrangler avec `CAHIER_ADMIN_TOKEN`, `CAHIER_VIEWER_TOKEN` et, pour le collecteur de dossier, `CAHIER_INGEST_TOKEN`. Choisir des clés distinctes d’au moins 32 caractères. Lancer l’API avec la configuration du corpus. Pour cet essai, le Durable Object SQLite et le compartiment R2 sont simulés sur la machine.

```sh
npm ci
npx wrangler dev --config wrangler.corpus.jsonc
```

Le collecteur peut alors transférer un dossier fictif. La commande utilise la même clé d’ingestion que l’API.

```sh
CORPUS_SOURCE_DIR=/chemin/vers/corpus-fictif \
  CAHIER_BACKEND_URL=http://127.0.0.1:8787 \
  node scripts/collect-corpus.ts
```

## Configurer une instance

Copier la configuration dans un fichier privé avant de créer les ressources de l’instance. Attribuer un nom distinct au Worker et déclarer l’origine publique de l’interface dans `PUBLIC_APP_ORIGIN`. Affecter un compartiment dédié au binding `CAHIER_ORIGINALS` en gardant son accès public désactivé. Conserver le nom du binding du Durable Object, sa classe et sa migration dans la configuration. Garder également l’alias XML du SDK S3 et `"keep_vars": true`, sans lequel un déploiement supprime les variables texte saisies dans le tableau de bord Cloudflare. [Stockage R2 dans Workers](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) · [Compatibilité du SDK S3](https://developers.cloudflare.com/r2/examples/aws/aws-sdk-js-v3/)

Affecter un domaine personnalisé au Worker de l’API ou activer son adresse `workers.dev` dans la configuration privée avant de le déployer avec Wrangler. Déployer ensuite le Worker de l’interface avec cette adresse dans `CAHIER_BACKEND_URL`. Si l’API est un Worker du même compte, renseigner également `CAHIER_BACKEND_SERVICE` avec son nom au moment du build. Le frontend ajoute la liaison de service `CAHIER_BACKEND` pour les appels depuis le navigateur et le rendu serveur. L’adresse HTTPS seule suffit avec une API externe. [Déploiement de l’interface sur Cloudflare](hosting.md#interface-sur-cloudflare-workers) · [Liaisons de service Cloudflare](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)

| Base       | Configuration                                                                                                                                                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQLite     | `CAHIER_DATABASE_ENGINE=sqlite`. Le catalogue, la recherche, les sessions et l’état des traitements résident dans le Durable Object.                                                                                                |
| PostgreSQL | `CAHIER_DATABASE_ENGINE=postgres`. Déclarer la liaison Hyperdrive `CAHIER_HYPERDRIVE` vers la base PostgreSQL de l’instance et désactiver son cache de requêtes pour que publications et révocations soient visibles immédiatement. |
| MariaDB    | `CAHIER_DATABASE_ENGINE=mariadb`. Déclarer la liaison Hyperdrive `CAHIER_HYPERDRIVE` vers la base MariaDB de l’instance et désactiver son cache de requêtes.                                                                        |

Hyperdrive fournit l’adresse au Worker et gère le regroupement des connexions côté Cloudflare. Désactiver le cache de requêtes dans la ressource Hyperdrive avec `caching.disabled: true`. La liaison déclarée dans Wrangler ne modifie pas ce réglage. Le déploiement du Worker conserve sa liaison vers le même Durable Object même lorsque PostgreSQL ou MariaDB conserve les données. [Bases prises en charge](https://developers.cloudflare.com/hyperdrive/reference/supported-databases-and-features/) · [Cycle de vie des connexions](https://developers.cloudflare.com/hyperdrive/concepts/connection-lifecycle/)

| Source       | Variables                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dossier      | `CORPUS_SOURCE=directory`, `CORPUS_SOURCE_ID` stable et secret `CAHIER_INGEST_TOKEN`. Monter le dossier en lecture seule sur la machine du collecteur.                                                                                                                                                                                                                                                                                        |
| Google Drive | `CORPUS_SOURCE=google-drive`, `CORPUS_GOOGLE_FOLDER_ID`, éventuellement `CORPUS_GOOGLE_DRIVE_ID`, secret contenant le JSON du compte de service dans `CORPUS_GOOGLE_CREDENTIALS`. Partager le dossier en lecture avec ce compte.                                                                                                                                                                                                              |
| OneDrive     | `CORPUS_SOURCE=onedrive`, `CORPUS_ONEDRIVE_DRIVE_ID`, `CORPUS_ONEDRIVE_FOLDER_ID`, `CORPUS_ONEDRIVE_CLIENT_ID`, secret `CORPUS_ONEDRIVE_CLIENT_SECRET` et clé de chiffrement dans `CORPUS_ONEDRIVE_STATE_KEY` (32 octets aléatoires encodés en base64url). Placer le jeton initial fourni par l’assistant OneDrive dans le secret `CORPUS_ONEDRIVE_REFRESH_TOKEN`. Le profil conserve les jetons renouvelés sous forme chiffrée dans la base. |
| Amazon S3    | `CORPUS_SOURCE=s3`, `CORPUS_S3_BUCKET`, `CORPUS_S3_REGION`, éventuellement `CORPUS_S3_PREFIX`, et identifiants AWS dans `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, éventuellement `AWS_SESSION_TOKEN`. Restreindre le rôle à la liste du préfixe et à la lecture des objets.                                                                                                                                                               |

Si l’autorisation OneDrive expire ou est révoquée, renouveler le jeton et sa génération. [Réautoriser OneDrive](hosting.md#réautoriser-onedrive-sur-vercel-ou-cloudflare)

L’inventaire d’une source distante doit tenir dans une invocation. Sur Workers Free, vérifier que les demandes de pages, de dossiers et d’authentification tiennent dans la limite de 50 sous-requêtes externes par invocation. [Limites de Cloudflare Workers](https://developers.cloudflare.com/workers/platform/limits/#subrequests)

Les mêmes alarmes reprennent le nettoyage du stockage. Le budget est configurable en octets avec `CAHIER_CORPUS_STORAGE_LIMIT`. [Limites de stockage et d’indexation](hosting.md#limites-de-stockage-et-dindexation)

Pour vérification, compiler la configuration avec `npx wrangler deploy --config wrangler.corpus.jsonc --dry-run` et tester les rôles, la reprise du transfert et la publication sur un corpus fictif. Pour les grandes archives, garder une règle de cycle de vie qui annule les transferts multipart abandonnés tout en conservant les originaux validés. [Transferts multipart R2](https://developers.cloudflare.com/r2/objects/upload-objects/)
