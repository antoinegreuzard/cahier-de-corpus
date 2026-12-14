# Spécification fonctionnelle : Comptes et autorisations de consultation

**Identifiant** : `006-connexion-comptes` · **Date** : 31 octobre 2026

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

### US1 — Se connecter avec un compte autorisé (priorité P1)

**Valeur** : se connecter avec un compte autorisé en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-001 · FR-001** — Étant donné un fournisseur absent ou un compte inconnu, lorsque l’action « ouvrir la connexion puis tenter une authentification » est effectuée, alors les boutons disponibles reflètent la configuration et les comptes refusés n’obtiennent pas de session.
- **AC-002 · FR-002** — Étant donné un état expiré, rejoué ou modifié, lorsque l’action « traiter le retour du fournisseur » est effectuée, alors la connexion est refusée sans divulguer les justificatifs.
- **AC-003 · FR-003** — Étant donné un compte autorisé, lorsque l’action « revenir du fournisseur » est effectuée, alors le carnet est authentifié ; le secours reste accessible si la navigation automatique est bloquée.
- **AC-007 · FR-007** — Étant donné une adresse autorisée déjà liée à un sujet, lorsque l’action « tenter une connexion avec un autre sujet ou un lecteur GitHub » est effectuée, alors la connexion est refusée sans déplacer l’autorisation.

### US2 — Gérer les accès individuels (priorité P2)

**Valeur** : gérer les accès individuels en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-004 · FR-004** — Étant donné une adresse dupliquée, le compte administrateur ou une capacité atteinte, lorsque l’action « créer un accès » est effectuée, alors les entrées interdites sont refusées et les clés existantes ne sont jamais réaffichées.
- **AC-005 · FR-005** — Étant donné un lecteur authentifié, lorsque l’action « tenter une opération administrative » est effectuée, alors l’opération est refusée ; les documents publiés restent lisibles.

### US3 — Révoquer sans affecter les autres (priorité P2)

**Valeur** : révoquer sans affecter les autres en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-006 · FR-006** — Étant donné deux lecteurs et un administrateur connectés, lorsque l’action « révoquer puis réautoriser le premier » est effectuée, alors ses anciennes sessions restent refusées, les autres restent utilisables.

### Cas limites

Les scénarios de refus, interruption, absence et changement d’état sont inclus
dans les critères AC ci-dessus. Une erreur ne doit pas être présentée comme un
succès ; les conditions de mise en service manuelles restent distinctes du logiciel.

## Exigences fonctionnelles

- **FR-001** (US1) : Afficher seulement les fournisseurs entièrement configurés, conserver la clé en alternative et refuser les comptes non autorisés ou non vérifiés.
- **FR-002** (US1) : Lier la tentative au navigateur, expirer après dix minutes et empêcher rejeu, retour détourné ou fournisseur différent.
- **FR-003** (US1) : Ouvrir le carnet après retour du fournisseur sans rechargement manuel, avec lien de secours et fonctionnement sans JavaScript.
- **FR-004** (US2) : Permettre à l’administrateur d’autoriser une adresse Google ou de créer une clé individuelle affichée une seule fois ; limiter à 100 accès actifs. Borner la liste des accès et révocations récentes à 200 lignes.
- **FR-005** (US2) : Restreindre les lecteurs aux archives publiées et téléchargements ; refuser import, publication, liste des accès et élévation de rôle.
- **FR-006** (US3) : Révoquer immédiatement l’accès et ses sessions, sans déconnecter les autres ; réautoriser ne réactive pas les anciennes sessions.
- **FR-007** (US1) : Lier le compte Google à son identité stable dès la première connexion ; refuser un autre sujet portant la même adresse et ne pas créer de lecteurs GitHub.

### Entités métier

- Identité : fournisseur, adresse vérifiée, identifiant stable ; Google lecteur exige une autorisation explicite.
- Autorisation : identifiant, nom/adresse, rôle lecteur, état actif/révoqué.
- Clé individuelle : secret montré une seule fois, empreinte conservée ; perte résolue par création puis révocation.

## Critères de succès

- **SC-001** : le parcours « Se connecter avec un compte autorisé » produit tous les résultats de AC-001, AC-002, AC-003, AC-007 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-002** : le parcours « Gérer les accès individuels » produit tous les résultats de AC-004, AC-005 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-003** : le parcours « Révoquer sans affecter les autres » produit tous les résultats de AC-006 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.

## Hypothèses, dépendances et exclusions

- Le périmètre est le comportement du dépôt au 31 octobre 2026, pas une certification de production.
- Les acteurs sont administrateur, lecteur autorisé et visiteur anonyme ; les contrôles utilisent des données fictives.
- Les droits et sessions sont définis dans [006](../006-connexion-comptes/spec.md) et [007](../007-sessions-privees/spec.md).
- La publication commune et ses horaires relèvent de [005](../005-acces-planifie/spec.md) ; le catalogue d’événements relève de [009](../009-journal-historique/spec.md).
- Hors périmètre : Inscription publique, accès par dossier, envoi automatique de courriel, configuration des fournisseurs en production.

## Traçabilité

Voir [les preuves et limites](validation.md), [le plan](plan.md), [les tâches](tasks.md)
et [le guide de validation](quickstart.md). Chaque FR possède un scénario AC et une
preuve automatique disponible ou une procédure manuelle explicitement non attestée.
