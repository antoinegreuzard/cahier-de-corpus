# Plan d’intégration

1. Centraliser le nom du produit et garantir la continuité des identifiants historiques.
2. Relier les fournisseurs à un inventaire commun. Donner au backend Node l’accès au corpus, aux originaux en flux, à l’index, à la rétention et aux tâches persistées. Offrir une origine HTTPS explicite quand le frontend est hébergé séparément.
3. Ajouter des dépôts métier asynchrones et des migrations pour PostgreSQL, MariaDB et SQLite distant. Sur Cloudflare, utiliser Hyperdrive pour les moteurs distants, R2 privé pour les fichiers et les alarmes du Worker pour le traitement. Sur Vercel, utiliser Functions, Workflows et Blob privé.

## État de livraison

La configuration des quatre sources et des trois moteurs est vérifiée localement sur Node, Vercel et Cloudflare. Les tests de compatibilité couvrent le profil historique et le connecteur Work. Le code de publication et de lecture des profils portables est livré.

- Étendre la rétention aux profils portables. Node avec le schéma SQLite historique dispose déjà d’une rétention et d’un budget de stockage. Le runtime portable nettoie les fragments après assemblage. Il reste à reprendre les lots abandonnés et à appliquer un budget aux originaux en préservant les versions protégées et les lectures en cours.
- Recetter les profils natifs sur deux projets isolés, avec les moteurs et les sources configurés selon la matrice. Tester l’accès privé, la reprise après interruption, les tâches horaires, le redémarrage avec les mêmes données et un original de 256 Mio. Les tests locaux utilisent des comptes de corpus fictifs et un adaptateur Vercel Blob simulé.

## Constitution

- Confidentialité et intégrité. Identifiants des fournisseurs côté backend, originaux contrôlés par empreinte, accès privés et lot publié atomiquement.
- Architecture. Les profils supplémentaires sont explicites, partagent les contrats et conservent les chemins historiques par défaut.
- Vérification. Recettes de contrat sur données fictives et validation d’un déploiement isolé par combinaison annoncée.
- Exploitation. Les horaires Europe/Paris restent communs. Les nouvelles ressources ne sont provisionnées que pour le profil choisi.
