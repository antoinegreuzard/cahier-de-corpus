# Spécification fonctionnelle : Navigation, accessibilité et confidentialité des mesures

**Identifiant** : `010-navigation-accessibilite` · **Date** : 31 octobre 2026

**Statut** : référence du comportement existant, formalisée pour Spec Kit.
**Demande** : terminer la couverture fonctionnelle par spécifications et traçabilité.
**Branche de travail** : `chore/setup-spec-kit` ; indépendante de cet identifiant.

Cette formalisation ne change pas le produit. Les critères ci-dessous définissent
les résultats attendus ; leur traçabilité distingue tests disponibles et contrôles
externes non exécutés. La réussite d’un test local ne prouve pas une mise en service.

## Scénarios utilisateur et acceptation

### US1 — Ouvrir et retrouver une page (priorité P1)

**Valeur** : ouvrir et retrouver une page en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-001 · FR-001** — Étant donné un lien direct vers une page valide ou inconnue, lorsque l’action « ouvrir le navigateur sur ce lien » est effectuée, alors la page attendue ou l’état introuvable apparaît ; la session reste contrôlée.
- **AC-002 · FR-002** — Étant donné un ancien signet ou un lien embarqué malveillant, lorsque l’action « suivre le lien » est effectuée, alors le signet valide retrouve son contexte ; une cible extérieure ou API détournée est refusée.

### US2 — Naviguer au clavier et sur mobile (priorité P2)

**Valeur** : naviguer au clavier et sur mobile en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-003 · FR-003** — Étant donné un écran étroit avec menu ouvert, lorsque l’action « parcourir les liens puis appuyer sur Échap » est effectuée, alors aucun lien n’est inaccessible et le focus revient au bouton du menu.
- **AC-004 · FR-004** — Étant donné des noms très longs et un tableau large, lorsque l’action « consulter sur les dimensions testées de 320 à 1920 pixels » est effectuée, alors la page ne déborde pas horizontalement et les éléments de lecture restent accessibles.

### US3 — Comprendre les chargements sans divulguer les contenus (priorité P2)

**Valeur** : comprendre les chargements sans divulguer les contenus en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-005 · FR-005** — Étant donné une réponse de page retardée, lorsque l’action « activer carte, menu, logo ou connexion GitHub » est effectuée, alors le chargement est localisé et accessible ; le logo garde ses dimensions et ne reçoit pas de spinner.
- **AC-006 · FR-006** — Étant donné une saisie encore en attente, lorsque l’action « ouvrir une autre page ou un résultat dans un nouvel onglet » est effectuée, alors la navigation choisie conserve la priorité.
- **AC-007 · FR-007** — Étant donné un lecteur naviguant avec paramètres privés, lorsque l’action « déclencher une mesure sur hôte autorisé puis local » est effectuée, alors les paramètres sensibles sont retirés et aucun événement n’est émis localement.

### Cas limites

Les scénarios de refus, interruption, absence et changement d’état sont inclus
dans les critères AC ci-dessus. Une erreur ne doit pas être présentée comme un
succès ; les conditions de mise en service manuelles restent distinctes du logiciel.

## Exigences fonctionnelles

- **FR-001** (US1) : Rendre les routes principales accessibles directement et indiquer une page inconnue sans exposer de contenu privé.
- **FR-002** (US1) : Convertir les anciens signets sans perdre version, section, chemin encodé, instantané ou membre ZIP et refuser les cibles internes dangereuses.
- **FR-003** (US2) : Rendre tous les liens de navigation accessibles au clavier et dans le menu compact ; Échap ferme le menu et restitue le focus.
- **FR-004** (US2) : Préserver la lisibilité des noms longs et tableaux larges sans débordement général ; conserver les interactions de lecture sur mobile.
- **FR-005** (US3) : Annoncer immédiatement la navigation dans la carte ou le lien activé, sans indicateur sur le logo ni changement de dimensions ; respecter la réduction des animations.
- **FR-006** (US3) : Empêcher une recherche différée de remplacer une navigation déjà choisie et conserver la recherche courante lors d’une ouverture dans un nouvel onglet.
- **FR-007** (US3) : Limiter les mesures aux routes grossières autorisées, sans transmettre noms, identifiants, chemins documentaires ou recherches ; désactiver leur émission sur les hôtes de test.

### Entités métier

- Lien : route, paramètres opaques, version, instantané, membre ZIP et section.
- Navigation : page active, menu compact ouvert/fermé, focus et progression locale.
- Mesure : route grossière autorisée sans requête, nom de fichier ou identifiant documentaire.

## Critères de succès

- **SC-001** : le parcours « Ouvrir et retrouver une page » produit tous les résultats de AC-001, AC-002 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-002** : le parcours « Naviguer au clavier et sur mobile » produit tous les résultats de AC-003, AC-004 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-003** : le parcours « Comprendre les chargements sans divulguer les contenus » produit tous les résultats de AC-005, AC-006, AC-007 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.

## Hypothèses, dépendances et exclusions

- Le périmètre est le comportement du dépôt au 31 octobre 2026, pas une certification de production.
- Les acteurs sont administrateur, lecteur autorisé et visiteur anonyme ; les contrôles utilisent des données fictives.
- Les droits et sessions sont définis dans [006](../006-connexion-comptes/spec.md) et [007](../007-sessions-privees/spec.md).
- La publication commune et ses horaires relèvent de [005](../005-acces-planifie/spec.md) ; le catalogue d’événements relève de [009](../009-journal-historique/spec.md).
- Hors périmètre : Certification générale d’accessibilité, validation iPhone/Safari réels, métriques contenant des données documentaires.

## Traçabilité

Voir [les preuves et limites](validation.md), [le plan](plan.md), [les tâches](tasks.md)
et [le guide de validation](quickstart.md). Chaque FR possède un scénario AC et une
preuve automatique disponible ou une procédure manuelle explicitement non attestée.
