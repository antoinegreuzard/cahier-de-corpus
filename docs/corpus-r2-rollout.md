# Mise en service du stockage privé R2 du corpus

Le Worker vérifie les empreintes des fichiers et conserve dans SQLite les
manifestes, états de publication, métadonnées et versions. R2 Standard reçoit
les octets par le binding du Worker. Le code est livré sans abonnement, bucket,
binding ou configuration R2 active. La mise en service réelle s’effectue après
validation du pilote synthétique et du budget du compte.

## Avant toute activation

1. Relever, dans la facturation et les métriques R2 de l’ensemble du compte,
   le stockage de pointe actuel et prévu ainsi que les opérations de classe A
   et B déjà consommées et prévues pour les autres usages. Inclure les essais,
   les transferts temporaires, les reprises et les vérifications. Conserver ce
   relevé daté dans le journal d’exploitation privé. Si l’usage est inconnu ou
   si les projections dépassent la franchise, différer la mise en service.
   [Métriques R2](https://developers.cloudflare.com/r2/platform/metrics-analytics/), [tarifs R2](https://developers.cloudflare.com/r2/pricing/).
2. À partir du relevé, affecter au corpus une part du stockage et des opérations
   avec marge pour les autres usages. La franchise Standard, à l’échelle du
   compte, est de 10 Go-mois, 1 million d’opérations A et 10 millions B par mois.
   Sans autre usage, une proposition prudente pour le pilote est 1 Gio,
   10 000 opérations A et 100 000 opérations B, alerte à 80 %. Réduire ces
   allocations si le relevé l’exige. Le contrôle utilise une fenêtre glissante
   conservatrice de 32 jours UTC pour les opérations et des octets de pointe
   pour le stockage. [Calcul de la franchise et des pointes](https://developers.cloudflare.com/r2/pricing/).
3. Vérifier d’abord sur données fictives la lecture privée, les refus de taille
   et d’empreinte, la reprise, le quota sous concurrence, le basculement et le
   retour arrière. Un bucket réel de pilote doit être dédié, de classe Standard,
   sans sous-domaine `r2.dev` ni domaine public, sans écriture extérieure au
   Worker. Garder l’expiration des parties multipart abandonnées et exclure
   toute expiration automatique d’originaux validés. Limiter les permissions
   d’exploitation au bucket et aux opérations nécessaires. [Accès public R2](https://developers.cloudflare.com/r2/buckets/public-buckets/), [cycle de vie](https://developers.cloudflare.com/r2/buckets/object-lifecycles/).

Les garde-fous applicatifs couvrent les appels faits par ce Worker et les
réservations durables du corpus. Ils ne mesurent pas en direct l’usage des
autres buckets, les appels hors Worker ou les corrections de facturation. Une
tentative dont le résultat est incertain peut rester comptée jusqu’à la fin de
la fenêtre. Actualiser le relevé et surveiller les métriques du compte pendant
le pilote et la copie. Les alertes Cloudflare ne bloquent pas la facturation
R2. [Alertes de budget](https://developers.cloudflare.com/billing/manage/budget-alerts/), [périmètre des plafonds Cloudflare](https://developers.cloudflare.com/billing/manage/spend-management/).

## Configuration et interface d’exploitation

Déclarer le bucket privé de l’instance avec le binding `CORPUS_R2` et fournir `CORPUS_R2_SETTINGS` comme chaîne JSON. Conserver ces deux éléments lors d’un redéploiement d’une instance qui a déjà commencé la migration. Déclarer explicitement le binding de ressource dans sa propre configuration de déploiement. [Configuration Wrangler](https://developers.cloudflare.com/workers/wrangler/configuration/)

```json
{
  "r2_buckets": [
    { "binding": "CORPUS_R2", "bucket_name": "bucket-prive-approuve" }
  ]
}
```

Les valeurs suivantes sont fictives. Dans une instance de test, choisir les identités de fichiers de ce corpus et mesurer l’usage du compte correspondant avant d’ajuster ses propres limites.

```json
{
  "phase": "pilot",
  "pilotFileIds": ["libfile_exemple_a", "libfile_exemple_b"],
  "limits": {
    "bytes": 1073741824,
    "classA": 10000,
    "classB": 100000,
    "alertPercent": 80
  },
  "accountUsage": {
    "bytes": 0,
    "classA": 0,
    "classB": 0,
    "reviewedAt": "2026-01-01T00:00:00Z"
  }
}
```

Les champs `accountUsage` couvrent l’usage imputé aux autres activités du compte
et les opérations qui échappent au compteur local. Les plafonds cumulés sont
9 000 000 000 octets, 900 000 opérations A et 9 millions B. Le pilote reste
plafonné à 1 Gio, objets temporaires et réservations comprises. La phase
`migration` permet de fixer un plafond cible distinct. La phase `read-only`
sert à suspendre les nouveaux envois R2 tout en maintenant ses téléchargements.

En phase pilote, `pilotUploadFileId` peut autoriser l'envoi d'un seul fichier
supplémentaire par son identifiant Library. Le même plafond pilote s'applique.
`pilotFileIds` détermine toujours quels deux fichiers doivent être publiés pour
valider le pilote et quels fichiers l'action `copy` peut copier en phase pilote.
Retirer `pilotUploadFileId` de la configuration une fois l'envoi reçu.

Utiliser l’authentification administrateur existante. `GET /api/admin/corpus-r2`
renvoie la phase, l’état de publication, le lot de repli, la préférence de
lecture, l’inventaire et le budget. `POST` sur le même chemin accepte une action
JSON telle que `{"action":"copy"}`. Conserver l’autorisation côté opérateur,
sans l’inscrire dans les traces ou les commandes partagées. Les téléchargements
de vérification passent par les liens privés habituels du site.

Avec le déploiement standard, le statut indique `phase: "disabled"`. Après
configuration, surveiller `budget.storedBytes`, `budget.reservedBytes`, les
opérations A/B et les seuils de `budget.alerts`. Une opération refusée retourne
le motif dans `error`. En cas de transfert temporaire en attente, relire le
statut avant de rejouer. Un objet dont l’écriture a une issue incertaine peut
rester réservé jusqu’à 15 minutes avant son premier essai de nettoyage.

## Pilote et copie complète

1. Vérifier que le lot publié de repli est complet dans SQLite, relever son ID
   et le conserver avant le pilote. Choisir les deux seuls fichiers pilotes par
   leur `libraryId` dans la Bibliothèque. Relire le statut du lot de synchronisation existant, puis
   envoyer les originaux manquants de manière identique par Work. Contrôler leur
   taille et leur SHA-256. Relire le manifeste complet et valider le lot. Vérifier
   séparément le reçu de transfert, le reçu de validation puis le lot désigné
   par `published` à partir de 20 h, heure de Paris. Télécharger les deux fichiers
   via le site et comparer à nouveau tailles et empreintes. En cas d’échec R2,
   d’empreinte invalide ou de budget atteint, conserver le point de reprise et
   vérifier que la publication précédente reste visible.
   Si les fichiers pilotes sont inchangés à la source et déjà présents dans le
   lot publié dans SQLite, appeler `copy` jusqu’à `copied: false`. En phase `pilot`, chaque appel
   vérifie et copie au plus un original parmi les deux identifiants configurés
   du lot visible. Les versions et le pointeur de publication restent intacts.
2. Lorsque le lot pilote est publié et vérifié, recalculer la capacité cible à
   partir des octets physiques R2, `inventory.bytesToCopy`, les versions retenues,
   les réservations, les reprises, l’usage du compte et la marge. Dimensionner
   aussi A et B pour la copie, les vérifications et les téléchargements. Si les
   volumes projetés entrent dans la franchise, faire approuver la cible et
   reconfigurer en `migration`. La limite de 1 Gio ne concerne que le pilote.
3. Appeler `copy` par séries bornées en surveillant le budget. Chaque appel copie
   au plus un original et en vérifie taille et SHA-256. Après interruption, relire
   le statut et reprendre les mêmes appels. Le serveur reprend au dernier
   original vérifié, parcourt les clés par index et déduplique par empreinte.
   Mesurer les lectures et écritures SQLite du compte avant chaque série et
   garder une marge pour le trafic normal et le délai des métriques. Pour chaque
   série, conserver les empreintes retournées par `copy`, le nombre et le volume
   des objets rapprochés, vérifier les SHA-256 selon l’inventaire de versions et
   contrôler les téléchargements authentifiés.
   Les manifestes et les instantanés publiés servent de référence.
4. Attendre `pilotReady` et `inventory.remaining = 0`, `inventory.unavailable = 0`.
   Réconcilier `inventory.contents` et `inventory.verified`, puis appeler
   `cutover`. Vérifier de nouveau les téléchargements intégraux et partiels,
   dont les versions historiques encore disponibles, les droits et la réserve
   de budget. La bascule conserve le pointeur du lot publié. Conserver les
   copies SQLite pendant la période de retour arrière. En phase `migration`,
   la purge automatique ne retire aucun original SQLite référencé.

### Copie par lots

Déclencher la copie depuis un environnement d’exploitation autorisé. Le Worker reprend au dernier original vérifié. Chaque lot reçoit un numéro pour empêcher qu’une requête répétée ou reçue dans le désordre déclenche de nouvelles écritures. Avant chaque lot, vérifier les métriques R2 et SQLite et arrêter si les valeurs sont indisponibles ou si la marge est insuffisante.

Lorsque l’inventaire indique zéro original restant et zéro indisponible, arrêter la copie. Confirmer l’intégrité des originaux et décider de la bascule avant de changer la préférence de lecture.

### Bascule du lot publié avant la fin de l'historique

En phase `migration`, l'option `publishedFirst` de `CORPUS_R2_SETTINGS` priorise
les originaux du lot effectivement publié. La copie reprend à son dernier
original vérifié et conserve le curseur de l'historique. L’instance contrôle ensuite la disponibilité des originaux du lot par lectures R2 par plages. Il
signale `published-ready` après rapprochement et attend la bascule du lot.

Vérifier les téléchargements authentifiés et comparer tailles et empreintes des
originaux contrôlés. Appeler ensuite `cutover-published` sur
`POST /api/admin/corpus-r2` avec le `runId` exact vérifié. Le serveur compare le
pointeur de publication, l'inventaire et le nombre de lectures de vérification
avant de privilégier R2 pour ce lot. Contrôler à nouveau les téléchargements.

L’instance peut reprendre la copie de l’historique. Les lectures des lots historiques
et des futures publications privilégient SQLite. L'action `prefer-sqlite`
rétablit aussi cette préférence pour le lot basculé.

## Retour arrière

- Utiliser la phase `read-only` pour suspendre les nouveaux envois R2 pendant
  le retour arrière, en conservant le binding et le budget de lecture.
  `prefer-sqlite` priorise les copies SQLite. Les originaux présents uniquement
  dans R2 restent lisibles via R2, y compris les deux originaux pilotes après sa
  publication. Vérifier l’instantané visible, des anciens liens et des empreintes.
- Si la publication courante ne peut plus être servie correctement, envoyer
  `{"action":"rollback-publication","runId":"<rollbackRunId>"}`. L’action
  vérifie la disponibilité du lot de repli dans SQLite, remet son pointeur en
  service et suspend les publications du corpus. Vérifier en session lecteur
  authentifiée la visibilité du lot de repli, les téléchargements et le refus
  anonyme. Préserver les transferts et les preuves de validation.
- Après correction, confirmer le lot à republier et vérifier à nouveau ses deux
  emplacements. `resume-publication` vérifie les originaux R2 du lot à rétablir
  et rétablit le pointeur après vérification. Si l’action retourne
  `CORPUS_R2_VERIFICATION_PENDING`, l’appeler à nouveau pour poursuivre la
  vérification par pages. Le créneau habituel reprend ensuite.
  Ne débrancher R2 qu’après vérification du lot qui doit rester lisible, de la
  capacité SQLite et de toutes les références encore nécessaires. Dans le fichier
  Wrangler privé, retirer alors le binding `CORPUS_R2` et donner une valeur vide à
  la variable, `"CORPUS_R2_SETTINGS": ""`, puis lancer `wrangler deploy` avec ce
  fichier : `scripts/deploy-worker.ts` rétablirait la configuration R2 active.
  Avec `keep_vars`, une variable seulement retirée du fichier reste active et,
  sans son binding, empêche l’API de démarrer. Ne nettoyer
  les copies redondantes qu’après un retour arrière testé, une période stable
  et une décision d’exploitation distincte.
