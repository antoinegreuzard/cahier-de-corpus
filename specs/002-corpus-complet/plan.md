# Plan : Transfert, publication et conservation du corpus

**Date** : 31 octobre 2026 · **Spécification** : [spec.md](spec.md)

## Résumé et périmètre

Consolider le contrat existant et sa traçabilité pour `002-corpus-complet`. Il s’agit
d’une reprise documentaire, pas d’une réimplémentation ni d’un déploiement. Les
tâches terminées attestent uniquement les travaux de formalisation de ce lot.

## Contexte technique

Application privée Next.js 16.4.3 / React 19.3.1, TypeScript 7, Node 24, SCSS ;
backend local Node et Worker Cloudflare avec stockage SQLite/Durable Objects.
Les versions verrouillées restent dans package-lock.json. Aucun ajout de
dépendance, migration de données ou changement des interfaces n’est nécessaire.

## Contrôle de constitution

| Principe                    | Application au lot et preuve                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| I — Confidentialité         | Sources de code et fixtures seulement ; droits et refus inclus dans spec.md. Aucun original ni justificatif collecté.           |
| II — Intégrité              | États et provenance séparés ; pas de date, révision ou preuve de mise en service inventée. validation.md distingue les limites. |
| III — Architecture          | Les composants existants listés ci-dessous restent responsables du comportement. Aucun changement de frontière.                 |
| IV — Vérification           | Chaque FR est reliée à AC, US, tâche et preuve ; exécuter test:speckit et les vérifications pertinentes du quickstart.          |
| V — Lecture et exploitation | Liens, droits, horaires et offres gratuites préservés ; validations manuelles externes conditionnelles.                         |

Contrôle avant et après conception documentaire : conforme, aucune dérogation.

## Évolution de la rétention — issue #121

Anticiper la place nécessaire à partir des entrées en attente. L’alarme du
Durable Object partage son calendrier avec la publication et poursuit la purge
en passes bornées. Le statut permet à Work de reprendre un envoi bloqué et
renseigne l’API d’administration. Seuls les octets des copies éligibles sont libérés.

| Principe                    | Preuve prévue                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| I — Confidentialité         | Statut sous les autorisations Work et administrateur existantes. Tests sur fichiers fictifs.                                                |
| II — Intégrité              | La rétention conserve les empreintes, métadonnées et versions. Tests de protection du lot publié et de refus de validation incomplète.      |
| III — Architecture          | Réemploi de SQLite, de l’alarme du Durable Object, du contrat corpus v3 et des composants Next.js existants.                                |
| IV — Vérification           | Tests d’intégration et Worker pour le déficit, la reprise, les quotas, la déduplication et le bilan de stockage de l’API.                   |
| V — Lecture et exploitation | Les téléchargements actifs restent protégés. Horaires de 19 h 30 et 20 h à Paris préservés. Plafonds, stockage et offre gratuite conservés. |

## Sources et structure

### Stockage R2 privé — issue #124

R2 reçoit uniquement les octets avec un binding privé. SQLite conserve les
manifestes, états de publication, métadonnées et versions, ainsi que l’état des
emplacements et réservations. Le Durable Object ordonne les écritures, tient
les compteurs et reprend la copie après interruption. Le serveur local garde
SQLite. La livraison reste désactivée par défaut. La recette synthétique précède
le relevé de compte, le pilote à 1 Gio et la copie complète sous un plafond cible
approuvé. Voir la [procédure de mise en service](../../docs/corpus-r2-rollout.md).

La copie prioritaire du lot visible utilise un curseur dédié par publication.
Le Worker vérifie l'inventaire du lot et relit les objets par plages avant
d'accepter la bascule de cet identifiant par l'administrateur. Le serveur
résout l'identifiant du lot associé à chaque téléchargement et le transmet au
stockage. Les lectures de l'historique gardent leur priorité SQLite et la
copie de ses originaux reprend en lots contrôlés après la bascule du lot visible.

| Principe                    | Preuve prévue                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| I — Confidentialité         | Binding privé, téléchargements authentifiés et actions d’exploitation administrateur. Refus anonymes et lecteur vérifiés. |
| II — Intégrité              | SHA-256 et taille vérifiés avant rattachement. Test d’interruption et rapprochement des versions conservées.              |
| III — Architecture          | Seule la destination des octets change. Contrat Work v3, SQLite transactionnel et accès privé existants préservés.        |
| IV — Vérification           | Tests de budget et du stockage R2 avec des fixtures. Contrôles de compte et de déploiement réel attestés séparément.      |
| V — Lecture et exploitation | Statut des budgets, activation optionnelle, conservation du repli SQLite et du créneau de publication.                    |

### Fichiers

- [server/corpus.ts](../../server/corpus.ts)
- [server/corpus-storage.ts](../../server/corpus-storage.ts)
- [server/corpus-retention.ts](../../server/corpus-retention.ts)
- [server/corpus-reader.ts](../../server/corpus-reader.ts)
- [worker/corpus-transfer.ts](../../worker/corpus-transfer.ts)
- [worker/corpus-r2.ts](../../worker/corpus-r2.ts)
- [server/corpus-r2-budget.ts](../../server/corpus-r2-budget.ts)

Les artefacts associés sont [research.md](research.md), [data-model.md](data-model.md),
[contracts/interface.md](contracts/interface.md), [validation.md](validation.md),
[quickstart.md](quickstart.md), [tasks.md](tasks.md) et la
[checklist de qualité](checklists/requirements.md).

## Séquence de réalisation

1. Relire les sources et les tests, conserver les archives documentaires existantes.
2. Formaliser chaque US et ses exigences, y compris refus et cas limites.
3. Relier les exigences aux tests réellement présents et expliciter les preuves manuelles.
4. Contrôler les prérequis Spec Kit, les liens, la complétude de la matrice et le formatage.

## Validation et limites

Les commandes reproductibles figurent dans quickstart.md. Les tests applicatifs
avaient été validés par `npm run verify` sur d0cc9ff dans cette session ; leur
présence est une preuve disponible, pas une nouvelle exécution pour chaque FR.
Le présent lot documentaire reçoit des contrôles ciblés. Les manipulations de
production, fournisseurs ou tâches Work ne sont pas déclenchées par ce plan.
