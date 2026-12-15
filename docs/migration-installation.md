# Migrer une installation existante

La configuration des nouvelles installations utilise le préfixe `CAHIER_`. Préparer une copie privée de la configuration avant de mettre à jour le backend et l’interface. Conserver les clés d’accès, les identifiants de stockage et les emplacements des données.

```sh
node scripts/migrate-installation.ts \
  --input /chemin/prive/instance.env \
  --output /chemin/prive/instance-migree.env \
  --previous-prefix ANCIEN \
  --previous-namespace ancien
```

Remplacer `ANCIEN` par le préfixe des anciennes variables, sans le trait de soulignement final. `--previous-namespace` désigne le préfixe court des anciens cookies. La copie reprend les valeurs et refuse les conflits de noms. Le fichier produit est créé avec le mode `0600`. La commande accepte aussi un fichier JSON de clés et valeurs textuelles.

Laisser `NEXT_PUBLIC_CAHIER_NAME` vide pour afficher « Cahier de corpus », ou y renseigner le nom choisi pour l’instance.

## Données et déploiement

- **Node avec le schéma SQLite historique** conserve son `DATA_DIR`. Passer `--archive-file` avec le chemin du fichier SQLite existant. La variable `CAHIER_ARCHIVE_DATABASE_FILE` qui en résulte s’applique au serveur et aux commandes d’import, publication et sauvegarde. Le nom par défaut d’une nouvelle archive est `archive.sqlite`.
- **Docker Compose** peut remonter le volume existant en fournissant son nom exact à `--data-volume`. Arrêter le précédent service en conservant son volume, puis lancer la commande ci-dessous avec son nom de projet et le fichier produit. Le volume est alors traité comme une ressource externe. Compose signale une erreur si le nom indiqué est introuvable.
- **Node portable, Vercel et Cloudflare portable** conservent leurs connexions SQL, les identifiants de la source et leurs stockages privés. Reporter les variables converties dans la configuration de l’environnement utilisé par le backend et par l’interface, puis garder le même profil au redémarrage.
- **Worker Cloudflare historique** conserve le nom de son Worker et celui de son objet de stockage. Préparer son fichier Wrangler privé avec `scripts/migrate-worker-config.ts`. La commande demande le nom de routage actuel de l’objet et reprend la classe existante à partir du binding `ARCHIVE`. Elle ajoute la migration de classe et `CAHIER_ARCHIVE_OBJECT_NAME`. Reporter les secrets sous leurs nouveaux noms avant de déployer le même Worker. [Renommage d’une classe Durable Object](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#rename-a-durable-object-class)

```sh
CAHIER_CONTAINER_ENV_FILE=/chemin/prive/instance-migree.env \
  docker compose -p "$PROJET_EXISTANT" --env-file /chemin/prive/instance-migree.env \
  -f compose.yaml -f compose.remote.yaml up -d --build
```

Configurer `CAHIER_PREVIOUS_NAMESPACE` sur le backend et le frontend pendant la transition pour lire les sessions déjà émises. Les nouvelles connexions utilisent les cookies du nouveau nom. Après la durée maximale de session de huit heures, retirer ce réglage. Une connexion OAuth commencée avant le changement se relance depuis la page de connexion.

## Source et capacité

Reprendre la source utilisée par l’installation et les mêmes identifiants de fichiers. Pour des liens de corpus comportant un ancien chemin absolu, renseigner ses racines dans `CAHIER_CORPUS_LINK_ROOTS`. Si les imports historiques portent un ancien libellé de provenance, renseigner sa valeur exacte dans `CAHIER_PREVIOUS_IMPORT_ORIGIN`.

Le connecteur Work s’active uniquement pour une installation qui utilise cette source. Mettre à jour ses éventuelles tâches externes avec les instructions et les identifiants publiés par le connecteur de cette installation. Les autres sources utilisent les réglages de leur fournisseur.

Reporter les limites de stockage et d’indexation qui s’appliquent à l’instance. Les options et les profils figurent dans le [guide d’hébergement](hosting.md).

## Vérification

Avant la mise en service, ouvrir le site avec la configuration migrée et vérifier une version historique, un lien de corpus et un accès lecteur existant. Contrôler ensuite le statut de la source et les limites présentées dans l’administration.
