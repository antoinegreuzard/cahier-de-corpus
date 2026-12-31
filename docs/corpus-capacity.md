# Capacité du corpus à long terme

Le corpus conserve les originaux et leurs métadonnées dans le Durable Object SQLite
existant. Les plafonds applicatifs sont de 3 Gio d’originaux uniques, réservations
comprises, et de 4 Gio pour la base entière. La rétention libère de la place pour
les envois tout en préservant la publication complète et les versions protégées.
L’offre Workers Free reste en vigueur pour le correctif de l’issue #121. Un
abonnement R2, une migration ou une augmentation de plafond nécessitent une
décision distincte.

## SQLite et stockage d’objets

| Option                                                     | Capacité et exploitation                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Octets et métadonnées dans SQLite                          | L’écriture des octets vérifiés et de leurs références est atomique. Les gros originaux occupent des pages et augmentent les volumes d’écritures et de suppressions. Le fournisseur applique ses propres limites, qui peuvent être plus restrictives que les plafonds applicatifs. |
| Métadonnées dans SQLite et gros originaux dans R2 Standard | SQLite porte l’inventaire, les empreintes, les versions et le pointeur du lot publié. Les gros fichiers et lectures par plages passent par un stockage d’objets. Il faut gérer la cohérence entre les deux stockages, les objets orphelins et une facturation à l’usage séparée.  |

En Workers Free, Cloudflare documente 5 GB cumulés sur le compte, 5 millions de
lignes lues et 100 000 lignes écrites par jour. Les quotas journaliers se
renouvellent à 0 h UTC. Cloudflare compte certaines écritures d’index, les
suppressions et les écritures d’alarmes. Le tableau des limites affiche 10 GB
par objet, tandis que la FAQ mentionne 1 GB par objet en Free. Vérifier la limite
effectivement appliquée au namespace avant de dimensionner le corpus au-delà de
1 GB. Les plafonds de 3 et 4 Gio sont ceux de l’application. [Limites Durable Objects](https://developers.cloudflare.com/durable-objects/platform/limits/), [tarifs Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/).

Selon ces tarifs, une fois le quota journalier de lignes lues ou écrites dépassé,
Cloudflare ne démarre plus les objets du compte avant 0 h UTC. L’API répond alors 503. Un objet qui fonctionne encore quand ses écritures sont refusées continue de
servir la lecture aux sessions ouvertes. Les publications et l’indexation
reprennent après le renouvellement. Si Cloudflare a aussi refusé l’alarme, la
première requête reçue ensuite la programme de nouveau.

## Estimation de coût R2 Standard

Au 12 décembre 2026, R2 requiert un abonnement distinct et inclut, à l’échelle du
compte, 10 GB-mois de stockage, 1 million d’opérations A et 10 millions
d’opérations B par mois. Les opérations A comprennent l’écriture, les segments
multipart et les listes. Les opérations B comprennent les contrôles d’existence
et les lectures, y compris les lectures par plages. Le débit sortant direct est
gratuit. Le stockage excédentaire annoncé passe de 0,015 USD à 0,0185 USD par
GB-mois pour les nouveaux abonnements à partir du 1er janvier 2027, puis pour les
abonnements à l’usage existants à partir du 15 mars 2027. Les tarifs au-delà de
l’enveloppe sont de 4,50 USD par million d’opérations A et 0,36 USD par million
d’opérations B, avec arrondi à l’unité supérieure. [Activation de R2](https://developers.cloudflare.com/r2/get-started/), [tarifs R2](https://developers.cloudflare.com/r2/pricing/).

| Exemple mensuel pour le compte                                       | Estimation R2 Standard au tarif annoncé, hors taxes |
| -------------------------------------------------------------------- | --------------------------------------------------: |
| 3 Gio d’originaux (environ 3,22 GB) et opérations dans l’enveloppe   |                                            0,00 USD |
| 25 GB-mois, opérations dans l’enveloppe                              |                                            0,28 USD |
| 25 GB-mois, 1,2 million d’opérations A et 12 millions d’opérations B |                                            5,50 USD |

Les exemples supposent qu’aucun autre bucket ne consomme l’enveloppe. Mesurer les
pics journaliers de stockage, les opérations par transfert et par consultation,
ainsi que la charge Workers et SQLite résiduelle avant de décider. Le plan gratuit
de R2 concerne la classe Standard. [Calcul R2 et règles d’arrondi](https://developers.cloudflare.com/r2/pricing/).

## Accès et retour arrière

- Garder le bucket privé, sans URL `r2.dev` et sans domaine public. Accéder aux
  objets via un binding Worker après les contrôles de session et de publication
  existants. Conserver les réponses `private, no-store` et n’exposer aucune URL
  d’objet ou information de stockage au lecteur. Restreindre les éventuels
  jetons d’exploitation au bucket et aux opérations nécessaires. [API R2 des Workers](https://developers.cloudflare.com/r2/api/workers/workers-api-usage/), [configuration des buckets publics](https://developers.cloudflare.com/r2/buckets/public-buckets/).
- Pour un pilote autorisé, copier les blobs par SHA-256, vérifier chaque taille
  et empreinte depuis la destination, puis enregistrer l’emplacement vérifié
  dans SQLite. Un fichier n’est éligible à la validation qu’après cette étape.
  Les tentatives interrompues doivent pouvoir reprendre à partir d’un journal
  durable, avec un nettoyage borné des seules copies temporaires sans référence.
- Garder les copies SQLite pendant la période de retour arrière et n’accepter
  que le volume qui peut encore y être restauré. Tester le retour à SQLite
  et la lecture du lot publié sur un jeu fictif avant toute suppression de la
  copie SQLite. Après cette période, restaurer à partir des objets vérifiés ou
  d’un export privé contrôlé, avec un plan de capacité approuvé au préalable.

## Prévenir les dépassements

Avant activation, allouer une part de l’enveloppe du compte avec une marge pour
ses autres usages. Tenir un compteur de bytes alloués, réservations et copies de
migration comprises, ainsi que des budgets opérationnels distincts pour A et B.
Réserver avant chaque opération, y compris les parties multipart et les reprises.
Bloquer les nouveaux transferts à l’approche du plafond et réserver une marge
pour les lectures de la publication courante. Borner les opérations de lecture et
de rapprochement, expirer seulement les multipart abandonnés et surveiller les
pics journaliers plutôt que le dernier volume observé.

Les alertes de budget Cloudflare envoient un courriel. Les mécanismes de blocage
Workers et Durable Objects ne couvrent pas R2. Une mesure applicative prudente et
des alertes précoces sont donc nécessaires avant tout pilote. Si un plafond de
facturation strict est requis, conserver SQLite tant qu’un mécanisme de blocage
R2 adapté n’a pas été vérifié. [Alertes de budget Cloudflare](https://developers.cloudflare.com/billing/manage/budget-alerts/), [périmètre des plafonds Cloudflare](https://developers.cloudflare.com/billing/manage/spend-management/).

Le pilote et la migration prévus par l’issue #124 suivent la
[procédure de mise en service R2](corpus-r2-rollout.md).
