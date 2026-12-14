# Modèle documentaire de la recette

Ce modèle décrit des observations et un futur bilan Markdown. Il ne crée ni table,
migration, type applicatif ni nouveau stockage.

## Issue témoin

| Champ                | Règle                                                           |
| -------------------- | --------------------------------------------------------------- |
| dépôt attendu        | `OWNER/REPOSITORY`, immuable pour cette recette                 |
| numéro attendu       | `71`, immuable                                                  |
| lien canonique       | `https://github.example.com/OWNER/REPOSITORY/issues/71`         |
| titre observé        | lu lors de la recette ; correspond au titre de test demandé     |
| description observée | lue et comparée à la demande ; aucune invention                 |
| état observé         | ouvert, fermé ou inconnu si la lecture échoue                   |
| moment d’observation | date réelle du contrôle si consignée ; jamais une date supposée |

Le couple dépôt + numéro identifie l’unique témoin (FR-001/FR-002). Si le contenu
observé contient des données privées, ne pas le recopier dans les artefacts.

## Preuve de recette

Une preuve concerne exclusivement cette issue ; plusieurs observations peuvent
appartenir au même bilan `recette.md`, à produire à l’exécution ultérieure.

| Champ              | Règle                                                                 |
| ------------------ | --------------------------------------------------------------------- |
| contrôle           | identité, visibilité, état initial, fermeture ou relecture finale     |
| méthode            | connecteur, navigateur ou CLI autorisée réellement utilisée           |
| résultat           | vérifié conforme, écart constaté, non vérifié ou non confirmé         |
| observation        | fait effectivement lu, avec référence au témoin                       |
| raison             | requise pour écart, non vérifié ou non confirmé ; expurgée de secrets |
| état final observé | ouvert, fermé ou inconnu, distinct du résultat de consultation        |
| limites            | conversion, dépendances et déduplication de conversion non effectuées |

Une déclaration de création seule n’est pas une observation de visibilité.
La réussite globale exige identité conforme, consultation réussie, bilan consultable
et état fermé confirmé (FR-003 à FR-005).

## Transitions

- Lecture impossible → consultation non vérifiée, état inconnu, aucune mutation.
- Lecture réussie mais identité différente → écart constaté, aucune mutation.
- Identité conforme et issue fermée → conserver fermé, consigner l’observation.
- Identité conforme et issue ouverte → fermeture possible seulement lors de la
  recette autorisée, puis relecture.
- Demande de fermeture avec réponse incertaine → fermeture non confirmée jusqu’à
  relecture ; ne pas répéter la demande avant cette relecture.
- Relecture donnant fermé → fermeture confirmée.
- Relecture donnant ouvert → recette inachevée ; signaler l’écart avant une éventuelle
  nouvelle tentative autorisée.
- Relecture impossible → conserver non confirmé, sans succès global.

Aucune transition ne crée une issue ou ne rouvre le témoin. Aucune transition
d’exécution n’est effectuée pendant la préparation de ce plan.
