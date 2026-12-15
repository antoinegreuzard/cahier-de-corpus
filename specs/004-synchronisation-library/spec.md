# Spécification fonctionnelle : Synchronisation CLI historique des quatre documents

**Identifiant** : `004-synchronisation-library` · **Date** : 31 octobre 2026

**Statut** : référence du comportement existant, formalisée pour Spec Kit.
**Demande** : terminer la couverture fonctionnelle par spécifications et traçabilité.
**Branche de travail** : `chore/setup-spec-kit` ; indépendante de cet identifiant.

Cette formalisation ne change pas le produit. Les critères ci-dessous définissent
les résultats attendus ; leur traçabilité distingue tests disponibles et contrôles
externes non exécutés. La réussite d’un test local ne prouve pas une mise en service.

Les détails techniques et états datés antérieurs sont conservés dans la
[référence détaillée](reference.md). En cas de divergence, les exigences ci-dessous
décrivent le contrat actuel ; un état historique ne devient pas une preuve actuelle.

## Place dans l’exploitation actuelle

La revue du 31 octobre confirme que l’adaptateur CLI n’est **pas nécessaire** à
la synchronisation active : Work utilise les téléchargements natifs Library et
les outils `cahier_corpus_*` du corpus v3. Aucun workflow de livraison du dépôt
n’appelle `sync:library`. FR-007 reste une condition à satisfaire uniquement si
l’on décide de réactiver ce chemin historique, et non un prérequis de Work v3.
L’absence d’adaptateur n’est pas présentée comme une recette CLI réussie.

Le code historique est conservé : `scope.ts` fournit encore des constantes au
connecteur OAuth et au transfert v2. Supprimer le répertoire entier affecterait
ces usages ; développer un adaptateur sans besoin d’exploitation n’est pas retenu.

## Scénarios utilisateur et acceptation

### US1 — Valider la source avant écriture (priorité P1)

**Valeur** : valider la source avant écriture en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-001 · FR-001** — Étant donné un dernier fichier hors périmètre ou absent, lorsque l’action « préparer une synchronisation » est effectuée, alors aucun des fichiers précédents n’est importé.
- **AC-002 · FR-002** — Étant donné une commande sans adaptateur ou authentification, lorsque l’action « lancer --apply » est effectuée, alors la commande s’arrête sans accès au backend ni lecture de clé locale.

### US2 — Importer sans doublon (priorité P2)

**Valeur** : importer sans doublon en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-003 · FR-003** — Étant donné un contenu historique ou une révision contradictoire, lorsque l’action « synchroniser » est effectuée, alors aucun doublon n’est créé ; le conflit est signalé sans date inventée.
- **AC-004 · FR-004** — Étant donné un fichier nouveau puis le même fichier, lorsque l’action « exécuter deux synchronisations » est effectuée, alors la première est vérifiée, la seconde ne produit pas de nouvelle version.
- **AC-008 · FR-008** — Étant donné un premier original confirmé puis une panne ultérieure, lorsque l’action « examiner le registre avant reprise » est effectuée, alors le résultat partiel est traçable et n’est ni perdu ni présenté comme lot complet.

### US3 — Reprendre sans ambiguïté (priorité P2)

**Valeur** : reprendre sans ambiguïté en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-005 · FR-005** — Étant donné une réponse perdue ou une lecture interrompue, lorsque l’action « relancer la synchronisation » est effectuée, alors l’intention est réconciliée sans second import ; un état concurrent exige intervention.
- **AC-006 · FR-006** — Étant donné un verrou détenu ou un registre invalide, lorsque l’action « lancer une autre exécution » est effectuée, alors elle échoue sans effacer le verrou ou le registre.
- **AC-007 · FR-007** — Étant donné des tests utilisant seulement des sources fictives, lorsque l’action « évaluer l’aptitude à planifier » est effectuée, alors le connecteur réel et sa persistance ne sont pas déclarés validés.

### Cas limites

Les scénarios de refus, interruption, absence et changement d’état sont inclus
dans les critères AC ci-dessus. Une erreur ne doit pas être présentée comme un
succès ; les conditions de mise en service manuelles restent distinctes du logiciel.

## Exigences fonctionnelles

- **FR-001** (US1) : Exiger le dossier exact et les quatre identités et valider tout le lot avant sa première écriture.
- **FR-002** (US1) : Refuser une synchronisation réelle sans adaptateur explicite ni secret injecté ; ne pas utiliser un ancien fichier local de clé.
- **FR-003** (US2) : Ignorer les originaux déjà archivés sur tout l’historique et garder null pour les dates/révisions absentes ; refuser une révision connue avec d’autres octets.
- **FR-004** (US2) : Vérifier les octets stockés après import et garder silencieuse une exécution inchangée ; produire un résultat pour changements et échecs.
- **FR-005** (US3) : Persister l’intention avant écriture et relire la base après réponse ambiguë avant toute nouvelle tentative.
- **FR-006** (US3) : Exclure les exécutions concurrentes par verrou partagé et refuser un registre corrompu sans recréer silencieusement l’historique.
- **FR-007** (US3) : Conditionner l’usage planifié à un adaptateur réel, un volume persistant partagé et une reprise vérifiée dans ce contexte.
- **FR-008** (US2) : Ne pas promettre l’atomicité de plusieurs imports CLI successifs : une erreur tardive doit conserver les changements précédents vérifiés dans le registre.

### Entités métier

- Source : dossier personnel exact et quatre identités canoniques, révision/date éventuellement nulles.
- Intention : opération persistée avant écriture, état confirmé/incertain/conflit.
- Registre : historique durable des résultats, verrou partagé exclusif sans expiration automatique.

## Critères de succès

- **SC-001** : le parcours « Valider la source avant écriture » produit tous les résultats de AC-001, AC-002 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-002** : le parcours « Importer sans doublon » produit tous les résultats de AC-003, AC-004, AC-008 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-003** : le parcours « Reprendre sans ambiguïté » produit tous les résultats de AC-005, AC-006, AC-007 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.

## Hypothèses, dépendances et exclusions

- Le périmètre est le comportement du dépôt au 31 octobre 2026, pas une certification de production.
- Les acteurs sont administrateur, lecteur autorisé et visiteur anonyme ; les contrôles utilisent des données fictives.
- Les droits et sessions sont définis dans [006](../006-connexion-comptes/spec.md) et [007](../007-sessions-privees/spec.md).
- La publication commune et ses horaires relèvent de [005](../005-acces-planifie/spec.md) ; le catalogue d’événements relève de [009](../009-journal-historique/spec.md).
- Hors périmètre : Développement d’un nouvel adaptateur Library, provisionnement de volumes, activation d’une tâche ; cette voie reste historique par rapport à 003.

## Traçabilité

Voir [les preuves et limites](validation.md), [le plan](plan.md), [les tâches](tasks.md)
et [le guide de validation](quickstart.md). Chaque FR possède un scénario AC et une
preuve automatique disponible ou une procédure manuelle explicitement non attestée.
