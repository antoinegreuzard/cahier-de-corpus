# Spécification fonctionnelle : Cycle des notes et export du carnet

**Identifiant** : `008-notes-carnet` · **Date** : 31 octobre 2026

**Statut** : référence du comportement existant, formalisée pour Spec Kit.
**Demande** : terminer la couverture fonctionnelle par spécifications et traçabilité.
**Branche de travail** : `chore/setup-spec-kit` ; indépendante de cet identifiant.

La formalisation initiale ne changeait pas le produit. La correction autorisée
après audit du 31 octobre rétablit les exigences existantes ; voir plan.md. Les critères ci-dessous définissent
les résultats attendus ; leur traçabilité distingue tests disponibles et contrôles
externes non exécutés. La réussite d’un test local ne prouve pas une mise en service.

## Scénarios utilisateur et acceptation

### US1 — Préparer des notes sans les publier (priorité P1)

**Valeur** : préparer des notes sans les publier en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-001 · FR-001** — Étant donné une note avec titre, catégorie et contenu, lorsque l’action « l’enregistrer avec ou sans date de recherche » est effectuée, alors le texte reste exact et une date absente n’est pas remplacée par la réception.
- **AC-002 · FR-002** — Étant donné un ZIP malformé ou un dossier avec fichiers cachés, lorsque l’action « l’importer » est effectuée, alors le lot invalide est refusé ; les chemins et binaires acceptés sont conservés.
- **AC-003 · FR-003** — Étant donné un lot dont le dernier document est invalide, lorsque l’action « valider l’import » est effectuée, alors aucune modification partielle du lot n’est conservée.
- **AC-004 · FR-004** — Étant donné une correction puis retour au contenu antérieur, lorsque l’action « importer en mode normal puis historique » est effectuée, alors le mode normal conserve la réversion ; l’historique ignore les contenus connus ; les révisions contradictoires sont refusées.

### US2 — Publier et consulter les versions (priorité P2)

**Valeur** : publier et consulter les versions en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-005 · FR-005** — Étant donné une note publiée puis corrigée sans publication, lorsque l’action « la lire comme lecteur » est effectuée, alors seule la version publiée est accessible.
- **AC-006 · FR-006** — Étant donné des nouveautés non publiées, lorsque l’action « publier puis répéter le contrôle » est effectuée, alors une seule publication effective expose les nouveautés ; un lot inchangé ne crée aucun événement.
- **AC-007 · FR-007** — Étant donné plusieurs versions publiées d’une note, lorsque l’action « chercher, comparer puis télécharger » est effectuée, alors la recherche ignore casse et accents, les différences sont consultables et les octets correspondent à la version choisie.

### US3 — Exporter et restaurer les archives du carnet (priorité P2)

**Valeur** : exporter et restaurer les archives du carnet en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-008 · FR-008** — Étant donné des notes publiées et des versions encore privées, lorsque l’action « exporter le carnet » est effectuée, alors seules les archives publiées figurent dans un manifeste réimportable ; /feed.xml ne fournit aucun contenu.
- **AC-009 · FR-009** — Étant donné un export en cours et une nouvelle publication, lorsque l’action « demander un second export puis interrompre le premier » est effectuée, alors le premier garde son périmètre initial ; le second est refusé pour le même accès, puis la capacité redevient disponible. Un autre accès peut exporter pendant ce temps.
- **AC-010 · FR-010** — Étant donné un manifeste déjà importé et un ancien stockage, lorsque l’action « réimporter puis redémarrer » est effectuée, alors les identités et originaux restent lisibles sans nouvelles versions artificielles.

### Cas limites

Les scénarios de refus, interruption, absence et changement d’état sont inclus
dans les critères AC ci-dessus. Une erreur ne doit pas être présentée comme un
succès ; les conditions de mise en service manuelles restent distinctes du logiciel.

## Exigences fonctionnelles

- **FR-001** (US1) : Permettre à l’administrateur de créer une note datée ou sans date connue, en conservant son texte et les incertitudes scientifiques.
- **FR-002** (US1) : Importer fichiers, dossiers et ZIP en conservant chemins relatifs et octets, ignorer les chemins cachés et refuser traversée, corruption ou expansion excessive. Pour les dossiers et ZIP du carnet, admettre Markdown, TXT, CSV, JSON, PDF, HTML, PNG/JPEG/WebP/SVG ; ignorer node_modules et __MACOSX selon le support et refuser les liens symboliques.
- **FR-003** (US1) : Borner les lots de notes à 1–1 000 documents, 10 Mio par original et 100 Mio par lot ; refuser atomiquement un conflit même tardif.
- **FR-004** (US1) : Distinguer doublon courant, réimport historique, réversion intentionnelle et révision source explicite ; rejeter une même révision associée à un contenu normalisé différent.
- **FR-005** (US2) : Garder les imports privés jusqu’à publication et maintenir la dernière version publiée pendant la préparation de la suivante.
- **FR-006** (US2) : Permettre publication manuelle administrative ou quotidienne à 20 h Paris, sans doublon et avec rattrapage après indisponibilité.
- **FR-007** (US2) : Permettre recherche dans le texte et les métadonnées, comparaison textuelle des versions et téléchargement exact d’un original publié.
- **FR-008** (US3) : Exporter uniquement les versions publiées du carnet, leurs originaux et métadonnées, sans secrets ni objets du corpus complet.
- **FR-009** (US3) : Figer le périmètre au début de l’export, borner sa mémoire, refuser un export simultané du même accès, sans bloquer les autres, et libérer sa capacité après interruption.
- **FR-010** (US3) : Réimporter un export historique sans doublonner les versions connues et conserver la lisibilité des anciennes archives après migration et redémarrage.

### Entités métier

- Note : identité sourceKey, titre, catégorie, statut et date de recherche facultative.
- Version : octets originaux, métadonnées normalisées, révision source facultative, version locale et date de publication.
- Export : schemaVersion 1, versions publiées et publications arrêtées au début de l’export ; aucun corpus ni session.

## Critères de succès

- **SC-001** : le parcours « Préparer des notes sans les publier » produit tous les résultats de AC-001, AC-002, AC-003, AC-004 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-002** : le parcours « Publier et consulter les versions » produit tous les résultats de AC-005, AC-006, AC-007 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-003** : le parcours « Exporter et restaurer les archives du carnet » produit tous les résultats de AC-008, AC-009, AC-010 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.

## Hypothèses, dépendances et exclusions

- Le périmètre est le comportement du dépôt au 31 octobre 2026, pas une certification de production.
- Les acteurs sont administrateur, lecteur autorisé et visiteur anonyme ; les contrôles utilisent des données fictives.
- Les droits et sessions sont définis dans [006](../006-connexion-comptes/spec.md) et [007](../007-sessions-privees/spec.md).
- La publication commune et ses horaires relèvent de [005](../005-acces-planifie/spec.md) ; le catalogue d’événements relève de [009](../009-journal-historique/spec.md).
- Hors périmètre : Export complet des objets corpus, sessions ou secrets ; nouvelle interprétation des documents ; flux RSS.

## Traçabilité

Voir [les preuves et limites](validation.md), [le plan](plan.md), [les tâches](tasks.md)
et [le guide de validation](quickstart.md). Chaque FR possède un scénario AC et une
preuve automatique disponible ou une procédure manuelle explicitement non attestée.
