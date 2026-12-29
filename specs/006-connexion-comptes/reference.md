# Connexion GitHub ou Google

> Référence fonctionnelle migrée depuis `docs/account-login.md` le 31 octobre 2026.
> Les états et preuves datés ci-dessous sont conservés ; cette migration ne valide
> ni une nouvelle implémentation ni une mise en service. Voir [le catalogue](../README.md).

Les deux fournisseurs sont activables indépendamment. Les boutons apparaissent seulement lorsque le fournisseur est entièrement configuré côté serveur. L’adresse administrative autorisée est `admin@example.org` ; elle doit être vérifiée par le fournisseur. Les autres comptes Google nécessitent une autorisation explicite en consultation dans l’administration. GitHub reste réservé au compte administrateur.

## Préparer des accès en consultation

Pour préparer un accès, ouvrir **Gérer les archives → Accès en consultation** avec le compte ou la clé administrateur. Aucun lecteur supplémentaire n’est créé automatiquement.

- **Compte Google** : saisir l’adresse exacte, puis choisir **Autoriser le compte**. La personne utilisera le bouton Google habituel. Son adresse doit être vérifiée par Google ; son identifiant stable est lié à l’autorisation dès la première connexion. Si l’application OAuth Google est encore en mode **Test**, ajouter aussi cette adresse aux utilisateurs de test dans Google Auth Platform. Préparer une autorisation ne configure pas le fournisseur et n’envoie pas de courriel.
- **Clé individuelle** : donner un nom permettant d’identifier son destinataire, puis choisir **Créer une clé**. Copier et conserver la valeur affichée avant de quitter la page. La transmettre personnellement au destinataire, qui utilisera **Clé d’accès** sur l’écran de connexion. Le serveur conserve uniquement une empreinte SHA-256 d’une clé aléatoire de 256 bits ; la valeur ne peut pas être récupérée plus tard. En cas de perte, créer une autre clé et révoquer la précédente.
- **Révocation** : utiliser le bouton de la ligne concernée puis confirmer. Toute nouvelle connexion et toute requête d’une session liée à cet accès sont alors refusées. Les autres lecteurs et l’administrateur restent connectés. Réautoriser une adresse crée une nouvelle autorisation et ne réactive jamais ses anciennes sessions. Les documents déjà téléchargés ne peuvent pas être rappelés.

Les lecteurs peuvent consulter et télécharger les archives publiées, leurs versions et le corpus. Ils ne peuvent ni importer, ni publier, ni administrer les accès. Ces autorisations portent sur l’ensemble des archives accessibles en consultation, sans restriction par dossier. La liste et ses métadonnées sont réservées à l’administrateur ; aucun secret n’est inclus dans les exports documentaires, les pages serveur ou les listes d’accès.

La limite est de **100 accès individuels actifs**. La liste affiche les accès actifs et les révocations les plus récentes, jusqu’à 200 lignes. Les clés administrateur et de consultation historiques restent inchangées ; cette dernière reste un accès partagé distinct, à ne pas confondre avec une clé individuelle révocable. Aucun changement des applications OAuth, des tâches Work ou des offres d’hébergement n’est nécessaire pour créer ces clés.

En préproduction, la gestion des clés et des autorisations se teste avec les données fictives. OAuth réel y reste désactivé : une autorisation Google préparée ne permet pas une connexion Google dans cet environnement.

## GitHub : chemin le plus court

