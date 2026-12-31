# Corpus complet : transfert Work et lecture sur le site

> Référence fonctionnelle migrée depuis `docs/full-corpus.md` le 31 octobre 2026.
> Les états et preuves datés ci-dessous sont conservés ; cette migration ne valide
> ni une nouvelle implémentation ni une mise en service. Voir [le catalogue](../README.md).

Le transfert parcourt récursivement le dossier configuré par `CAHIER_CORPUS_FOLDER_ID`. Il conserve le carnet et ses versions antérieures. Le lecteur « Tout le corpus » expose les dossiers, les originaux, les liens relatifs et les atlas HTML. Le [connecteur à quatre fichiers](../003-connecteur-work/spec.md) décrit le contrat historique. Une pièce d’archive est consultable depuis son ZIP et garde une identité distincte d’un fichier Library individuel.

## Stockage et publication

- Les originaux peuvent être conservés dans le Durable Object SQLite, en morceaux de 256 Kio adressés par SHA-256 et lus en flux. Une configuration [R2 privée](../../docs/corpus-r2-rollout.md) peut aussi stocker leurs octets. Les octets identiques sont dédupliqués et un envoi partiel reste invisible.
- Le Durable Object SQLite existant conserve les identités, métadonnées,
  empreintes, versions et reçus. Les anciens imports restent dans leurs tables.
- Un inventaire complet prépare une session durable. Les fichiers arrivés sont
  réutilisables après interruption ; un lot partiel n’est jamais visible.
- La validation finale exige tous les octets et un nouvel inventaire complet
  identique. Un fichier manquant, changé ou illisible bloque cette validation.
- Avant 20 h Paris, le lot validé attend 20 h. Après 20 h, il devient publiable
  dès sa validation ; une alarme traite ce retard sans attendre le lendemain.
  Les changements d’heure suivent `Europe/Paris`.
- Une disparition du nouvel inventaire retire le chemin de la nouvelle vue,
  mais conserve sa dernière version dans les publications antérieures. Les
  versions plus anciennes restent soumises à la rétention ci-dessous. Une réapparition
  conserve une numérotation croissante des versions.

L’horaire de réception cible le démarrage du travail Work. Le transfert initial peut nécessiter plusieurs exécutions. L’ancien lot publié reste consultable pendant toute la préparation.

## Budget du stockage existant

