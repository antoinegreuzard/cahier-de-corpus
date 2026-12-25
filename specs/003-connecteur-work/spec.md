# Spécification fonctionnelle : Connexion et transferts Work

**Identifiant** : `003-connecteur-work` · **Date** : 31 octobre 2026

**Statut** : référence du comportement existant, formalisée pour Spec Kit.
**Demande** : terminer la couverture fonctionnelle par spécifications et traçabilité.
**Branche de travail** : `chore/setup-spec-kit` ; indépendante de cet identifiant.

Cette formalisation ne change pas le produit. Les critères ci-dessous définissent
les résultats attendus ; leur traçabilité distingue tests disponibles et contrôles
externes non exécutés. La réussite d’un test local ne prouve pas une mise en service.

Les détails techniques et états datés antérieurs sont conservés dans la
[référence détaillée](reference.md). En cas de divergence, les exigences ci-dessous
décrivent le contrat actuel ; un état historique ne devient pas une preuve actuelle.

## Scénarios utilisateur et acceptation

### US1 — Consentir à une connexion limitée (priorité P1)

**Valeur** : consentir à une connexion limitée en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-001 · FR-001** — Étant donné un lecteur ou une origine étrangère, lorsque l’action « demander le consentement » est effectuée, alors l’accès est refusé ; un administrateur peut consentir avec protection du retour.
- **AC-002 · FR-002** — Étant donné une connexion consentie, lorsque l’action « redémarrer, renouveler puis révoquer » est effectuée, alors les opérations autorisées survivent au redémarrage puis sont refusées après révocation.
- **AC-008 · FR-008** — Étant donné un jeton sans permission corpus ou un aperçu isolé, lorsque l’action « demander les outils du corpus ou Work » est effectuée, alors les opérations hors permission et les intégrations désactivées sont refusées.
- **AC-010 · FR-010** — Étant donné une demande de connexion de ChatGPT ou de Claude, lorsque l’action « demander le consentement » est effectuée, alors seule l’adresse de retour officielle de cette application est acceptée et toute autre application est refusée.

### US2 — Vérifier et réceptionner un transfert (priorité P2)

**Valeur** : vérifier et réceptionner un transfert en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-003 · FR-003** — Étant donné un export v2 incomplet ou contradictoire, lorsque l’action « soumettre puis vérifier le manifeste » est effectuée, alors un refus conserve les versions antérieures et fournit un résultat explicite.
- **AC-004 · FR-004** — Étant donné une URL de fichier redirigée ou un contenu excessif, lorsque l’action « tenter son téléchargement » est effectuée, alors le transfert échoue sans envoyer de justificatif vers un autre hôte.
- **AC-007 · FR-007** — Étant donné un aperçu réussi puis un état du site modifié, lorsque l’action « importer la proposition puis rejouer un import confirmé » est effectuée, alors l’aperçu obsolète exige une nouvelle vérification ; le rejeu confirmé rend le même reçu sans version ni notification supplémentaire ; les versions importées restent non publiées.
- **AC-009 · FR-009** — Étant donné un ZIP supplémentaire, trop grand ou malformé, lorsque l’action « vérifier l’export » est effectuée, alors il est refusé avant import, sans altérer les quatre originaux existants.
- **AC-011 · FR-011** — Étant donné un corpus reçu et un lot envoyé par Claude, lorsque l’action « envoyer les fichiers puis valider » est effectuée, alors les fichiers cités sont ajoutés ou reçoivent une version, les autres restent en place sauf retrait demandé et confirmé, et un ticket invalide ou des octets différents sont refusés.

### US3 — Interpréter les reçus (priorité P2)

**Valeur** : interpréter les reçus en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-005 · FR-005** — Étant donné un succès suivi d’un échec, lorsque l’action « ouvrir l’administration » est effectuée, alors le dernier succès reste visible et l’échec est décrit séparément.
- **AC-006 · FR-006** — Étant donné un connecteur testé localement mais sans preuve du contexte Work, lorsque l’action « envisager une planification » est effectuée, alors la mise en service reste non attestée tant que les deux essais ne sont pas consignés.

