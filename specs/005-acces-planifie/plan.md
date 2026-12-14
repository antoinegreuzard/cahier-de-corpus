# Plan : Réception planifiée et calendrier de publication

**Date** : 31 octobre 2026 · **Spécification** : [spec.md](spec.md)

## Résumé et périmètre

Consolider le contrat existant et sa traçabilité pour `005-acces-planifie`. Il s’agit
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

## Sources et structure

- [server/schedule.ts](../../server/schedule.ts)
- [server/archive.ts](../../server/archive.ts)
- [server/corpus.ts](../../server/corpus.ts)
- [scripts/library-sync/core.ts](../../scripts/library-sync/core.ts)
- [worker/index.ts](../../worker/index.ts)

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

## Correction opérationnelle des notifications — 31 octobre 2026

La demande autorise la correction de la règle de notification de la tâche Work
existante. Préciser dans `docs/work-corpus-prompt.txt` la priorité du reçu courant :
`notify=false` et absence de nouveau nettoyage/échec/intervention imposent le
silence, même si un ancien reçu conserve changed>0 ou si le lot était déjà publié.
Ne pas annoncer de progression avant de savoir si une notification est nécessaire.
Conserver les preuves sans les annoncer dans le cas silencieux. Reporter uniquement
cette règle dans la tâche existante, préserver calendrier, accès et corpus, puis
vérifier une exécution réelle. Aucune modification du serveur n’est nécessaire.

Contrôle de constitution : aucune source ni permission modifiée ; aucune preuve
réelle dans Git ; reçu et publication restent distincts ; validation par rejeu
Work et tests existants du contrat ; horaire et tâches de recherche préservés.
Les canaux push/courriel restent une limite tant que leur livraison n’est pas
observée. Ne pas fabriquer un échec de production pour tester une alerte.

### Reprise de la recette des canaux et du démarrage

Le dernier rejeu de 14 min 43 s confirme la fin sans réponse finale ni incident
signalé. La lecture macOS a ensuite révélé les notifications ChatGPT désactivées :
leur absence antérieure ne démontre donc pas le filtrage. L'utilisateur les a
autorisées. Vérifier les conditions du canal, un témoin positif puis un rejeu
silencieux avant de clore T009 ; distinguer un test fictif du canal d'un événement
réel du corpus. Tout contrôle fictif est identifié comme tel, sans écrire dans
la Bibliothèque ni provoquer une panne de production. Restaurer les éventuels
réglages temporaires du partage d'écran après le test.

Pour les messages de démarrage, ajouter en tête du prompt une instruction de
commencer directement par les outils. Préserver toute la procédure et les
exceptions de notification. Relire le prompt sauvegardé puis observer un passage
entier : ne pas assimiler une modification de consigne à un résultat prouvé, ni
les intitulés d'appels automatiques à des commentaires rédigés.
