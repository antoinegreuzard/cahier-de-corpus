# Plan d'intégration

## Architecture

Le navigateur utilise `POST /auth/key` ou `POST /auth/admin-key`, deux Route
Handlers Next.js sur Vercel, hors du relais externe `/api/*`. Le SDK `botid`
1.5.12 initialise les chemins dans `instrumentation-client.ts`. `withBotId`
conserve les réécritures applicatives et ajoute celles du SDK installé.
La politique CSP à nonce et `strict-dynamic` permet le chargement dynamique
initié par le JavaScript autorisé ; les ressources restent de même origine.
Les routes techniques BotID sont exclues du proxy CSP de pages pour conserver
leurs propres en-têtes (notamment les cadres de même origine).

`CAHIER_BOTID_ENABLED=true` à la construction et à l'exécution active le client
et `checkBotId` Basic côté serveur. Le SDK ne peut pas utiliser son contournement
de développement quand le contrôle est activé. Un refus ou une erreur n'est
jamais relayé au Worker.

Une clé de relais dédiée de 32 octets (64 caractères hexadécimaux) signe la méthode,
la route backend, le SHA-256 de la clé soumise et l'horodatage. La preuve HMAC-SHA256
n'est transportée qu'entre serveurs, via HTTPS. Le backend la vérifie dans les
handlers de session, donc aussi pour les routes avec slash final. Elle expire
en 30 secondes avec une tolérance d'horloge future de 5 secondes. Elle n'est pas
à usage unique : un rejeu pendant ce délai reste lié à la même clé et route et
requiert encore la clé valide. Aucune preuve n'est envoyée au navigateur.

Le Worker exige cette preuve avec `CAHIER_BOTID_REQUIRED=true`. Le secret
`CAHIER_BOTID_SECRET` est distinct des clés de consultation/administration,
partagé uniquement entre les serveurs du même environnement. Aucun `NEXT_PUBLIC`
ne contient de secret. Le flag public est dérivé de la configuration serveur.
La rotation du secret invalide immédiatement les preuves précédentes.

Le relais borne les corps à 4 Kio, impose JSON et une origine identique,
reconstruit les en-têtes sortants, interdit les redirections et limite le temps
d'attente de BotID (8 secondes) et du backend (10 secondes). Il transmet les cookies de session sans stocker les clés.
Les anciennes routes restent utilisables pour GET/DELETE ; POST exige la preuve
une fois la protection activée. Les outils de préproduction restent compatibles
pendant la phase désactivée et doivent utiliser le relais lors de la recette active.

## Constitution

1. Confidentialité : secrets distincts, aucune journalisation des clés/preuves,
   réponses sans cache, autorisations Cloudflare inchangées. Tests de refus et cookies.
2. Intégrité : aucune modification des documents, du corpus ou des publications.
3. Architecture : exception justifiée pour deux petits POST de connexion sur
   Vercel, car le SDK serveur dépend du contexte de requête Vercel. Les fichiers
   et autres API restent des relais directs. Dépendance officielle nécessaire.
4. Vérification : tests unitaires de preuve/relais, intégration sessions, Cloudflare,
   navigateur, routage du build, puis `npm run verify`. Les vrais verdicts BotID
   et l'OIDC nécessitent une Preview Vercel ; les tests locaux ne les certifient pas.
5. Exploitation : Basic imposé, aucune offre payante ni configuration de production
   modifiée. Activation et retour arrière coordonnés dans `docs/botid.md`.

## Références consultées

- Guides Next.js installés : instrumentation-client, route-handlers, rewrites, proxy.
- https://vercel.com/docs/botid/get-started
- https://vercel.com/docs/botid/advanced-configuration
- https://developers.cloudflare.com/workers/best-practices/workers-best-practices/