La [tarification officielle des Durable Objects SQLite](https://developers.cloudflare.com/durable-objects/platform/pricing/#sqlite-storage-backend)
prévoit 5 Go de données incluses sur le plan gratuit ; ses quotas journaliers
sont 100 000 lignes écrites et 5 millions lues. Un dépassement du plan gratuit
bloque les opérations plutôt que de déclencher une facturation automatique.
Le code ne change aucun abonnement ou réglage de facturation du compte.

Par défaut, le plafond est de **3 Gio d’originaux uniques**, réservations d’envoi
incluses, et de **4 Gio pour la base SQLite** des profils historiques. Chaque
installation peut régler ces limites. Les métadonnées, index, anciennes versions
et autres services du compte consomment aussi du stockage.

Lors de la préparation du lot, le serveur estime le volume à recevoir à partir
des fichiers manquants. Cette estimation peut dépasser le volume réellement stocké
si différents fichiers ont la même empreinte. Dès que la projection atteint 85 %
du plafond, le serveur programme une rétention visant 75 %. Les variables du
Worker `CORPUS_RETENTION_TRIGGER_PERCENT` et `CORPUS_RETENTION_TARGET_PERCENT`
permettent de régler ces seuils, avec `0 < cible < déclenchement ≤ 100`. Toute
variable absente prend sa valeur par défaut. Si la paire résultante est
invalide, les deux seuils reprennent leurs valeurs par défaut. Les plafonds de
l’installation fixent les limites d’admission. Le nettoyage traite les **anciens
contenus remplacés**, du plus ancien au plus récent.
Une copie n'est supprimable que si **chaque fichier qui l'utilise possède une
version plus récente, vérifiée, conservée et déjà publiée**. Sont toujours protégés :

- la publication actuellement visible et le dernier lot validé ;
- la dernière version publiée de chaque fichier, même disparu de la Bibliothèque ;
- les fichiers uniques, les contenus partagés avec une version protégée, les
  transferts encore valides et les téléchargements en cours ;
- tous les originaux dans la Bibliothèque source : la purge concerne seulement
  les anciennes copies du corpus complet stockées sur le site.

Un transfert remplacé par la validation d'un autre lot ne peut plus être publié :
il ne protège donc plus les contenus qu'il a reçus. Ceux qu'aucun autre lot ne
protège sont supprimables. Un transfert ultérieur peut les envoyer de nouveau.

Les métadonnées, empreintes et numéros des versions purgées restent conservés
pour la traçabilité et les contrôles de cohérence. Les octets sont supprimés
transactionnellement, avec un bilan `storage.lastPrune` dans `cahier_corpus_status`
(`at`, `contents`, `bytes` pour la dernière passe de nettoyage). Une ancienne
publication peut donc contenir des versions devenues indisponibles. Leur lien
renvoie HTTP 410 avec un message explicite ; elles ne sont plus proposées dans
le sélecteur des versions disponibles. La publication courante reste complète.

L’alarme du Durable Object exécute des passes d’au plus 32 contenus. La demande
est durable et le nettoyage continue après interruption, sans que la tâche Work
relance les envois pour déclencher chaque passe. Le serveur s’arrête lorsque la
cible est atteinte ou lorsqu’il ne reste plus de copie éligible. Un même blob
peut être référencé par plusieurs versions et compte pour son seul volume réel.
Le champ `corpusStorage` de l’API privée `GET /api/admin/status` indique les octets
stockés, réservés, libres, récupérables et protégés, le volume SQLite, le résultat
de la dernière passe et le cumul des passes automatiques depuis la mise à jour.
Le nettoyage réservé aux ZIP retirés de la racine dispose de son propre bilan.

`CORPUS_RETENTION_RETRY_REQUIRED` indique à Work d’attendre l’évolution du statut.
Après une erreur de capacité transitoire, la tâche peut reprendre le même envoi
dans l’exécution courante dès que le déficit bloquant disparaît, même après ses
trois reprises ordinaires. La synchronisation du profil Node reste en file et
reprend seule après le nettoyage, même s'il doit attendre la fin d'une lecture.
Elle n'interroge pas la source pendant ce temps. Cette attente ne compte pas parmi les échecs de la source. `CORPUS_STORAGE_BUDGET_REACHED` correspond aux limites
d’admission. Le statut indique en octets la place manquante pour l’opération et
la marge manquante par rapport à la cible. Les métadonnées et les versions
protégées peuvent finir par occuper à elles seules le budget. La comparaison
de capacité et de coûts avec R2 est documentée séparément. Voir [le contrat](contracts/interface.md)
et [l’étude de capacité](../../docs/corpus-capacity.md).

Ce mécanisme s'applique au corpus complet. Le petit historique de l'ancien
import des quatre documents demeure conservé et entre dans la taille globale
de la base ; il n'est pas purgé par cette politique.
Un quota journalier atteint impose une reprise après son renouvellement ; le
transfert initial ne doit pas être promis en une seule exécution.

Le budget de stockage et l'avancement sont maintenus par des compteurs SQLite
transactionnels. Ils incluent les réservations, la déduplication, les purges et
les annulations, sans parcourir tous les fichiers à chaque envoi ou lecture
d'état. Les sessions créées avant cette optimisation sont recomptées une seule
fois, à leur première lecture d'état ; leur identifiant et leurs contenus restent
inchangés. La liste des manquants utilise un index dédié.

La préparation charge le dernier inventaire une seule fois et insère les
métadonnées par petits lots transactionnels. Le compteur est initialisé à la fin
de cette transaction ; la validation ne réécrit pas les versions inchangées.
Un inventaire identique au dernier lot validé, dont tous les horodatages source
sont connus, renvoie directement ce lot sans recopier ses milliers de lignes.
Son commit rejoue le reçu original avec `replayed: true, notify: false` : le
compteur `changed` de ce reçu historique ne décrit pas de nouvelles modifications.
Un horodatage absent impose toujours une nouvelle vérification des octets.

L'administration affiche **Réception depuis Work**, la date du dernier lot
validé et l'avancement d'une session inachevée. Cela ne vérifie pas l'activation
de la tâche ni la session utilisateur dans Work. L'ancien indicateur de dossier
local ne doit pas être interprété comme l'état du connecteur Work.
Les essais de préparation et validation sont enregistrés séparément ; une
limite de calcul ou de lignes SQLite donne un code explicite
`CORPUS_CPU_LIMIT_REACHED`, `CORPUS_DAILY_WRITE_LIMIT` ou
`CORPUS_DAILY_READ_LIMIT`, sans exposer les URL de téléchargement.

Ne pas confondre les **200 000 événements de journaux par jour** (Workers Logs)
avec les **5 millions de lignes SQLite lues par jour** (Durable Objects gratuit).
L'échantillonnage des journaux ne réinitialise pas le quota des lectures de données.
Si le commit a une réponse incertaine, relire d'abord le statut de la même session
après réinitialisation du quota à 00 h UTC. Un reçu déjà enregistré doit être
récupéré ; sinon, réessayer le commit avec le même manifeste final contrôlé.
Ne pas créer une session neuve ni renvoyer tous les fichiers pour résoudre cette
incertitude. Un nouvel inventaire sert ensuite à la synchronisation suivante.

## Publication manuelle

Pour une première mise en ligne anticipée, l'administration propose **Publier le
corpus maintenant** en permanence ; il est désactivé lorsqu'aucun lot validé
n'attend sa publication. L'action appelle
`POST /api/admin/publish` avec `{"corpusRunId":"identifiant du lot affiché"}`.
Elle exige l'accès administratif et refuse un lot incomplet ou remplacé par un
lot validé plus récent. Un rejeu conserve la date de publication initiale.
La publication automatique à 20 h et les transferts en cours restent inchangés.
Les outils de synchronisation ne déclenchent pas cette publication manuelle.

## Catalogue et exclusions du site

« Journal » présente les résumés des publications effectivement mises en ligne,
et « Historique » détaille leurs fichiers ajoutés, modifiés et retirés, avec accès
aux versions conservées. Le catalogue `/api/publication-catalog` réunit le corpus
et l'ancien carnet ; l'accueil et le Journal utilisent la même source. Les listes
sont paginées (20 publications, 50 changements par page). Plusieurs transferts
validés puis rendus publics ensemble forment une seule publication, datée de
`published_at`, et non de leur validation ou de l'horaire prévu. Un transfert
inchangé ne crée pas un nouveau bilan. Les retraits pointent vers l'ancienne
publication ; une version purgée garde sa trace sans lien de téléchargement.

Les publications déjà présentes sont rattrapées sans nouvel import ni nouvelle
publication. Leurs résumés sont persistés transactionnellement, une seule fois,
et les détails réutilisent un seul comparatif de métadonnées en mémoire. La
lecture ordinaire du journal ne reparcourt pas les anciens inventaires. L'API
historique `/api/publications` reste celle du carnet pour préserver les exports.

« Documents » et l'accueil utilisent `/api/document-catalog` : tous les fichiers
du corpus publié, complétés des notes du carnet qui n'y figurent pas déjà.
Chaque carte du corpus ouvre le même lecteur que « Tout le corpus ». La recherche
porte sur les titres et chemins ; les notes du carnet conservent leur recherche
dans le texte. La pagination propose 24 fichiers (100 maximum par appel API).
L'index des métadonnées est gardé en mémoire pour éviter de relire toutes les
lignes SQLite à chaque page ou recherche ; les originaux ne sont pas chargés.

Les ZIP directement à la racine sont exclus du site, y compris dans les anciens
lots publiés, et des prochains transferts. Les ZIP des sous-dossiers restent
inclus. Le serveur normalise cette exclusion dans `begin` et `commit` : un
inventaire natif complet peut encore contenir ces entrées. Une session non validée
créée avant cette règle doit repartir d'un `begin` cohérent ; les autres octets
inchangés restent réutilisés. Les anciens reçus restent des preuves intactes.

`DELETE /api/admin/corpus/root-archives` supprime uniquement les contenus de ces
ZIP qui ne sont référencés par aucun autre chemin. L'action exige l'administration,
respecte les lectures en cours et conserve les métadonnées. Les originaux de la
Bibliothèque restent inchangés. Cette suppression explicite est distincte de la
purge automatique des anciennes versions décrite ci-dessus.

## Contrat d’export schema_version 3

Exemple de fichier JSON avec des identifiants fictifs :

```json
{
  "schema_version": 3,
  "folder": {
    "id": "00000000000000000000000000000001",
    "path": "/Corpus de démonstration"
  },
  "complete": true,
  "files": [
    {
      "libraryId": "libfile_exemple",
      "path": "Sources/exemple.pdf",
      "transportId": "file_EXEMPLE",
      "revision": null,
      "bytes": 12345,
      "modifiedAt": "2026-01-01T00:00:00Z",
      "mime": "application/pdf"
    }
  ]
}
```

Chaque fichier ordinaire doit figurer, quelle que soit son extension. Exclure
les dossiers de `files`, mais les parcourir tous. Exclure seulement les ZIP
directement à la racine ; conserver les archives des sous-dossiers, scripts,
JSON et images. Les chemins sont relatifs à la racine exacte, sans
traversée `..`, doublon ou identité inventée. Les fichiers sont identifiés par
`library_file_id`, jamais uniquement par nom ou `file_id` de transport.
`revision` est une chaîne d’entier positif ou `null` ; `modifiedAt` et `mime`
peuvent également être `null`. Taille et identités doivent être connues.

Limites : 20 000 fichiers, manifeste de 12 Mio maximum, 256 Mio par original. Les originaux peuvent être transférés séparément en flux.

Le script `scripts/corpus-export.py` normalise l’inventaire natif fourni et
prépare des lots à partir des téléchargements officiels. Il ne télécharge rien,
n’importe rien et n’exécute aucun contenu du corpus :

```sh
python scripts/corpus-export.py inventaire.json export/
python scripts/corpus-export.py inventaire.json export/ \
  --files miroir/corpus --after inventaire-apres.json --missing statut.json
```

Le second inventaire doit être fraîchement relu, pas recopié. Les contrôles
avant/après sont une preuve de cohérence de l’export ; ils ne prouvent pas une
lecture simultanée de tous les fichiers. Le serveur n’a pas d’API Library native
indépendante : Work atteste la provenance ; le serveur vérifie les octets et SHA-256.

## Outils du connecteur

Dans Work, les paramètres `manifest`, `file` et `archive` attendent un **chemin
local absolu**. Le runtime assure le transfert du fichier et fournit au serveur
la référence interne `{download_url, file_id, mime_type?, file_name?}`. Ne pas
fabriquer cette référence, fournir un lien de consultation Library ou conserver
les liens temporaires dans le prompt ou les logs.

1. `cahier_corpus_begin(manifest)` valide l’inventaire et retourne `run.id`,
   `counts` et les 100 premiers `missing`. Refaire l’appel avec le même inventaire
   reprend la session ; les octets déjà validés avec les mêmes métadonnées sont
   réutilisés. Cette réutilisation exige une date source non nulle.
2. `cahier_corpus_status(runId, offset=0)` donne les fichiers restant à envoyer.
   Après chaque envoi, **relire la page zéro** : la liste des manquants rétrécit.
   Une pagination avec offsets croissants pendant les mutations sauterait des fichiers.
3. Pour chaque original : `cahier_corpus_file(runId, libraryId, file, sha256,
metadataAfter)`. `metadataAfter` reprend exactement les sept champs du fichier
   dans l’inventaire, relus après son téléchargement. SHA-256 est calculé sur les
   octets originaux. Le stockage contrôle la taille réelle du flux et son SHA-256
   avant de rendre les morceaux lisibles.
4. Pour les petits fichiers : `cahier_corpus_pack(runId, archive)`. Un ZIP contient
   `manifest.json` et `files/<libraryId>` ; le manifeste est
   `{"files":[{"libraryId":"...","metadataAfter":{...},"sha256":"..."}]}`.
   Maximum 100 fichiers, 8 Mio compressés, 16 Mio décompressés, 8 Mio par entrée,
   1 Mio de manifeste. Tous les octets sont vérifiés avant d’enregistrer les reçus.
   L’exporteur garde une marge avec des lots de 7 Mio de fichiers bruts.
5. Quand `received == total`, relire **toute** l’arborescence et la pagination.
   `cahier_corpus_commit(runId, manifest)` valide ce manifeste final. Un reçu
   indique `changed`, `releaseAt`, `notify` et `published: false` : l’alarme publie.
   Rejouer un commit déjà confirmé retourne `replayed: true`, `notify: false`.

Une source changée exige un inventaire neuf et un nouveau `begin` ; les fichiers
restés identiques restent réutilisables. Ne pas corriger les métadonnées pour
forcer un import. Une réponse d’envoi perdue se résout par `status` ou répétition
du même envoi, jamais en inventant un reçu.

## Lecteur et liens

Les liens Markdown relatifs et ceux ancrés dans le dossier Work d’origine se
résolvent dans la même publication, y compris avec des fragments, des espaces
et des accents. Un nom accentué peut être composé (NFC) ou décomposé (NFD), comme
sur macOS : les deux formes désignent le même fichier, dossier ou membre de ZIP.
Si un ZIP contient les deux, ce sont deux pièces distinctes : le nom exact est
choisi, l’autre forme ne sert qu’à défaut.
Les chemins déjà enregistrés et les empreintes ne changent pas. Les Markdown, textes,
JSON, CSV, images et PDF ont un lecteur ; tous les formats gardent un téléchargement.
Les scripts du corpus restent du texte et ne sont pas exécutés par l’importeur.

Les HTML s’affichent dans une iframe à origine opaque, sans accès à la session,
au réseau, aux formulaires ou au parent. Les images/CSS/scripts locaux sont
recherchés dans le même lot et intégrés ; les interactions locales du document
peuvent fonctionner. Les liens internes sont transmis au lecteur après validation.
Les dépendances externes et imports CSS distants ne sont pas chargés ; les liens
externes HTML restent consultables dans l’original téléchargé. Les originaux
ne sont jamais modifiés par cette adaptation d’affichage.

Les réponses HTML exécutables exigent les en-têtes navigateur
`Sec-Fetch-Dest: iframe` et `Sec-Fetch-Site: same-origin`. Une ouverture directe,
un navigateur sans ces en-têtes ou une iframe extérieure est redirigé vers
le lecteur protégé du site, avec le chemin, la publication et le membre ZIP
conservés. Cette protection complète la CSP du document et celle du parent,
qui interdit les navigations externes de l’iframe. Les téléchargements restent
des pièces jointes intactes ; l’authentification reste obligatoire avant ce contrôle.

Les ZIP sont lus par plages, sans décompresser toute l’archive. Le lecteur
affiche leurs membres, avec provenance et contrôle CRC. Un lien manquant
propose les membres portant exactement ce nom dans les archives du même dossier,
sans choisir silencieusement entre plusieurs candidats. La recherche est paginée
et signale les archives non inspectables. Un téléchargement de ZIP reste intact.

Limites d’aperçu : 24 Mio pour un texte ou membre décompressé, 20 000 entrées ZIP,
32 Mio de dépendances HTML intégrées. Un dépassement propose le téléchargement
original ; il ne supprime pas le fichier du corpus. Les liens hors du dossier
autorisé ne sont pas réécrits comme s’ils en faisaient partie.

## Mise en service

1. Exécuter `npm run verify`. Le [corpus fictif local](../../README.md#essayer-en-local) permet de contrôler les lecteurs et les formats.
2. Configurer `CAHIER_CORPUS_FOLDER_ID` avec les 32 caractères hexadécimaux minuscules fournis par Library, sur le Worker et, le cas échéant, dans l’environnement de `scripts/corpus-export.py`. Configurer `OAUTH_KV` pour le connecteur Work, avec le namespace de sa propre installation.
3. Dans une instance de test, autoriser le connecteur avec le scope `cahier.corpus`, vérifier un transfert complet et confirmer le rejeu sans doublon. Contrôler la conservation des liens relatifs, des titres et des originaux.
4. Vérifier la réception et la publication séparément sur le corpus fictif. Le [protocole de démonstration](../../docs/work-corpus-prompt.txt) résume les contrôles à exercer.

Conserver le point de reprise et le dernier lot publié lorsque le transfert échoue. Préparer le retour arrière avant d’activer une purge des copies stockées.
