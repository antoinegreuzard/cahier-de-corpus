# Protection BotID des connexions par clé

Branche : `feat/botid-login`. Créée le 31 octobre 2026.

## Besoin et scénarios

### US1 — Connexion humaine (P1)

Un lecteur ou administrateur autorisé peut se connecter par clé sans CAPTCHA visible.
Une validation antiautomatisation ne donne aucun droit : la clé et les restrictions
existantes doivent encore être vérifiées.

Acceptation : une demande validée avec une clé correcte ouvre la même session
qu'auparavant ; une clé erronée reste refusée et soumise aux limites de tentatives.

### US2 — Refus du contournement (P1)

Après activation complète, un appel direct au backend ne peut ouvrir une session
par clé sans validation antiautomatisation. Une preuve falsifiée, expirée ou
réutilisée pour une autre clé ou un autre endpoint est refusée.

Acceptation : tous ces cas échouent sans créer de cookie de session, y compris
sur la route administrateur et les variantes avec slash final.

### US3 — Continuité des usages (P2)

La connexion par compte, la lecture, la déconnexion, le connecteur Work, les
imports et publications programmées restent disponibles sans contrôle BotID.
Les environnements locaux fonctionnent sans service distant.

## Exigences

- **FR-001** : vérifier les deux formulaires de connexion par clé avec BotID Basic.
- **FR-002** : refuser les robots détectés et les vérifications indisponibles, avec
  un message permettant de réessayer, sans révéler de secret.
- **FR-003** : vérifier la preuve côté backend avant toute ouverture de session.
- **FR-004** : conserver droits, révocation, cookies privés et limite de tentatives.
- **FR-005** : ne modifier ni les relais de fichiers ni les parcours OAuth/MCP.
- **FR-006** : fournir une activation progressive, un retour arrière documenté et
  une validation en environnement isolé avant la production.
- **FR-007** : ne pas activer Deep Analysis ni changer d'abonnement.

## Critères de succès

- SC-001 : tous les refus US2 sont couverts par des tests automatisés.
- SC-002 : les parcours de connexion/déconnexion fonctionnent sur les backends
  local et Cloudflare simulé, avec les mêmes rôles et cookies.
- SC-003 : aucune clé, preuve signée ou donnée privée n'est exposée par la réponse
  du relais, ni enregistrée dans les journaux applicatifs.

## Hypothèses et exclusions

La demande porte sur une PR, sans activation en production. La protection reste
optionnelle pendant le déploiement coordonné ; elle n'est effective contre
l'accès direct qu'après activation de l'exigence côté Worker. Les robots
sophistiqués ne sont pas garantis détectables par Basic. OAuth, actions déjà
authentifiées et filtrage global des visiteurs sont hors périmètre.

## Acceptation traçable

- **AC-001 · FR-001** : les deux formulaires appellent le relais Basic et obtiennent
  une session uniquement avec une clé autorisée.
- **AC-002 · FR-002** : robot, verdict incomplet et exception produisent un refus
  sans appel backend ni cookie.
- **AC-003 · FR-003** : accès direct, preuve expirée, modifiée ou pour une autre
  clé/route sont refusés ; une preuve valide permet de vérifier la clé.
- **AC-004 · FR-004** : lecteur et administrateur gardent leurs rôles, cookies et
  déconnexion ; onze clés erronées validées déclenchent le rate limit existant.
- **AC-005 · FR-005** : le manifeste conserve les relais API/fichiers ; OAuth/MCP
  et leurs suites existantes continuent de passer.
- **AC-006 · FR-006** : flags absents gardent le mode local ; secret absent avec
  exigence active refuse la connexion ; recette et restauration sont documentées.
- **AC-007 · FR-007** : le niveau demandé par le SDK est explicitement Basic et
  aucune configuration payante n'est modifiée.
