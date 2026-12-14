# Spécification : recette d’une issue GitHub de test

**Branche** : `011-test-issue-github`

**Création** : 2026-10-31

**Statut** : Recette terminée dans son périmètre ; voir [le bilan](recette.md).

**Demande** : préparer la spécification de l’issue #71 depuis main à jour, selon la [constitution](../../.specify/memory/constitution.md).

## Scénarios utilisateur et validation

### US1 — Identifier l’issue créée pour la recette (Priorité : P1)

En tant que responsable du dépôt, je veux retrouver une issue clairement identifiée
comme test afin de vérifier que la création demandée a bien eu lieu dans le bon dépôt.

**Pourquoi cette priorité** : c’est l’objectif explicite de l’issue #71 ; un résultat
consultable permet de distinguer une création réelle d’une simple annonce.

**Test indépendant** : consulter l’issue par son lien et comparer son dépôt, son
numéro, son titre et sa description avec la demande initiale.

**Scénarios d’acceptation** :

- **AC-001 · FR-001** — Étant donné la demande de test dans `OWNER/REPOSITORY`, lorsque le responsable consulte le résultat, alors il retrouve l’issue #71 dans ce dépôt avec son titre de test et sa description.
- **AC-002 · FR-002** — Étant donné que l’issue #71 existe déjà, lorsque la recette est reprise, alors elle utilise cette issue sans créer un second témoin.
- **AC-003 · FR-003** — Étant donné un accès indisponible ou refusé, lorsque la consultation échoue, alors le résultat est indiqué comme non vérifié avec la raison observable, sans annoncer un succès.

### US2 — Terminer la recette et conserver sa portée (Priorité : P2)

En tant que responsable du dépôt, je veux consigner ce qui a été vérifié puis
fermer l’issue de test afin de conserver une preuve lisible sans encombrer le suivi.

**Pourquoi cette priorité** : la clôture termine la recette sans assimiler le test
à une nouvelle fonctionnalité de Lettre Maria.

**Test indépendant** : depuis l’issue existante, vérifier sa visibilité, consigner
le résultat et constater son état fermé à la fin de la recette.

**Scénarios d’acceptation** :

- **AC-004 · FR-004** — Étant donné une consultation réussie, lorsque la recette est terminée, alors la preuve indique le lien de l’issue, le contrôle effectué et son résultat, puis l’issue est fermée. Si elle est déjà fermée, cet état est conservé.
- **AC-005 · FR-005** — Étant donné le bilan de la recette, lorsque le responsable le lit, alors il distingue le test de création/visibilité des contrôles non effectués de conversion des tâches, de dépendances et de déduplication.
- **AC-006 · FR-006** — Étant donné les documents de recette, lorsque leur contenu et les actions réalisées sont revus, alors aucune donnée privée ni secret n’est exposé et aucun changement du produit, du corpus ou de son exploitation n’est réalisé.

### Cas limites

- Issue déjà créée : reprendre #71 ; aucune nouvelle création pour ce même essai.
- Issue déjà fermée : vérifier et conserver son état, sans réouverture automatique.
- Lien inaccessible ou dépôt différent : consigner l’écart ; ne pas créer ailleurs une issue de remplacement.
- Consultation ou fermeture au résultat incertain : relire l’état avant toute nouvelle tentative et conserver un résultat non confirmé tant que la relecture échoue.
- Extension installée mais conversion non exercée : ne pas déduire une validation de cette conversion du seul succès de création.

## Exigences

### Exigences fonctionnelles

- **FR-001** : La recette DOIT identifier l’issue de test par son dépôt, son numéro, son titre et sa description accessibles au responsable. Critère : AC-001.
- **FR-002** : La reprise de cette recette DOIT réutiliser l’issue #71 sans créer de doublon. Critère : AC-002.
- **FR-003** : Toute impossibilité de vérifier l’issue DOIT être consignée comme non vérifiée avec la raison disponible. Critère : AC-003.
- **FR-004** : Une recette achevée DOIT conserver un bilan consultable et une issue fermée ; la fermeture déjà effectuée DOIT être préservée. Critère : AC-004.
- **FR-005** : Le bilan DOIT limiter le succès à la création et à la visibilité de l’issue, en identifiant explicitement les contrôles de conversion des tâches non effectués. Critère : AC-005.
- **FR-006** : La recette DOIT utiliser uniquement un contenu fictif et public, sans secret, original privé, modification applicative, déploiement, synchronisation ni changement de calendrier ou d’abonnement. Critère : AC-006.

### Entités principales

- **Issue de test** : dépôt cible, numéro 71, titre, description, lien et état ouvert ou fermé.
- **Preuve de recette** : contrôle effectué, résultat constaté, lien consulté et limites de ce résultat. Une déclaration non observée reste distincte d’une vérification.

## Critères de succès

### Résultats mesurables

- **SC-001** : Le responsable retrouve exactement une issue témoin correspondant à la demande, avec zéro issue supplémentaire créée lors de la reprise. Vérification : AC-001 et AC-002.
- **SC-002** : À la fin d’une recette réussie, le lien, le résultat de consultation et l’état fermé sont tous consignés ; un contrôle inaccessible est signalé comme tel. Vérification : AC-003 et AC-004.
- **SC-003** : Le bilan distingue les deux contrôles couverts (création et visibilité) des trois contrôles non couverts (conversion des tâches, ordre des dépendances, déduplication de cette conversion). Vérification : AC-005.
- **SC-004** : La revue de la recette constate zéro secret, zéro document privé et zéro changement de production. Vérification : AC-006.

## Hypothèses et périmètre

- L’issue #71 constitue déjà le témoin créé : cette spécification formalise sa recette, elle ne demande pas d’en créer un nouveau.
- L’utilisateur dispose d’un accès au dépôt et d’un moyen autorisé de consulter et fermer l’issue. La disponibilité de ce service est une dépendance de la recette.
- L’installation déclarée de l’extension GitHub est le contexte du test, pas une preuve que sa conversion de tâches fonctionne.
- La conversion d’une liste de tâches en issues, son ordre, sa déduplication et une automatisation depuis les commentaires sont hors périmètre. Ils nécessiteraient une demande distincte.
- La préparation comprend la spécification, sa checklist, le plan, les tâches et la traçabilité. Le bilan de recette consigne désormais les observations et la fermeture confirmée.
- Les principes de confidentialité, traçabilité, simplicité, validation proportionnée et exploitation maîtrisée de la constitution s’appliquent. L’architecture et les parcours de lecture existants restent inchangés.
