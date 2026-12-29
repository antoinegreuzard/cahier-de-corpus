# Spécification fonctionnelle : Sessions et confidentialité

**Identifiant** : `007-sessions-privees` · **Date** : 31 octobre 2026

**Statut** : référence du comportement existant, formalisée pour Spec Kit.
**Demande** : terminer la couverture fonctionnelle par spécifications et traçabilité.
**Branche de travail** : `chore/setup-spec-kit` ; indépendante de cet identifiant.

Cette formalisation ne change pas le produit. Les critères ci-dessous définissent
les résultats attendus ; leur traçabilité distingue tests disponibles et contrôles
externes non exécutés. La réussite d’un test local ne prouve pas une mise en service.

## Scénarios utilisateur et acceptation

### US1 — Accéder au carnet privé (priorité P1)

**Valeur** : accéder au carnet privé en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-001 · FR-001** — Étant donné une session existante puis une nouvelle connexion, lorsque l’action « authentifier le navigateur » est effectuée, alors un nouvel identifiant remplace l’ancien ; l’échéance dépend de la connexion et non de l’activité.
- **AC-002 · FR-002** — Étant donné un visiteur sans accès, lorsque l’action « ouvrir une route privée et demander ses données » est effectuée, alors aucun contenu privé n’est fourni ; un autre utilisateur ne reçoit pas la session du précédent.
- **AC-003 · FR-003** — Étant donné une connexion réussie, lorsque l’action « inspecter les données accessibles au navigateur » est effectuée, alors aucune clé d’accès n’est conservée et la session ne figure pas dans les exports.

### US2 — Restaurer et revérifier une session (priorité P2)

**Valeur** : restaurer et revérifier une session en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-004 · FR-004** — Étant donné une session valide et un contrôle retardé, lorsque l’action « revenir au carnet » est effectuée, alors un état de vérification remplace les données jusqu’à confirmation.
- **AC-005 · FR-005** — Étant donné une vérification de session échouant au réseau, lorsque l’action « attendre puis réessayer » est effectuée, alors les archives restent masquées et le contrôle peut réussir sans ressaisir la clé.
- **AC-006 · FR-006** — Étant donné une session devenue expirée ou révoquée en arrière-plan, lorsque l’action « revenir à la page » est effectuée, alors les anciennes archives ne sont pas réaffichées et l’état d’accès courant est repris.
- **AC-010 · FR-010** — Étant donné une page chargée, lorsque l’action « actualiser pendant une panne du réseau ou du service » est effectuée, alors les dernières données restent lisibles avec un avertissement et Réessayer ; un refus d’accès ou un document retiré remplace toujours le contenu.
- **AC-011 · FR-011** — Étant donné une saisie non enregistrée, une clé affichée une seule fois ou un atlas ouvert, lorsque l’action « revenir à l’onglet, puis réussir le contrôle » est effectuée, alors la page retrouve son état et le focus sans rechargement ; un refus la supprime toujours.
- **AC-012 · FR-012** — Étant donné un document ouvert dans `/documents`, lorsque l’action « suivre un lien du sommaire, puis Précédent » est effectuée, alors la page défile sans se recharger et une actualisation ne déplace pas la lecture ; le retour à une autre page de l’historique recharge et revérifie l’accès.

### US3 — Terminer ou refuser une session (priorité P2)

**Valeur** : terminer ou refuser une session en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-007 · FR-007** — Étant donné un utilisateur connecté et une session durable, lorsque l’action « se déconnecter ou redémarrer puis changer l’époque des clés » est effectuée, alors le redémarrage seul préserve l’accès ; déconnexion ou rotation le refuse.
- **AC-008 · FR-008** — Étant donné des tentatives invalides répétées et un lecteur légitime, lorsque l’action « tenter connexion et écriture » est effectuée, alors les essais abusifs sont limités ; une bonne clé fonctionne et les écritures non autorisées échouent.
- **AC-009 · FR-009** — Étant donné une session ouverte et un service injoignable, lorsque l’action « se déconnecter » est effectuée, alors un message indique que la déconnexion n’est pas confirmée et l’action peut être relancée.

