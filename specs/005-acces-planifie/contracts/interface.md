# Contrat d’interface : Réception planifiée et calendrier de publication

- Le calcul de prochaine synchronisation ne crée aucune tâche.
- La publication automatique reste assurée par le backend ; la réception ne la remplace pas.
- La configuration Work est une opération externe, distincte du code testé.
- Work utilise le jeton OAuth du plugin, jamais les clés administrative/Cloudflare dans le prompt ; leur injection concerne seulement le CLI historique.

## Résultats et erreurs

Les critères AC de [la spécification](../spec.md) décrivent les entrées, opérations
et résultats observables. Une réponse invalide ou un refus reste distinct d’une
opération terminée. Les droits sont appliqués côté serveur, pas seulement par
la visibilité des contrôles.

## Sources exactes

- [server/schedule.ts](../../../server/schedule.ts)
- [server/archive.ts](../../../server/archive.ts)
- [server/corpus.ts](../../../server/corpus.ts)
- [scripts/library-sync/core.ts](../../../scripts/library-sync/core.ts)
- [worker/index.ts](../../../worker/index.ts)

Ce contrat documente les interfaces existantes sans renommer leurs champs ni
modifier les codes de réponse. Les tests associés sont dans [validation.md](../validation.md).

## Décision de notification Work

Le résultat de `cahier_corpus_commit` de l’exécution courante pilote la décision.
`status.run.receipt` est un reçu historique : il peut conserver `changed>0` et
`notify=true` alors que l’appel rejoué retourne `notify=false`. Le statut publié
sert à décrire correctement un événement, jamais à rendre nouveau un événement
antérieur. Conserver les preuves sans les annoncer lorsque le résultat est silencieux.

| Événement du passage courant                                        | Résultat attendu                                                              |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `notify=false`, aucun nouveau nettoyage, aucune erreur/intervention | Fin silencieuse, aucun bilan de publication ancienne ni lien de preuve.       |
| `notify=true`                                                       | Un bilan des nouveautés confirmées, sans confondre validation et publication. |
| Nouveau `storage.lastPrune` depuis le statut initial                | Un bilan du nettoyage réellement confirmé, même si le transfert est inchangé. |
| Échec ou intervention nécessaire                                    | Alerte explicite avec code utile et point de reprise ; aucun faux succès.     |

La consigne opérationnelle est conservée dans
[work-corpus-prompt.txt](../../../docs/work-corpus-prompt.txt). Sa validation Work
reste distincte des tests du serveur et de la livraison push/courriel.
