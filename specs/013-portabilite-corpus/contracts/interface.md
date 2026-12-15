# Configuration et API

Le backend lit `CORPUS_SOURCE` et la configuration de la source choisie. Le frontend lit `CAHIER_BACKEND_URL` à la construction et à l’exécution quand son API est distante. Les nouvelles installations sélectionnent un profil explicitement.

Avec une source Node configurée, `GET /api/admin/corpus-sync` lit l’état et `POST /api/admin/corpus-sync` demande une réception. Les deux routes sont réservées à l’administration. La réception reste distincte de `POST /api/admin/publish`. Les autres routes publiques et les liens historiques sont conservés.

Le profil portable expose le budget des originaux et fragments dans `GET /api/admin/status`. Les transferts interrompus par la rétention renvoient `409 CORPUS_RETENTION_RETRY_REQUIRED` avec `Retry-After`. Un manque de place renvoie `507 CORPUS_STORAGE_BUDGET_REACHED`. Le lot publié reste accessible.
