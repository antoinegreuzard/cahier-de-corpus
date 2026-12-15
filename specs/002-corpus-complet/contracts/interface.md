# Contrat d’interface : Transfert, publication et conservation du corpus

- Le transfert v3 suit begin → file/pack → commit → publication ; commit n’est pas une publication.
- Lecture privée par chemin, instantané et membre ZIP ; les octets purgés donnent une indisponibilité explicite.
- Publication manuelle administrative uniquement pour le dernier lot complet.

## Résultats et erreurs

Les critères AC de [la spécification](../spec.md) décrivent les entrées, opérations
et résultats observables. Une réponse invalide ou un refus reste distinct d’une
opération terminée. Les droits sont appliqués côté serveur, pas seulement par
la visibilité des contrôles.

## Stockage et reprise de transfert

`cahier_corpus_begin` et `cahier_corpus_status` retournent l’état de reprise dans
`storage`. Le bilan complet figure dans `corpusStorage` via `GET /api/admin/status`
pour le panneau **Stockage du corpus**.
Toutes les quantités d’espace sont exprimées en octets.

| Champs de `storage`                                  | Signification                                                                                                                                               |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fileLimit`, `fileBytes`                             | Plafond applicatif des originaux et sa consommation, réservations incluses.                                                                                 |
| `storedBytes`, `reservedBytes`, `freeBytes`          | Originaux stockés, place réservée aux envois et capacité restante sous le plafond des fichiers.                                                             |
| `recoverableBytes`, `protectedBytes`                 | Octets stockés éligibles à la rétention ou protégés. Comptage par empreinte unique dans le bilan administratif.                                             |
| `databaseLimit`, `databaseBytes`                     | Plafond applicatif et volume de SQLite, qui comprend les fichiers, les métadonnées et les index.                                                            |
| `lastPrune`, `totalPruned`                           | Dernière passe (`at`, `contents`, `bytes`) et cumul des passes automatiques (`contents`, `bytes`).                                                          |
| `cleanup.state`                                      | `idle`, `running`, `daily-quota` ou `capacity`.                                                                                                             |
| `cleanup.deficitBytes`, `cleanup.targetDeficitBytes` | Déficit bloquant d’une opération. Le bilan administratif indique aussi le volume manquant sous la cible de rétention après épuisement des copies éligibles. |
| `cleanup.retryAt`, `cleanup.quotaCode`               | Date de la prochaine reprise et code de quota, lorsqu’ils sont disponibles.                                                                                 |

Après `CORPUS_RETENTION_RETRY_REQUIRED`, relire le statut de la même session et
attendre le progrès du nettoyage. Rejouer l’opération dès que la place le permet,
y compris après trois tentatives. Si `begin` attend, utiliser un statut sans
`runId`, puis relancer avec le même inventaire cohérent. Un quota journalier
impose une reprise après renouvellement. `CORPUS_STORAGE_BUDGET_REACHED` avec
déficit persistant appelle un signalement de capacité. Une projection au-delà
de la cible seule peut coexister avec l’admission des envois qui tiennent sous
les plafonds. Le nouveau bilan ne change ni `schema_version: 3` ni les critères
de validation du lot. Voir [le protocole Work](../../../docs/work-corpus-prompt.txt).

## Stockage R2 privé

Les mêmes opérations Work valident l’identité, la taille et le SHA-256 avant
le rattachement au lot. Le téléchargement conserve les chemins et contrôles
de session du site. L’activation dépend d’une configuration explicite du
Worker et du binding privé `CORPUS_R2`.

L’administrateur consulte la phase, l’inventaire et les compteurs via
`GET /api/admin/corpus-r2`. `POST /api/admin/corpus-r2` accepte les actions
`copy`, `cutover`, `cutover-published`, `prefer-sqlite`, `rollback-publication` et
`resume-publication`. `copy` vérifie au plus un objet à chaque appel et se
rejoue en reprenant le rapprochement. En phase `pilot`, il se limite aux deux
identifiants configurés du lot actuellement publié. `cutover` s’appuie sur le pilote publié
et le rapprochement de toutes les références conservées. Le statut
`publishedMigration` décrit l'inventaire et les contrôles de lecture du lot
publié lorsque la priorité est activée. Après vérification des téléchargements,
`cutover-published` accepte le `runId` du lot effectivement publié et vérifié.
Le statut `publishedReadPreference` indique la source prioritaire de ce lot.
Pour le retour arrière, fournir le `runId` de repli indiqué par le statut. Voir la
[procédure d’exploitation](../../../docs/corpus-r2-rollout.md).

## Sources exactes

- [server/corpus.ts](../../../server/corpus.ts)
- [server/corpus-storage.ts](../../../server/corpus-storage.ts)
- [server/corpus-retention.ts](../../../server/corpus-retention.ts)
- [server/corpus-reader.ts](../../../server/corpus-reader.ts)
- [worker/corpus-transfer.ts](../../../worker/corpus-transfer.ts)
- [worker/corpus-r2.ts](../../../worker/corpus-r2.ts)
- [server/corpus-r2-budget.ts](../../../server/corpus-r2-budget.ts)

Les tests associés sont dans [validation.md](../validation.md).
