# Plan d’intégration

1. Centraliser le nom du produit et fournir une migration des paramètres et des identifiants de chaque installation.
2. Relier les fournisseurs à un inventaire commun. Donner au backend Node l’accès au corpus, aux originaux en flux, à l’index, à la rétention et aux tâches persistées. Offrir une origine HTTPS explicite quand le frontend est hébergé séparément.
3. Ajouter des dépôts métier asynchrones et des migrations pour PostgreSQL, MariaDB et SQLite distant. Sur Cloudflare, utiliser Hyperdrive pour les moteurs distants, R2 privé pour les fichiers et les alarmes du Worker pour le traitement. Sur Vercel, utiliser Functions, Workflows et Blob privé.

## État de livraison

La configuration des quatre sources et des trois moteurs est vérifiée localement sur Node, Vercel et Cloudflare. Les tests de compatibilité couvrent le profil historique et le connecteur Work. Le code de publication et de lecture des profils portables est livré.

- Les profils portables appliquent un budget configurable aux originaux et aux fragments. Le nettoyage reprend après interruption, récupère les fragments des lots abandonnés et préserve le corpus publié, les versions protégées et les lectures en cours. Node avec le schéma SQLite historique utilise sa politique existante.
- La recette isolée sur Cloudflare et Vercel couvre le dossier, SQLite et les stockages privés des deux hébergeurs. Les deux profils ont repris un transfert interrompu de 256 Mio et conservé l’original lors d’un refus de dépassement du budget. Les preuves figurent dans la [recette](validation.md).
- Sur le projet Vercel de recette, l’appel manuel a créé deux attentes Workflow aux heures de réception et de publication prévues. La recette a été arrêtée le 15 décembre 2026. Le cron a été désactivé et les workflows encore actifs ont été annulés. [Recette de la planification](validation.md#planification-vercel)
- Le connecteur Work reste disponible pour les installations qui l’activent. Les racines de liens, les limites de stockage et les seuils de l’index historique suivent la configuration de l’instance. La mise à niveau suit la [procédure de migration](../../docs/migration-installation.md).

## Vérifications restantes

- Tester PostgreSQL et MariaDB sur des projets de recette Cloudflare et Vercel avec des bases dédiées accessibles depuis les hébergeurs.
- Tester Google Drive, OneDrive et Amazon S3 sur les projets de recette avec des comptes et des fichiers fictifs dédiés.
- Reprendre sur un futur projet Vercel isolé la vérification de l’appel automatique à `/api/internal/corpus-cron` et des réveils Workflow de 19 h 30 et 20 h en heure de Paris. Relever l’appel dans le créneau prévu par le forfait et les événements `Wait Completed` et `tickCorpus`. [Précision des crons Vercel](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing#hobby-scheduling-limits)

## Constitution

- Confidentialité et intégrité. Identifiants des fournisseurs côté backend, originaux contrôlés par empreinte, accès privés et lot publié atomiquement.
- Architecture. Les profils supplémentaires sont explicites, partagent les contrats et conservent les chemins historiques par défaut.
- Vérification. Recettes de contrat sur données fictives et validation d’un déploiement isolé par combinaison annoncée.
- Exploitation. Les horaires Europe/Paris restent communs. Les nouvelles ressources ne sont provisionnées que pour le profil choisi.
