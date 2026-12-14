# Recherche : recette de l’issue GitHub #71

## Sources et méthode

Sources lues sur `011-test-issue-github` : [spécification](spec.md),
[constitution](../../.specify/memory/constitution.md), [guide Spec Kit](../../docs/spec-kit.md),
skill `.agents/skills/speckit-plan/SKILL.md`, configuration des extensions et
PR #72.
Une recherche déléguée en lecture seule a confronté les décisions aux exigences.
Aucune vérification de recette ni mutation de #71 n’a été effectuée.

## Décisions

### 1. Identité du témoin

**Décision** : utiliser exclusivement
`https://github.example.com/OWNER/REPOSITORY/issues/71`. Comparer dépôt,
numéro, titre de test et description avec la demande source lors de la recette.

**Raison** : FR-001/FR-002 imposent le témoin existant et zéro nouvelle création.
Le titre et la description doivent être observés, jamais reconstitués de mémoire.

**Alternatives considérées** : création d’un second témoin, recherche approximative
par titre ou remplacement dans un autre dépôt ; rejetés car ils changent l’identité.

### 2. Interfaces et dépendances

**Décision** : consultation par connecteur GitHub autorisé ; navigateur GitHub ou
CLI déjà authentifiée utilisables selon disponibilité. Aucune API applicative,
installation supplémentaire ou automatisation n’est nécessaire.

**Raison** : GitHub fournit déjà lecture et fermeture ; la constitution III
demande une solution simple. L’accès réel sera vérifié à l’exécution.

**Alternatives considérées** : ajouter un service ou convertir des tâches avec
l’extension ; disproportionné et hors périmètre. Une création par connecteur
n’exerce pas le parcours de conversion de l’extension.

### 3. Résultats et preuves

**Décision** : séparer consultation, conformité d’identité et état de fermeture.
Un bilan ultérieur référencera les observations, leur résultat et leurs limites ;
sa destination prévue est `specs/011-test-issue-github/recette.md`.

**Raison** : FR-003/FR-004 et constitution II interdisent les bilans inventés.
Le plan ne crée pas de bilan de succès anticipé. Ne conserver qu’un résumé public
fictif et les références nécessaires, sans recopier un contenu privé.

**Alternatives considérées** : « test OK » global ou accusé de réception seul ;
insuffisants pour distinguer consultation réussie et fermeture non confirmée.

### 4. Reprise et échecs

**Décision** : en cas de refus, indisponibilité ou identité différente, arrêter les
mutations et consigner une raison observable. Relire après une fermeture, et avant
toute répétition si son résultat est incertain. Préserver une issue déjà fermée.

**Raison** : les cas limites de la spécification imposent une reprise sans doublon
ni réouverture ; un résultat inconnu reste non confirmé.

**Alternatives considérées** : réessai aveugle, nouvelle création ou réouverture ;
rejetés car ils altèrent l’état sans preuve nécessaire.

### 5. Portée de validation

**Décision** : couvrir la création déjà réalisée et la visibilité du témoin ;
identifier comme non effectués conversion des tâches, ordre des dépendances et
déduplication de conversion.

**Raison** : FR-005/SC-003. La PR signale aussi un correctif de déduplication à
reporter avant une future conversion ; cette conversion n’est pas demandée ici.

**Alternatives considérées** : corriger immédiatement le skill de conversion ou
déclarer toute l’extension validée ; cela dépasserait la planification autorisée.

### 6. Contrôles proportionnés

**Décision** : vérifier chemins, formatage, liens et invariants des documents ;
prévoir la recette GitHub dans le quickstart sans l’exécuter maintenant.

**Raison** : constitution IV. Les tests applicatifs, navigateur et déploiement ne
sont pas pertinents pour une conception sans changement produit. Les contrôles
existants de `npm run verify` et leurs seuils restent inchangés.

**Alternatives considérées** : ajouter une suite miroir de la prose, lancer une
recette de production ou masquer l’absence de tâches dans la couverture ; rejetés.
Ce jalon documentaire est désormais décrit dans [tasks.md](tasks.md) et
[validation.md](validation.md) ; la recette opérationnelle reste ultérieure.

## Résolution

Les inconnues de conception sont résolues. L’état courant de l’issue et les
permissions effectives sont des observations à recueillir lors de la recette,
avec traitement explicite des échecs ; ils ne sont pas supposés réussis.
