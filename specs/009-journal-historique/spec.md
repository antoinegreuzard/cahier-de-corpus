# Spécification fonctionnelle : Journal et historique des publications

**Identifiant** : `009-journal-historique` · **Date** : 31 octobre 2026

**Statut** : référence du comportement existant, formalisée pour Spec Kit.
**Demande** : terminer la couverture fonctionnelle par spécifications et traçabilité.
**Branche de travail** : `chore/setup-spec-kit` ; indépendante de cet identifiant.

La formalisation initiale ne changeait pas le produit. La correction autorisée
après audit du 31 octobre rétablit les exigences existantes ; voir plan.md. Les critères ci-dessous définissent
les résultats attendus ; leur traçabilité distingue tests disponibles et contrôles
externes non exécutés. La réussite d’un test local ne prouve pas une mise en service.

## Scénarios utilisateur et acceptation

### US1 — Comprendre les publications effectives (priorité P1)

**Valeur** : comprendre les publications effectives en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-001 · FR-001** — Étant donné plusieurs lots validés puis publiés ensemble, lorsque l’action « ouvrir Journal » est effectuée, alors un événement réel représente leur publication et aucune réception seule n’est affichée.
- **AC-002 · FR-002** — Étant donné un lot publié en retard, lorsque l’action « consulter son événement » est effectuée, alors sa date reflète la mise en ligne réelle.

### US2 — Explorer les changements (priorité P2)

**Valeur** : explorer les changements en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-003 · FR-003** — Étant donné plusieurs pages de publications et changements, lorsque l’action « parcourir le catalogue » est effectuée, alors les pages sont cohérentes et les résumés ne sont pas reconstruits à partir de nouveaux imports.
- **AC-004 · FR-004** — Étant donné une sélection par publication ou un historique vide, lorsque l’action « ouvrir Historique puis revenir à toute la liste » est effectuée, alors la sélection est respectée, la pagination repart au début lors du changement, le vide est expliqué.
- **AC-005 · FR-005** — Étant donné un fichier retiré ou purgé, lorsque l’action « ouvrir le détail du changement » est effectuée, alors l’ancienne version reste identifiée et le téléchargement n’est proposé que si ses octets existent.

### US3 — Actualiser sans navigation (priorité P2)

**Valeur** : actualiser sans navigation en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-006 · FR-006** — Étant donné un lecteur restant sur l’une des deux pages, lorsque l’action « publier un nouveau lot puis laisser passer une minute » est effectuée, alors l’événement supplémentaire apparaît dans la liste.
- **AC-007 · FR-007** — Étant donné un visiteur anonyme, lorsque l’action « demander journal, historique ou détails » est effectuée, alors aucune publication privée n’est divulguée.

### Cas limites

Les scénarios de refus, interruption, absence et changement d’état sont inclus
dans les critères AC ci-dessus. Une erreur ne doit pas être présentée comme un
succès ; les conditions de mise en service manuelles restent distinctes du logiciel.

## Exigences fonctionnelles

- **FR-001** (US1) : Afficher les publications réellement mises en ligne du carnet et du corpus, fusionner les lots publiés ensemble et omettre les transferts inchangés.
- **FR-002** (US1) : Utiliser la date effective de publication affichée à Paris, sans lui substituer date de réception ou échéance théorique.
- **FR-003** (US2) : Paginer par 20 publications et 50 changements, distinguer ajouts/modifications/retraits et conserver les résumés après redémarrage.
- **FR-004** (US2) : Ouvrir le détail demandé par le lien direct, permettre le retour à l’historique complet et présenter un état vide sans événement fictif.
- **FR-005** (US2) : Relier un retrait à l’ancienne publication et conserver la trace des octets purgés sans lien de téléchargement trompeur.
- **FR-006** (US3) : Afficher une publication nouvelle dans Journal et Historique au prochain rafraîchissement de 60 secondes sans changer de route.
- **FR-007** (US3) : Protéger catalogue et détails par les mêmes droits de consultation que les originaux.

### Entités métier

- Publication : identifiant, date effective, compteurs et origine carnet/corpus.
- Changement : ajout/modification/retrait, chemin, versions précédente/courante et disponibilité des octets.
- Sélection : publication et pages de publications/changements ; état vide explicite.

## Critères de succès

- **SC-001** : le parcours « Comprendre les publications effectives » produit tous les résultats de AC-001, AC-002 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-002** : le parcours « Explorer les changements » produit tous les résultats de AC-003, AC-004, AC-005 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-003** : le parcours « Actualiser sans navigation » produit tous les résultats de AC-006, AC-007 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.

## Hypothèses, dépendances et exclusions

- Le périmètre est le comportement du dépôt au 31 octobre 2026, pas une certification de production.
- Les acteurs sont administrateur, lecteur autorisé et visiteur anonyme ; les contrôles utilisent des données fictives.
- Les droits et sessions sont définis dans [006](../006-connexion-comptes/spec.md) et [007](../007-sessions-privees/spec.md).
- La publication commune et ses horaires relèvent de [005](../005-acces-planifie/spec.md) ; le catalogue d’événements relève de [009](../009-journal-historique/spec.md).
- Hors périmètre : Flux public, nouvelles publications déduites d’une réception, réindexation complète lors de chaque lecture.

## Traçabilité

Voir [les preuves et limites](validation.md), [le plan](plan.md), [les tâches](tasks.md)
et [le guide de validation](quickstart.md). Chaque FR possède un scénario AC et une
preuve automatique disponible ou une procédure manuelle explicitement non attestée.
