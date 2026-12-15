# Contrats

- `POST /auth/key` → vérification Basic → `POST /api/session`.
- `POST /auth/admin-key` → vérification Basic → `POST /api/admin/session`.
- Corps JSON : `{ "token": "clé" }`, limite 4 Kio ; origine identique obligatoire.
- Réponse : statut et corps du backend, cookies de session ; aucun en-tête interne.
- Refus locaux : 400 corps invalide, 403 origine/robot, 413 taille, 415 format,
  503 configuration ou dépendance indisponible. Aucun cache partagé.
- Le backend exige `x-cahier-botid-proof` lorsque son flag est actif ; 403 si
  preuve invalide, 503 si secret absent, puis contrôles habituels 401/429.
- GET/DELETE des sessions, API de lecture, OAuth et MCP conservent leurs contrats.
