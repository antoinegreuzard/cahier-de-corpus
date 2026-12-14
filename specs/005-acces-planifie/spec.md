# Spécification fonctionnelle : Réception planifiée et calendrier de publication

**Identifiant** : `005-acces-planifie` · **Date** : 31 octobre 2026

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

### US1 — Respecter les horaires locaux (priorité P1)

**Valeur** : respecter les horaires locaux en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-001 · FR-001** — Étant donné un instant avant ou après l’échéance et un changement d’heure, lorsque l’action « calculer la prochaine réception » est effectuée, alors la prochaine date est future et reste à 19 h 30 locale.
- **AC-002 · FR-002** — Étant donné des dates autour des transitions calendaires, lorsque l’action « calculer la prochaine publication » est effectuée, alors elle reste future à 20 h locale.

### US2 — Gérer retard et redémarrage (priorité P2)

**Valeur** : gérer retard et redémarrage en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-003 · FR-003** — Étant donné un redémarrage après 20 h avec nouveautés, lorsque l’action « reprendre le backend » est effectuée, alors une seule publication effective est créée ; avant 20 h, l’échéance du jour n’est pas anticipée, mais une échéance passée manquée peut être rattrapée ; le premier contrôle sans historique initialise l’état sans publier.
- **AC-004 · FR-004** — Étant donné un lot complet reçu après 20 h, lorsque l’action « terminer le transfert puis contrôler la publication » est effectuée, alors l’état publié reflète le contrôle réel ; aucune publication de lot incomplet n’a lieu.
- **AC-007 · FR-007** — Étant donné un index actif ou un environnement d’aperçu, lorsque l’action « exécuter la maintenance ou démarrer l’aperçu » est effectuée, alors la prochaine publication réelle est préservée ; l’aperçu ne publie pas automatiquement.

### US3 — Autoriser la mise en service sur preuves (priorité P2)

**Valeur** : autoriser la mise en service sur preuves en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-005 · FR-005** — Étant donné un parcours local réussi sans exécution Work planifiée, lorsque l’action « préparer la mise en service » est effectuée, alors les conditions non prouvées sont affichées comme telles.
- **AC-006 · FR-006** — Étant donné une mise en service explicitement autorisée, lorsque l’action « inspecter puis configurer la tâche » est effectuée, alors aucun doublon n’est créé ; 19 h 30 et 20 h restent distincts.
- **AC-008 · FR-008** — Étant donné une tâche Work recevant un résultat inchangé ou un échec, lorsque l’action « appliquer la règle de notification » est effectuée, alors le reçu courant notify=false impose le silence en l’absence de nouveau nettoyage ou incident ; un compteur changed historique et une publication ancienne ne déclenchent pas de bilan, et l’échec reste explicite.

### Cas limites

Les scénarios de refus, interruption, absence et changement d’état sont inclus
dans les critères AC ci-dessus. Une erreur ne doit pas être présentée comme un
succès ; les conditions de mise en service manuelles restent distinctes du logiciel.

## Exigences fonctionnelles

- **FR-001** (US1) : Calculer la réception à 19 h 30 Europe/Paris sans programmer de tâche lors du calcul.
- **FR-002** (US1) : Publier à 20 h Europe/Paris en tenant compte des deux changements d’heure, années bissextiles et changements d’année.
- **FR-003** (US2) : Ne publier que les contenus prêts ; rattraper un contrôle manqué après redémarrage sans répéter une publication.
- **FR-004** (US2) : Gérer explicitement un transfert terminé après l’échéance tout en conservant les dates réelles et la séparation validation/publication.
- **FR-005** (US3) : Exiger les preuves d’accès aux originaux, persistance, reprise et notification dans le contexte planifié avant activation. Work emploie la Bibliothèque native et le jeton OAuth du plugin, sans clé administrateur ou Cloudflare dans la tâche ; le CLI historique exige des secrets injectés séparément.
- **FR-006** (US3) : Vérifier les tâches déjà présentes avant de créer une seule synchronisation quotidienne et préserver les tâches de recherche existantes.
- **FR-007** (US2) : Préserver l’échéance de publication pendant la maintenance de l’index et désactiver les alarmes planifiées en préproduction.
- **FR-008** (US3) : Notifier seulement un changement confirmé du passage, un nouveau nettoyage confirmé, un échec ou une intervention nécessaire ; rester silencieux lorsque le reçu courant impose notify=false et qu’aucun nouvel incident/nettoyage ne le justifie. Ne pas utiliser le compteur changed ou notify du reçu historique de status pour notifier un rejeu.

### Entités métier

- Échéance : heure locale Europe/Paris, réception proposée à 19 h 30 et publication à 20 h.
- Publication : dernier contrôle et date effective, sans événement fictif pour un contenu inchangé.
- Preuve opérationnelle : contexte planifié, accès source, persistance et reçus de deux essais.

## Critères de succès

- **SC-001** : le parcours « Respecter les horaires locaux » produit tous les résultats de AC-001, AC-002 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-002** : le parcours « Gérer retard et redémarrage » produit tous les résultats de AC-003, AC-004, AC-007 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-003** : le parcours « Autoriser la mise en service sur preuves » produit tous les résultats de AC-005, AC-006, AC-008 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.

## Hypothèses, dépendances et exclusions

- Le périmètre est le comportement du dépôt au 31 octobre 2026, pas une certification de production.
- Les acteurs sont administrateur, lecteur autorisé et visiteur anonyme ; les contrôles utilisent des données fictives.
- Les droits et sessions sont définis dans [006](../006-connexion-comptes/spec.md) et [007](../007-sessions-privees/spec.md).
- La publication commune et ses horaires relèvent de [005](../005-acces-planifie/spec.md) ; le catalogue d’événements relève de [009](../009-journal-historique/spec.md).
- Hors périmètre : nouvelles synchronisations récurrentes, changement d’heure ou de clé, utilisation d’un fuseau UTC fixe. La demande opérationnelle du 31 octobre autorise la correction de la règle de notification de la tâche existante et la recette des canaux. Un contrôle ponctuel clairement identifié comme fictif peut servir de témoin Push sans toucher au corpus ; aucune récurrence de test ne reste active. Voir plan.md, quickstart.md et le rapport d’exécution.

## Traçabilité

Voir [les preuves et limites](validation.md), [le plan](plan.md), [les tâches](tasks.md)
et [le guide de validation](quickstart.md). Chaque FR possède un scénario AC et une
preuve automatique disponible ou une procédure manuelle explicitement non attestée.
