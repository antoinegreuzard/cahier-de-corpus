# Plan d’intégration

1. Centraliser le nom du produit et garantir la continuité des identifiants historiques.
2. Relier les fournisseurs à un inventaire commun. Donner au backend Node l’accès au corpus, aux originaux en flux, à l’index, à la rétention et aux tâches persistées. Offrir une origine HTTPS explicite quand le frontend est hébergé séparément.
3. Ajouter des dépôts métier asynchrones et des migrations pour PostgreSQL, MariaDB et SQLite distant. Sur Cloudflare, utiliser Hyperdrive pour les moteurs distants, R2 privé pour les fichiers et les alarmes du Worker pour le traitement. Sur Vercel, utiliser Functions, Workflows et Blob privé.

## État de livraison

La configuration des quatre sources et des trois moteurs est vérifiée localement sur Node, Vercel et Cloudflare. Les tests de compatibilité couvrent le profil historique et le connecteur Work. Le code de publication et de lecture des profils portables est livré.

- Les profils portables appliquent un budget configurable aux originaux et aux fragments. Le nettoyage reprend après interruption, récupère les fragments des lots abandonnés et préserve le corpus publié, les versions protégées et les lectures en cours. Node avec le schéma SQLite historique utilise sa politique existante.
- La recette isolée sur Cloudflare et Vercel a commencé avec le dossier et SQLite, ainsi que leurs stockages privés. La recette réelle des autres moteurs et sources attend des services de test dédiés. Les preuves locales et distantes figurent dans la [recette](validation.md).

## Constitution

- Confidentialité et intégrité. Identifiants des fournisseurs côté backend, originaux contrôlés par empreinte, accès privés et lot publié atomiquement.
- Architecture. Les profils supplémentaires sont explicites, partagent les contrats et conservent les chemins historiques par défaut.
- Vérification. Recettes de contrat sur données fictives et validation d’un déploiement isolé par combinaison annoncée.
- Exploitation. Les horaires Europe/Paris restent communs. Les nouvelles ressources ne sont provisionnées que pour le profil choisi.
