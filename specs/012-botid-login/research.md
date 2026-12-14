# Recherche

Le SDK BotID 1.5.12 installé dépend du contexte Vercel et de l'OIDC côté serveur ;
il ne peut être simplement appelé depuis le Worker existant. Son wrapper
`withBotId` ajoute les ressources de challenge sous un préfixe fixe. Son client
charge le script dynamiquement avant l'envoi des requêtes configurées.

Le choix de deux Route Handlers hors `/api/*` évite de changer l'ordre des
réécritures externes et préserve les gros fichiers. Une preuve signée entre
serveurs est nécessaire puisque le Worker reste joignable directement. Une
preuve de courte durée liée à la clé évite un nouveau stockage ou schéma SQL.
Les références officielles et le contrôle de constitution figurent dans le plan.