### Cas limites

Les scénarios de refus, interruption, absence et changement d’état sont inclus
dans les critères AC ci-dessus. Une erreur ne doit pas être présentée comme un
succès ; les conditions de mise en service manuelles restent distinctes du logiciel.

## Exigences fonctionnelles

- **FR-001** (US1) : Créer une session de huit heures au rôle fixé lors de la connexion ; une nouvelle authentification remplace la session du même navigateur.
- **FR-002** (US1) : Ne livrer ni archives ni données privées à un visiteur anonyme, y compris lors d’une ouverture directe ou d’une navigation côté serveur.
- **FR-003** (US1) : Protéger le cookie de session contre la lecture par les scripts et le transport non sécurisé en production ; ne pas conserver la clé saisie après succès.
- **FR-004** (US2) : Masquer les archives pendant restauration ou recontrôle sans afficher brièvement le formulaire de clé.
- **FR-005** (US2) : Proposer Réessayer lors d’une erreur réseau sans l’interpréter comme un refus d’accès ni déclencher une boucle de rechargements.
- **FR-006** (US2) : Revérifier accès et rôle au retour d’historique, même si l’application a gardé la page en mémoire, ou d’onglet ; ne lancer qu’un contrôle simultané et annuler le contrôle lorsque l’onglet devient masqué.
- **FR-007** (US3) : Invalider la session à la déconnexion, expiration, révocation ou changement d’époque des justificatifs ; conserver les sessions durables valides après redémarrage Cloudflare.
- **FR-008** (US3) : Limiter les mauvaises clés sans bloquer une clé valide derrière le même réseau et refuser les écritures d’un lecteur ou d’une origine étrangère.
- **FR-009** (US3) : Signaler une déconnexion non confirmée et permettre de la relancer.
- **FR-010** (US2) : Conserver les données affichées lors d’une panne passagère de l’actualisation, avec un avertissement ; ne jamais les conserver après un refus d’accès ou une absence.
- **FR-011** (US2) : Garder la page montée, masquée et hors d’atteinte du clavier et des lecteurs d’écran pendant le contrôle ; la rétablir telle quelle s’il réussit.
- **FR-012** (US2) : Ne pas recharger un document quand seule la section placée après `#` dans l’adresse change ; ne défiler jusqu’à cette section qu’à l’arrivée du texte, pas à chaque actualisation.

### Entités métier

- Session : identifiant aléatoire, rôle, échéance huit heures après authentification et époque de justificatifs.
- Contrôle : en cours, autorisé, refusé ou erreur réseau ; les archives restent masquées pendant le contrôle.
- Déconnexion : invalide session et cookie ; propagée aux autres onglets.

## Critères de succès

- **SC-001** : le parcours « Accéder au carnet privé » produit tous les résultats de AC-001, AC-002, AC-003 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-002** : le parcours « Restaurer et revérifier une session » produit tous les résultats de AC-004, AC-005, AC-006, AC-010, AC-011, AC-012 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-003** : le parcours « Terminer ou refuser une session » produit tous les résultats de AC-007, AC-008, AC-009 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.

## Hypothèses, dépendances et exclusions

- Le périmètre est le comportement du dépôt au 31 octobre 2026, pas une certification de production.
- Les acteurs sont administrateur, lecteur autorisé et visiteur anonyme ; les contrôles utilisent des données fictives.
- Les droits et sessions sont définis dans [006](../006-connexion-comptes/spec.md) et [007](../007-sessions-privees/spec.md).
- La publication commune et ses horaires relèvent de [005](../005-acces-planifie/spec.md) ; le catalogue d’événements relève de [009](../009-journal-historique/spec.md).
- Hors périmètre : Renouvellement glissant, accès hors ligne aux archives privées, stockage des clés dans le navigateur.

## Traçabilité

Voir [les preuves et limites](validation.md), [le plan](plan.md), [les tâches](tasks.md)
et [le guide de validation](quickstart.md). Chaque FR possède un scénario AC et une
preuve automatique disponible ou une procédure manuelle explicitement non attestée.