1. Connectez-vous au compte GitHub qui possède l’adresse **vérifiée** `admin@example.org` ; vérifiez-la dans [Settings → Emails](https://github.com/settings/emails).
2. Ouvrez [New OAuth App](https://github.com/settings/applications/new).
3. Renseignez le nom affiché de votre instance, **Cahier de corpus** par défaut. Utilisez son adresse pour la homepage, par exemple `https://corpus-demo.example.com`, et indiquez le rappel correspondant dans **Authorization callback URL**.

   ```text
   https://corpus-demo.example.com/api/auth/github/callback
   ```

4. Enregistrez l’application et générez son client secret. Saisissez l’identifiant et ce secret directement dans les paramètres du Worker décrits ci-dessous. Ne les envoyez pas dans un chat.

Seuls les scopes `read:user user:email` sont demandés, sans accès aux dépôts. L’adresse peut être privée sur GitHub : elle est lue avec le scope email, puis vérifiée côté serveur.

## Google

1. Dans Google Auth Platform, choisissez ou créez un projet pour votre instance de Cahier de corpus. [Google Auth Platform](https://console.cloud.google.com/auth/overview)
2. Renseignez le nom et l’adresse d’assistance dans **Branding**. Configurez l’audience adaptée à votre compte ; pour une application externe en test, ajoutez `admin@example.org` comme utilisateur de test.
3. Dans **Clients**, créez un client OAuth de type **Web application**. Ajoutez cette **Authorized redirect URI** exacte :

   ```text
   https://corpus-demo.example.com/api/auth/google/callback
   ```

4. Seuls `openid` et `email` sont utilisés. Aucun accès Gmail, Drive ou Library n’est demandé. Saisissez le client ID et le client secret côté Worker.

Ce parcours utilise une redirection serveur. Les secrets restent côté serveur. Pour ouvrir l’accès au-delà des utilisateurs de test, suivez les exigences affichées par Google. Cahier de corpus autorise uniquement les adresses approuvées pour l’administration ou la lecture.

## Paramètres Cloudflare

Dans **Workers & Pages**, sélectionnez le Worker de votre instance puis ouvrez **Settings → Variables and Secrets**. Utiliser le type **Secret** pour les deux `CLIENT_SECRET`. Les identifiants clients et l’adresse autorisée peuvent être des variables texte ou des secrets. Les configurations Wrangler du dépôt contiennent `keep_vars: true` pour conserver les variables texte ajoutées dans le dashboard lors des déploiements suivants, et `scripts/deploy-worker.ts` l’ajoute à une configuration privée qui ne le définit pas. Avec une commande `wrangler deploy` directe, vérifier que la configuration privée contient cette ligne : sans elle, Wrangler supprime ces variables et l’API ne démarre plus si seul un `CLIENT_SECRET` subsiste. Les valeurs restent côté Worker et ne doivent pas être préfixées par `VITE_`.

| Nom                    | Valeur                                  |
| ---------------------- | --------------------------------------- |
| `OAUTH_ADMIN_EMAIL`    | `admin@example.org`                     |
| `GITHUB_CLIENT_ID`     | Client ID de l’OAuth App GitHub         |
| `GITHUB_CLIENT_SECRET` | Client secret de cette même application |
| `GOOGLE_CLIENT_ID`     | Client ID du client web Google          |
| `GOOGLE_CLIENT_SECRET` | Client secret de ce même client         |

Vous pouvez commencer par GitHub seul : laisser alors les deux paramètres Google absents. Les paramètres d’un fournisseur doivent être enregistrés ensemble. Ne pas mettre en service une configuration partielle : elle est refusée au démarrage. Le dashboard peut créer une nouvelle version lors de l’enregistrement ; coordonner sa mise en service avec le déploiement approuvé du code.

La configuration `PUBLIC_APP_ORIGIN` de l’instance doit correspondre à l’origine du site, par exemple `https://corpus-demo.example.com`, sans slash final. Les callbacks passent par le relais `/api/*` de Vercel, afin que le cookie soit enregistré sur le domaine du site. Les sessions sont stockées dans SQLite sur Cloudflare. Les tentatives OAuth sont transportées dans un état chiffré et authentifié, lié au navigateur et valable dix minutes, sans allocation serveur lors des démarrages anonymes. La clé de chiffrement est dérivée avec séparation de domaine de la clé backend existante ; elle ne quitte jamais le backend. Seuls les états ayant abouti à une authentification autorisée laissent un marqueur à usage unique en SQLite jusqu’à expiration. Les anciens états restent acceptés pendant leur validité. Les parcours et sessions survivent au redémarrage du Worker.

Après validation du fournisseur, le callback sert une courte page HTML non mise en cache qui ouvre automatiquement le carnet. Cette étape termine la navigation provenant de Google ou GitHub avant le rendu serveur : le cookie `cahier_session` conserve `HttpOnly`, `Secure` et `SameSite=Strict` et accompagne la première requête du carnet, sans rechargement manuel. La page ne contient ni code OAuth ni jeton, interdit les scripts et n’envoie aucun référent. Une redirection HTML immédiate fonctionne aussi sans JavaScript, avec un lien de secours.

`CAHIER_ADMIN_TOKEN` et `CAHIER_VIEWER_TOKEN` restent les clés d’application existantes. Ne pas les remplacer par un client secret ou par un jeton API Cloudflare. Les scripts d’import continuent à utiliser `CAHIER_ADMIN_TOKEN` vers le seul hôte du backend autorisé.

## Vérification après activation

Ouvrir le site dans une nouvelle fenêtre privée, choisir le fournisseur, vérifier que le compte attendu atteint l’administration, recharger sans voir le formulaire de clé, puis se déconnecter. Un autre compte doit être refusé. Une tentative expire après dix minutes ; recommencer depuis le site si elle a expiré.

Le serveur utilise OAuth Authorization Code avec PKCE, un état à usage unique lié au navigateur et, pour Google, un nonce ainsi que la validation de signature, d’émetteur et d’audience du jeton d’identité. Aucun jeton du fournisseur n’est conservé. L’identité de l’administrateur reste enregistrée par fournisseur, indépendamment des lecteurs ; un changement volontaire de compte administrateur nécessite une migration explicite de cet enregistrement. Chaque autorisation Google de consultation possède sa propre identité liée. Les autorisations sont revérifiées après le retour du fournisseur et à chaque requête authentifiée, sans cache partagé.

Les autorisations utilisent la table SQLite `reader_grants`, et leurs sessions Cloudflare la table distincte `reader_sessions`. Les tables administrateur existantes restent intactes. Après un retour à un ancien Worker, celui-ci ignore ces nouvelles sessions plutôt que de leur accorder un accès sans contrôle de révocation. La remise en service de la version compatible retrouve les autorisations enregistrées.

Activer ou modifier la configuration OAuth invalide les sessions Cloudflare précédentes : se reconnecter une fois. Les applications ChatGPT et Claude déjà autorisées sont refusées en même temps : reconnecter chacune depuis la nouvelle session administrateur. Tant qu’OAuth n’est pas configuré, les sessions par clé et les applications autorisées conservent leur validité habituelle.

Un départ de connexion n’est pas limité et n’écrit rien. Les retours sans état valide ont leur propre limite par adresse et ne bloquent pas une connexion en cours. Un état valide permet trois échanges avec le fournisseur, dans la limite de 300 par minute et par adresse. Derrière une interface séparée, les visiteurs partagent cette dernière limite ; la connexion par clé n’en dépend pas.

Le connecteur Work conserve son adresse MCP sur le Worker de l’instance et son émetteur. Ses jetons restent valides tant que les clés privées et la configuration OAuth ne changent pas. Sa page de consentement utilise l’origine publique du site. Le changement de sous-domaine ne nécessite pas de recréer le connecteur ni les tâches. Une nouvelle connexion au site est nécessaire, car les cookies de l’ancien domaine ne sont pas transférés. Ne pas utiliser des cookies de session ChatGPT comme secrets d’automatisation.

Références : [GitHub OAuth Apps](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps), [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect), [oauth4webapi](https://github.com/panva/oauth4webapi).

La transition de succès utilise une carte compacte « Ouverture du carnet… », sans délai artificiel. Son indicateur CSS respecte la réduction des animations et le lien « Accéder au carnet » reste accessible au clavier si la redirection est bloquée. Les styles sont limités à `.connection-return` afin de préserver les formulaires de consentement Work. La validation du compte et la création de session restent entièrement côté serveur.
