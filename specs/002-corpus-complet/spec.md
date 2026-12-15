# Spécification fonctionnelle : Transfert, publication et conservation du corpus

**Identifiant** : `002-corpus-complet` · **Date** : 31 octobre 2026

**Statut** : référence du comportement existant, complétée par les issues #121 et #124.
**Demande** : terminer la couverture fonctionnelle par spécifications et traçabilité.
**Branche de travail** : `chore/setup-spec-kit` ; indépendante de cet identifiant.

Les critères ci-dessous définissent les résultats attendus. Leur traçabilité
distingue les tests disponibles des contrôles de mise en service.

Les détails techniques et états datés antérieurs sont conservés dans la
[référence détaillée](reference.md). En cas de divergence, les exigences ci-dessous
décrivent le contrat actuel ; un état historique ne devient pas une preuve actuelle.

## Scénarios utilisateur et acceptation

### US1 — Recevoir un inventaire cohérent (priorité P1)

**Valeur** : recevoir un inventaire cohérent en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-001 · FR-001** — Étant donné un manifeste incomplet ou un chemin échappé, lorsque l’action « commencer un transfert » est effectuée, alors le lot est refusé sans publication partielle ni date source inventée.
- **AC-002 · FR-002** — Étant donné un transfert interrompu après réception de plusieurs fichiers, lorsque l’action « reprendre le même lot » est effectuée, alors les octets vérifiés sont réutilisés ; les fichiers manquants seuls sont transférés.
- **AC-003 · FR-003** — Étant donné deux réceptions concurrentes ou un lot invalidé, lorsque l’action « terminer la réception » est effectuée, alors aucun original invalide n’est visible ni retenu comme contenu valide.

### US2 — Publier un lot validé (priorité P2)

**Valeur** : publier un lot validé en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-004 · FR-004** — Étant donné un ancien corpus publié et un nouveau lot partiel, lorsque l’action « consulter le site puis valider le lot » est effectuée, alors le lecteur conserve l’ancien instantané jusqu’à publication effective.
- **AC-005 · FR-005** — Étant donné un lot complet et un autre en cours, lorsque l’action « publier le lot complet puis répéter l’action » est effectuée, alors une seule publication est créée ; le transfert en cours reste inchangé.

### US3 — Conserver et consulter les originaux (priorité P2)

**Valeur** : conserver et consulter les originaux en conservant les droits et la provenance des documents.

**Validation indépendante** : préparer les états ci-dessous sur données fictives,
puis vérifier chaque résultat sans dépendre d’un autre parcours de ce domaine.

- **AC-006 · FR-006** — Étant donné une pression de stockage avec versions anciennes et lecture active, lorsque l’action « importer de nouveaux fichiers » est effectuée, alors les versions courantes et lectures restent protégées ; l’import est refusé si la place sûre manque.
- **AC-007 · FR-007** — Étant donné un lien vers des octets purgés, lorsque l’action « ouvrir l’ancien lien puis retransférer une révision valide » est effectuée, alors l’absence est expliquée ; aucune réutilisation de métadonnées seules ne simule des octets présents.
- **AC-008 · FR-008** — Étant donné un atlas direct ou dans un ZIP contenant des scripts, lorsque l’action « interagir avec l’atlas et ses liens » est effectuée, alors les interactions locales fonctionnent, cookies et parent restent inaccessibles, aucun contenu ne sort vers un site tiers.
- **AC-009 · FR-009** — Étant donné 16 Mio libres, 160 copies de 1 Mio éligibles et un lot dont le premier fichier fait 160 Mio, les passes se poursuivent sans rejouer l’envoi à chaque passe. Après interruption, le nettoyage et la réception reprennent. La publication courante reste disponible jusqu’à la publication du lot complet à partir de 20 h, heure de Paris.
- **AC-010 · FR-010** — Étant donné un contenu partagé et un déficit, l’API d’administration compte chaque empreinte une fois et indique le volume protégé. Elle distingue le nettoyage en cours, le quota journalier et le manque durable de capacité avec le déficit en octets. L’épuisement des copies éligibles met fin au nettoyage.

### US4 — Étendre la capacité avec R2 privé (priorité P1)

**Valeur** : recevoir les fichiers en attente et déplacer les octets conservés
vers R2 privé, avec un budget administré sous la franchise Standard.

- **AC-011 · FR-011** — Étant donné un budget proche du plafond et deux réceptions concurrentes ou reprises, seules les opérations qui tiennent dans le budget sont engagées. Les réservations, objets temporaires et opérations déjà tentées restent comptés après interruption. Le statut signale l’approche d’un plafond.
- **AC-012 · FR-012** — Étant donné un pilote synthétique et un lot précédemment publié, seuls les deux identifiants pilotes peuvent créer de nouveaux objets sur R2 pendant le pilote. Une taille, empreinte ou validation incorrecte laisse la publication précédente visible. Le lot complet est consultable via les téléchargements authentifiés après publication et reste inaccessible sans autorisation.
- **AC-013 · FR-013** — Étant donné des copies SQLite vérifiées et une interruption de copie, l’opérateur peut reprendre par passes, rapprocher les empreintes, tailles et nombres, puis basculer seulement après la publication complète du pilote et la vérification des octets conservés. Les versions et références de publication sont identiques avant et après la bascule.
- **AC-014 · FR-014** — Étant donné R2 indisponible après le pilote, l’administrateur peut privilégier SQLite puis, si nécessaire, rétablir le lot de repli complet et suspendre les publications du corpus. Les copies SQLite conservées restent lisibles. Un lecteur ne peut pas ordonner cette opération.

### Cas limites