### Cas limites

Les scénarios de refus, interruption, absence et changement d’état sont inclus
dans les critères AC ci-dessus. Une erreur ne doit pas être présentée comme un
succès ; les conditions de mise en service manuelles restent distinctes du logiciel.

## Exigences fonctionnelles

- **FR-001** (US1) : Réserver le consentement du connecteur à une session administrateur et à un formulaire lié au navigateur ; limiter les autorisations accordées.
- **FR-002** (US1) : Maintenir les connexions autorisées après redémarrage, permettre leur renouvellement et rendre leur révocation effective.
- **FR-003** (US2) : Vérifier pour le transfert v2 les quatre originaux attendus, leurs identités, révisions, dates et empreintes avant import ; un lot refusé ne doit pas publier.
- **FR-004** (US2) : Borner les téléchargements, refuser les redirections et destinations non autorisées, et conserver les octets sans exécuter leurs instructions.
- **FR-005** (US3) : Distinguer dernier reçu réussi, dernier échec et transfert incomplet sans présenter un reçu comme une connexion Work en direct.
- **FR-006** (US3) : Subordonner la mise en service à une connexion réelle et à deux essais dans Work, distincts des tests synthétiques.
- **FR-007** (US2) : Séparer aperçu en lecture seule et import lié à sa proposition ; refuser une proposition devenue obsolète et rendre le reçu atomique et idempotent. Un import confirmé prépare les versions sans jamais les publier.
- **FR-008** (US1) : Distinguer les permissions du transfert historique et du corpus étendu et désactiver Work en préproduction.
- **FR-009** (US2) : Limiter le ZIP historique v2 à 10 Mio, son total décompressé à 20 Mio, chaque original à 10 Mio et le manifeste à 64 Kio ; exiger exactement les quatre fichiers canoniques et leur manifeste.
- **FR-010** (US1) : Accepter les applications officielles ChatGPT et Claude, identifiées par leur document de métadonnées OAuth, chacune limitée à sa propre adresse de retour et à ses outils.
- **FR-011** (US2) : Recevoir de Claude des fichiers envoyés directement avec un ticket temporaire lié au lot, contrôler taille et SHA-256, et fusionner le lot avec le dernier corpus reçu. Permettre un premier corpus, un inventaire complet et des retraits confirmés sans dépendre de ChatGPT.

### Entités métier

- Connexion : consentement administrateur, permissions limitées, jetons renouvelables et révocables.
- Export v2 : quatre identités exactes, révisions et dates requises, originaux vérifiables.
- Reçu : résultat de transfert, dernier succès et éventuel échec ; ne prouve pas une connexion Work actuelle.

## Critères de succès

- **SC-001** : le parcours « Consentir à une connexion limitée » produit tous les résultats de AC-001, AC-002, AC-008, AC-010 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-002** : le parcours « Vérifier et réceptionner un transfert » produit tous les résultats de AC-003, AC-004, AC-007, AC-009, AC-011 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-003** : le parcours « Interpréter les reçus » produit tous les résultats de AC-005, AC-006 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.

## Hypothèses, dépendances et exclusions

- Le périmètre est le comportement du dépôt au 31 octobre 2026, pas une certification de production.
- Les acteurs sont administrateur, lecteur autorisé et visiteur anonyme ; les contrôles utilisent des données fictives.
- Les droits et sessions sont définis dans [006](../006-connexion-comptes/spec.md) et [007](../007-sessions-privees/spec.md).
- La publication commune et ses horaires relèvent de [005](../005-acces-planifie/spec.md) ; le catalogue d’événements relève de [009](../009-journal-historique/spec.md).
- Hors périmètre : Activation automatique d’un plugin ou d’une tâche ; lecture de Pages/Spaces substituée aux originaux Library.

## Traçabilité

Voir [les preuves et limites](validation.md), [le plan](plan.md), [les tâches](tasks.md)
et [le guide de validation](quickstart.md). Chaque FR possède un scénario AC et une
preuve automatique disponible ou une procédure manuelle explicitement non attestée.
