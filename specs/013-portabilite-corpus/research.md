# Choix d’architecture

Un backend Node sur volume réutilise SQLite et la recherche FTS5. Une interface Next.js peut relayer ses appels à une API distante. Le stockage des Functions Vercel est temporaire, d’où une base SQLite distante pour ce profil. Cloudflare peut conserver un Durable Object SQLite ou joindre PostgreSQL et MariaDB via Hyperdrive.

- [Système de fichiers Vercel](https://vercel.com/docs/functions/runtimes#file-system-support)
- [Moteurs Hyperdrive](https://developers.cloudflare.com/hyperdrive/reference/supported-databases-and-features/)