Les scénarios de refus, interruption, absence et changement d’état sont inclus
dans les critères AC ci-dessus. Une erreur ne doit pas être présentée comme un
succès ; les conditions de mise en service manuelles restent distinctes du logiciel.

## Exigences fonctionnelles

- **FR-001** (US1) : Refuser tout inventaire incomplet, doublon, chemin sortant du dossier source ou révision contradictoire ; conserver null pour les métadonnées absentes.
- **FR-002** (US1) : Vérifier tailles et empreintes avant rattachement ; reprendre sans retransmettre les originaux déjà vérifiés et ne pas créer de lot pour un manifeste inchangé.
- **FR-003** (US1) : Rendre validation et rattachement atomiques ; une erreur, concurrence ou invalidation ne doit pas promouvoir des octets orphelins.
- **FR-004** (US2) : Distinguer réception, validation et publication ; ne rendre lisible que le corpus publié, en conservant le précédent jusqu’au basculement complet.
- **FR-005** (US2) : Autoriser la publication manuelle du dernier lot validé à l’administrateur ; refuser lecteur, lot incomplet ou remplacé et préserver la date lors d’un rejeu.
- **FR-006** (US3) : Conserver octets, versions et provenance. Appliquer le plafond des originaux configuré par installation, de 3 Gio par défaut. Appliquer aussi le plafond de la base SQLite des profils historiques, de 4 Gio par défaut. Purger seulement les anciens octets remplacés non protégés.
- **FR-007** (US3) : Signaler explicitement un original purgé sans effacer son historique et permettre sa restauration par un nouveau transfert vérifié.
- **FR-008** (US3) : Isoler les atlas HTML de la session et du document parent, bloquer leur navigation externe tout en conservant leurs interactions internes et le téléchargement exact.
- **FR-009** (US3) : Anticiper les envois avec des seuils configurables à 85 % et 75 % par défaut. Poursuivre les passes bornées sur une alarme durable. Reprendre la même opération Work dès que le statut indique la place nécessaire, même après épuisement de ses trois reprises ordinaires.
- **FR-010** (US3) : Exposer le budget et la saturation via le statut de transfert et l’API d’administration. Compter séparément les octets stockés, réservés, libres, récupérables et protégés. Consigner la dernière passe, le cumul et la raison d’un arrêt.
- **FR-011** (US4) : Séparer les budgets R2 en octets, opérations A et opérations B. Réserver avant une opération concurrente ou reprise. Exiger une revue d’usage du compte, une marge sous la franchise et un pilote plafonné à 1 Gio.
- **FR-012** (US4) : Maintenir R2 désactivé par défaut. Réserver la création d’objets R2 aux fichiers pilotes configurés en phase pilote. Préserver la limite de 256 Mio par fichier, les vérifications d’identité, de taille et de SHA-256, l’accès privé et la validation atomique à partir du manifeste complet.
- **FR-013** (US4) : Copier et vérifier R2 par empreinte unique en passes reprenables. Conserver SQLite comme source de vérité pour le catalogue. Autoriser la bascule après rapprochement des octets conservés et vérification du lot pilote publié. La bascule limitée au lot visible exige un rapprochement et une vérification des téléchargements de ce lot. L'historique continue de privilégier SQLite. Préserver les copies SQLite pendant la période de retour arrière.
- **FR-014** (US4) : Restreindre migration et retour arrière à l’administrateur. Permettre de privilégier SQLite, de retrouver le lot de repli complet et de reprendre la publication après contrôle. Maintenir les horaires 19 h 30 et 20 h à Paris.

### Entités métier

- Lot : identifiant, manifeste, état réception/validé/publié, dates réelles.
- Entrée : identité Library, chemin, taille, empreinte, révision et date source éventuellement nulles.
- Original : octets vérifiés, références depuis versions et protections de lecture ; une purge conserve la trace.
- Emplacement R2 : empreinte vérifiée, clé privée et taille. Une réservation et un journal de reprise suivent les opérations et objets temporaires.

## Critères de succès

- **SC-001** : le parcours « Recevoir un inventaire cohérent » produit tous les résultats de AC-001, AC-002, AC-003 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-002** : le parcours « Publier un lot validé » produit tous les résultats de AC-004, AC-005 ; aucun refus attendu ne devient un succès et aucun état indiqué comme incomplet n’est présenté comme terminé.
- **SC-003** : le parcours « Conserver et consulter les originaux » produit les résultats de AC-006 à AC-010. Un lot incomplet reste invalide et le statut décrit la raison d’un blocage.
- **SC-004** : le parcours « Étendre la capacité avec R2 privé » produit les résultats de AC-011 à AC-014 sur données fictives. Une mise en service réelle est attestée séparément après vérification du compte, du pilote, du rapprochement complet et du retour arrière.

## Hypothèses, dépendances et exclusions

- Le périmètre couvre le contrat corpus v3, la rétention de l’issue #121 et la préparation réversible de R2 de l’issue #124. L’activation réelle et la copie des octets de production relèvent de la mise en service.
- Les acteurs sont administrateur, lecteur autorisé et visiteur anonyme ; les contrôles utilisent des données fictives.
- Les droits et sessions sont définis dans [006](../006-connexion-comptes/spec.md) et [007](../007-sessions-privees/spec.md).
- La publication commune et ses horaires relèvent de [005](../005-acces-planifie/spec.md) ; le catalogue d’événements relève de [009](../009-journal-historique/spec.md).
- Hors périmètre : Export intégral du corpus via l’export des notes ; création de tâche Work ; extension du stockage payant.

## Traçabilité

Voir [les preuves et limites](validation.md), [le plan](plan.md), [les tâches](tasks.md)
et [le guide de validation](quickstart.md). Chaque FR possède un scénario AC et une
preuve automatique disponible ou une procédure manuelle explicitement non attestée.
