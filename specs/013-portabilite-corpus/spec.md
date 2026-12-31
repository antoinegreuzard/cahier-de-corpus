# Portabilité de Cahier de corpus

## Scénarios

### US1 — Mettre à jour une installation existante

- **AC-001 · FR-001** — Le site affiche le nouveau nom. Après redémarrage, la configuration historique retrouve l’archive, les accès, les liens, le connecteur Work, les cookies et les réglages R2 existants.
- **AC-005 · FR-005** — Une installation Node SQLite en service est sauvegardée. La copie restaurée dans un nouveau dossier retrouve les documents publiés, les notes et leurs originaux. Un original introuvable fait échouer la commande sans laisser de sauvegarde incomplète. L’import et la publication en ligne de commande refusent un répertoire qui contient des données portables, et la sauvegarde s’arrête si les deux profils y ont des données.

### US2 — Choisir une source sur une nouvelle instance

- **AC-002 · FR-002** — Une installation Node choisit un dossier, Google Drive, OneDrive ou Amazon S3. Un lot complet est validé et publié, un rejeu conserve les versions et un lot interrompu reprend les objets vérifiés. Un inventaire incomplet ou modifié laisse le corpus publié lisible.

### US3 — Choisir un hébergement et une base

- **AC-003 · FR-003** — Un site et une API séparés continuent à exposer les mêmes routes et sessions. L’origine de l’API provient de la configuration de l’exploitant et les aperçus historiques restent isolés.
- **AC-004 · FR-004** — Le site, l’API et les tâches fonctionnent aussi en installation entièrement Vercel ou Cloudflare. SQLite, PostgreSQL et MariaDB ont une recette d’import, de recherche, de reprise, d’accès et de stockage privé pour chaque combinaison livrée.

## Exigences

- **FR-001** Renommer la marque publique et conserver les références utilisées par les installations existantes.
- **FR-002** Partager les contrôles d’import et la publication entre les quatre nouvelles sources en lecture seule.
- **FR-003** Relier une interface à une API HTTPS configurée au déploiement, et fournir un profil Node complet avec SQLite.
- **FR-004** Ajouter PostgreSQL, MariaDB et les profils d’exécution natifs. Sur Vercel, la base est un service raccordé, y compris pour SQLite.
- **FR-005** Sauvegarder ensemble la base et les originaux d’une installation Node SQLite, historique ou portable.

## Périmètre

Une source active par instance. Le connecteur Work historique demeure disponible avec son protocole. La migration des données existantes vers un autre service ou moteur est hors périmètre.
