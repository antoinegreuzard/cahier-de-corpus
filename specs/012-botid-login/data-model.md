# Données

Aucune migration ni nouveau stockage. La preuve interne contient un horodatage
et un MAC hexadécimal, calculé sur la version, méthode, route, empreinte SHA-256
de la clé et horodatage. Durée : 30 secondes, tolérance future : 5 secondes.
Le secret dédié vit dans les magasins de secrets des deux fournisseurs. Les
sessions Cloudflare existantes et leurs règles de révocation sont conservées.
