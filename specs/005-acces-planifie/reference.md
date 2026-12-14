# Accès du transfert planifié

> Référence fonctionnelle migrée depuis `docs/scheduled-access.md` le 31 octobre 2026.
> Les états et preuves datés ci-dessous sont conservés ; cette migration ne valide
> ni une nouvelle implémentation ni une mise en service. Voir [le catalogue](../README.md).

Pour l’extension à tous les fichiers et la gestion d’un transfert terminé après
20 h, voir [Corpus complet](../002-corpus-complet/spec.md). Le contrat ci-dessous concerne les
quatre documents historiques.

Le [connecteur Work](../003-connecteur-work/spec.md) utilise les accès ci-dessous. Le tester avec un dossier et un Worker de démonstration avant de planifier.

| Accès                          | Usage                                                   |
| ------------------------------ | ------------------------------------------------------- |
| Bibliothèque native de Work    | Lire les quatre originaux du dossier personnel exact    |
| Session administrateur du site | Consentir à la connexion du plugin                      |
| Jeton OAuth limité du plugin   | Vérifier les exports et préparer les nouvelles versions |

Les clés administrative et Cloudflare restent dans leurs magasins de secrets. Work utilise l’autorisation OAuth du connecteur. La [connexion OAuth au site](../006-connexion-comptes/spec.md) reste une opération distincte.

Le registre est conservé avec les originaux dans le Durable Object, sans dépendre
du dossier temporaire d’une tâche. Les reçus et les imports sont atomiques.

La réception Work et la publication restent distinctes. Confirmer le fuseau et deux passages sur des données fictives avant de mettre en service la planification.
