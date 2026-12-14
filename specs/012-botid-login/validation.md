# Validation

Les tests locaux ne remplacent pas la recette distante du SDK Vercel.

- FR-001 / AC-001 : tests/unit/botid.test.mjs, tests/cloud/botid.test.mjs.
- FR-002 / AC-002 : tests/unit/botid.test.mjs.
- FR-003 / AC-003 : tests/unit/botid.test.mjs, tests/integration/botid.test.mjs, tests/cloud/botid.test.mjs.
- FR-004 / AC-004 : tests/integration/botid.test.mjs.
- FR-005 / AC-005 : tests/deployment/vercel.test.mjs.
- FR-006 / AC-006 : tests/integration/botid.test.mjs, tests/unit/botid.test.mjs.
- FR-007 / AC-007 : tests/unit/botid.test.mjs.

## Recette Preview BotID

Suivre `docs/botid.md` : vrais verdicts sans bypass, OIDC, CSP, connexion lecteur
et administrateur, refus scripté et accès direct Worker, OAuth et MCP.
Cette recette reste à effectuer après configuration d’une Preview dédiée.

## Résultats locaux — 31 octobre 2026

`npm run verify` a réussi : audit npm sans vulnérabilité, génération des types,
TypeScript, ESLint, Prettier, 174 tests Node, 37 tests Cloudflare, 47 tests navigateur
sur Node, 47 sur Cloudflare et 45 tests de déploiement. Le passage instrumenté
`coverage:full` inclus a également réussi. Les seuils Node existants restent
respectés (98,69 % lignes, 94,54 % branches, 98,71 % fonctions).

Les nouveaux tests couvrent la preuve HMAC, les refus et erreurs du relais,
le délai maximal du service, le niveau Basic transmis au SDK même en mode
développement, les cookies/rôles, les appels directs et les limites de tentatives.
La recette Preview BotID reste distincte et non exécutée : aucun secret de
production, flag de protection ni réglage OIDC n'a été modifié par ce lot.
