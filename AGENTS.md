<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Spec Kit

Le projet utilise Spec Kit. Ses skills sont dans `.agents/skills/`, lus par Codex ;
`.claude/skills/` contient un lien vers chacun pour Claude Code. Modifier seulement
les fichiers de `.agents/skills/`. Codex les appelle avec `$nom`, Claude avec `/nom`.
Pour le travail guidé par spécifications, consulter
`.specify/memory/constitution.md` et `docs/spec-kit.md`. Les documents de
fonctionnalités vont dans `specs/`. Conserver le bloc Next.js ci-dessus.

## Vérifier un changement

- Pendant le travail, lancer les tests qui couvrent le changement, puis
  `npm run typecheck`, `npm run lint` et `npm run format:check`.
- Les tests de `tests/cloud/` utilisent un Worker compilé : lancer
  `npm run build:cloud` avant.
- Avant une livraison, lancer `npm run verify`. `npm run test:portable-matrix`
  demande Docker et couvre les moteurs et les sources du profil portable.
- Sur macOS, des tests d'import réservés à Linux sont ignorés et
  `npm run test:coverage` peut finir juste sous le seuil des fonctions, sans test en
  échec. `npm run verify` s'arrête alors là : lancer séparément les scripts suivants de
  `verify:code` dans `package.json`. Le résultat de la CI fait foi. Ne pas baisser les
  seuils pour contourner cet écart.
- Toute correction de comportement ajoute un test qui échoue sans elle.
- Indiquer les contrôles réellement lancés, ceux qui ont échoué et ceux qui manquent.

## Garder les profils alignés

L'application a trois backends :

- Node historique : `server/app.ts` ;
- Worker Cloudflare historique : il exécute aussi `server/app.ts`, et `worker/` porte
  ce qui lui est propre (stockage, OAuth, MCP, limites) ;
- portable : `server/portable/`, servi par Node, Cloudflare (`worker/portable.ts`) et
  Vercel.

Une protection ajoutée à un seul profil laisse les autres exposés.

Pour tout changement d'accès, de session, de limite, de validation d'entrée, de
reprise après erreur ou de fichier privé :

1. Chercher l'équivalent dans les trois backends et dans les relais `/api/*`.
2. Appliquer le changement partout où le risque existe, ou écrire dans la pull
   request pourquoi un profil n'est pas concerné.
3. Si la règle est observable par HTTP, l'ajouter à
   `tests/helpers/profile-contract.mjs`, exécuté sur les trois backends. Sinon,
   ajouter un test par profil concerné.

## Failles et données privées

- Le dépôt est public. Ne jamais décrire une faille non corrigée dans une issue, une
  pull request, un commit, une branche poussée ou un commentaire. Suivre `SECURITY.md`.
- Garder les rapports et reproductions dans `reports/`, ignoré par Git.
- N'utiliser que des données fictives dans les tests, captures et exemples.
- Pour un audit, suivre `.agents/skills/audit/SKILL.md`.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
