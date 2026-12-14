# Spécification fonctionnelle : Lecture, recherche et accueil

**Identifiant** : `001-lecture-recherche` · **Date** : 31 octobre 2026

**Statut** : référence du comportement existant, formalisée pour Spec Kit.
**Demande** : terminer la couverture fonctionnelle par spécifications et traçabilité.
**Branche de travail** : `chore/setup-spec-kit` ; indépendante de cet identifiant.

La formalisation initiale ne changeait pas le produit. La correction autorisée
après audit du 31 octobre rétablit les exigences existantes ; voir plan.md. Les critères ci-dessous définissent
les résultats attendus ; leur traçabilité distingue tests disponibles et contrôles
externes non exécutés. La réussite d’un test local ne prouve pas une mise en service.

Les détails techniques et états datés antérieurs sont conservés dans la
[référence détaillée](reference.md). En cas de divergence, les exigences ci-dessous
décrivent le contrat actuel ; un état historique ne devient pas une preuve actuelle.

## Scénarios utilisateur et acceptation

### US1 — Trouver les documents publiés (priorité P1)

**Valeur** : trouver les documents publiés en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-001 · FR-001** — Étant donné un corpus publié et des notes redondantes, lorsque l’action « ouvrir Documents » est effectuée, alors une seule carte représente chaque document courant ; les ZIP racine sont exclus.
- **AC-002 · FR-002** — Étant donné une recherche avec filtres et page sélectionnée, lorsque l’action « ouvrir un résultat puis revenir ou recharger » est effectuée, alors les mêmes critères et résultats sont retrouvés ; une saisie différée ne détourne pas la navigation.
- **AC-003 · FR-003** — Étant donné des textes publiés et un ancien instantané, lorsque l’action « chercher plusieurs termes » est effectuée, alors seuls les textes de l’instantané contenant tous les termes sont proposés ; une recherche trop large invite à préciser.

### US2 — Lire et suivre les références (priorité P2)

**Valeur** : lire et suivre les références en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-004 · FR-004** — Étant donné des fichiers valides, malformés, binaires ou trop volumineux, lorsque l’action « ouvrir leur aperçu » est effectuée, alors un aperçu borné ou une explication apparaît ; les nombres JSON et octets téléchargés restent intacts.
- **AC-005 · FR-005** — Étant donné des liens entre documents et des pièces archivées, lorsque l’action « suivre une référence ou naviguer vers la pièce voisine » est effectuée, alors la version consultée reste stable ; les liens indisponibles ont une explication exacte.
- **AC-009 · FR-009** — Étant donné un fichier dépassant une limite ou un document malformé, lorsque l’action « ouvrir l’aperçu » est effectuée, alors la troncature ou le refus est expliqué ; aucun script ni formule CSV n’est exécuté et l’original reste disponible.

### US3 — Comprendre et administrer la couverture (priorité P2)

**Valeur** : comprendre et administrer la couverture en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-006 · FR-006** — Étant donné un traitement terminé avec textes ou références partiels, lorsque l’action « consulter les indicateurs et mentions entrantes » est effectuée, alors le traitement est terminé et les limites restent visibles, avec compteurs de périmètres cohérents.
- **AC-007 · FR-007** — Étant donné un quota quotidien atteint ou une suspension manuelle, lorsque l’action « consulter puis reprendre l’index » est effectuée, alors la cause de pause est distinguée ; seuls les nouveaux contenus nécessaires sont traités.
- **AC-008 · FR-008** — Étant donné trois documents sélectionnés puis l’un retiré, lorsque l’action « publier une mise à jour puis vider la sélection » est effectuée, alors les identités conservées suivent les versions courantes ; la sélection vide rétablit le choix automatique.

### Cas limites

Les scénarios de refus, interruption, absence et changement d’état sont inclus
dans les critères AC ci-dessus. Une erreur ne doit pas être présentée comme un
succès ; les conditions de mise en service manuelles restent distinctes du logiciel.

## Exigences fonctionnelles

- **FR-001** (US1) : Présenter les notes et les fichiers du corpus publiés dans un catalogue commun, sans doublon ni ZIP à la racine.
- **FR-002** (US1) : Conserver requête, dossier, format, catégorie, tri et page lors du rechargement, du retour et de l’ouverture dans un nouvel onglet.
- **FR-003** (US1) : Chercher tous les mots sans distinction de casse ni accents dans les textes indexables et signaler le plafond de 2 000 résultats.
- **FR-004** (US2) : Proposer les lecteurs Markdown, CSV, DOCX, code, JSON/JSONL, texte, PDF, images et ZIP, avec téléchargement original et repli explicite pour les formats non lisibles.
- **FR-005** (US2) : Conserver titres, sections, instantané et provenance ZIP dans les liens et distinguer document présent, absent, retiré, indisponible ou purgé.
- **FR-006** (US3) : Distinguer progression et couverture ; cumuler les raisons de troncature, plafonds et ancien instantané sans promettre qu’attendre complétera les contenus limités.
- **FR-007** (US3) : Respecter les limites d’indexation : 256 Kio par contenu, 384 Mio de texte source, 256 références distinctes, 100 mentions affichées ; suspendre ou reprendre sans perdre les résultats existants. Le budget quotidien UTC est de 100 000 lignes lues et 20 000 lignes écrites ; une pause de quota reprend le lendemain, une suspension manuelle attend une action.
- **FR-008** (US3) : Permettre à l’administrateur de choisir et ordonner zéro à trois documents d’accueil ; signaler les disparitions sans remplacement silencieux.
- **FR-009** (US2) : Limiter les aperçus textuels à 1 Mio, les CSV à 5 000 lignes et 64 colonnes ; limiter les DOCX à 8 Mio et leur contenu principal à 2 Mio, 20 000 éléments et 64 niveaux, avec repli si tableau au-delà de 500 lignes ou 64 colonnes.

### Entités métier

- Document : identifiant, chemin, format, catégorie, instantané ; seuls les documents publiés sont proposés.
- Recherche : termes, dossier, portée, format, catégorie, tri et page ; critères conservés dans le lien.
- Analyse : contenu distinct, avancement, raisons de couverture limitée ; traitement terminé ne signifie pas analyse intégrale.

## Critères de succès

- **SC-001** : le parcours « Trouver les documents publiés » produit tous les résultats de AC-001, AC-002, AC-003 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-002** : le parcours « Lire et suivre les références » produit tous les résultats de AC-004, AC-005, AC-009 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-003** : le parcours « Comprendre et administrer la couverture » produit tous les résultats de AC-006, AC-007, AC-008 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.

## Hypothèses, dépendances et exclusions

- Le périmètre est le comportement du dépôt au 31 octobre 2026, pas une certification de production.
- Les acteurs sont administrateur, lecteur autorisé et visiteur anonyme ; les contrôles utilisent des données fictives.
- Les droits et sessions sont définis dans [006](../006-connexion-comptes/spec.md) et [007](../007-sessions-privees/spec.md).
- La publication commune et ses horaires relèvent de [005](../005-acces-planifie/spec.md) ; le catalogue d’événements relève de [009](../009-journal-historique/spec.md).
- Hors périmètre : OCR, recherche sémantique, indexation du texte des PDF/images et des pièces ZIP ; extension des quotas et validation Safari physique.

## Traçabilité

Voir [les preuves et limites](validation.md), [le plan](plan.md), [les tâches](tasks.md)
et [le guide de validation](quickstart.md). Chaque FR possède un scénario AC et une
preuve automatique disponible ou une procédure manuelle explicitement non attestée.
