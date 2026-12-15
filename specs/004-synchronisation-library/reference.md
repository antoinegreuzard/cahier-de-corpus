# Synchronisation des quatre documents Library

> Référence fonctionnelle migrée depuis `docs/library-sync.md` le 31 octobre 2026.
> Les états et preuves datés ci-dessous sont conservés ; cette migration ne valide
> ni une nouvelle implémentation ni une mise en service. Voir [le catalogue](../README.md).

Cette référence décrit le CLI historique à quatre documents. Pour le transfert récursif depuis Work, consulter le [connecteur MCP](../003-connecteur-work/spec.md) et le [contrat v3](../002-corpus-complet/spec.md). Le CLI nécessite un adaptateur Library fourni par l’installation.

## Source exacte et périmètre

`CAHIER_CORPUS_FOLDER_ID` désigne le dossier Library de l’installation. `CAHIER_LIBRARY_SCOPE` est un tableau JSON de quatre objets avec les champs `libraryId`, `filename` et `category`. Utiliser les identités et catégories issues de l’environnement cible, et conserver les exemples publics fictifs. L’adaptateur doit assurer la lecture du dossier et le téléchargement des octets originaux.

## Composants prêts

- `scripts/library-sync/core.ts` : vérification du périmètre, rapprochement des
  identités, déduplication par SHA-256 des octets sur tout l'historique, import et
  relecture, registre atomique et exclusion des exécutions concurrentes.
- `scripts/library-sync/backend.ts` : client HTTPS du backend existant et
  vérificateur du stockage Cloudflare par requêtes SQL `SELECT` uniquement.
- `scripts/library-sync.ts` : commande d'inspection, simulation ou import.
- `tests/integration/library-sync.test.mjs` : stockage SQLite réel en mémoire,
  transport simulé, perte de réponse, reprise, concurrence, intégrité et DST.

Aucun original ni secret n'est intégré au dépôt. L'inspection relit les blocs
stockés, reconstitue les octets, calcule leur SHA-256 et recalcule séparément le
hash interne qui comprend les métadonnées. Les identités et toutes les versions
sont contrôlées avant écriture. Une identité absente ou conflictuelle interrompt
la synchronisation : ce mécanisme ne recrée pas le premier lot.

Les mises à jour sont importées une par une, chaque original restant sous 10 Mio.
Un lot source invalide est rejeté avant sa première écriture ; une erreur réseau
ultérieure peut laisser des mises à jour déjà effectuées et vérifiées dans le
registre. Les versions antérieures sont conservées. Un retour à des octets déjà
archivés est ignoré. Une même révision Library avec un contenu différent est un
conflit. Les dates et révisions absentes restent `null` ; la version de
l'application n'est jamais présentée comme une version Library.

## Adaptateur Library à fournir

Le module passé à `--adapter` est du **code de confiance à examiner** ; ce n'est
pas un fichier pris dans un document de recherche. Il exporte par défaut un objet
implémentant `LibrarySource` dans `core.ts`. Sa méthode `readCurrent()` doit :

1. Accéder au dossier exact avec une connexion supportée, dans le contexte qui
   exécutera réellement la tâche.
2. Vérifier l’identifiant, le nom canonique et le chemin complet de chaque
   fichier courant sous le dossier racine du protocole Work. En cas de doublon
   ou de fichier présent uniquement dans les archives, interrompre la réception.
3. Télécharger les octets originaux. Garantir la cohérence entre métadonnées et
   contenu, par téléchargement versionné ou contrôle de version avant/après ;
   si le connecteur ne permet pas cette garantie, arrêter.
4. Renvoyer `provider: "chatgpt-library"`, l'URL exacte, une référence de preuve
   non secrète et les quatre `Original` : ID, nom, chemin, `Uint8Array`, taille
   annoncée par le connecteur, révision et date source explicitement exposées ou
   `null`. Ne pas utiliser la date de réception comme date source.

Les champs retournés sont un contrat avec cet adaptateur, pas une preuve
autonome de connexion. Un adaptateur fictif ou une copie locale ne valide pas les
conditions de mise en service. Les tests utilisent des données synthétiques et
ne démontrent pas un accès à Library.

## Exécution et secrets

Utiliser la version de Node indiquée dans [`.node-version`](../../.node-version). Configurer `CAHIER_BACKEND_URL`, `CLOUDFLARE_ACCOUNT_ID`, `CAHIER_LIBRARY_NAMESPACE_ID` et `CAHIER_LIBRARY_OBJECT_ID` pour la propre instance. Fournir `CAHIER_ADMIN_TOKEN` et `CLOUDFLARE_API_TOKEN` via le gestionnaire de secrets. Le CLI adresse la clé administrative au backend configuré et le jeton Cloudflare à `api.cloudflare.com`.

`--registry` pointe vers un fichier JSON sur un volume persistant, réservé aux exécutions de cette synchronisation et exclu de Git.

```sh
# Lecture seule : intégrité et historique en base, calendrier actuel.
npm run sync:library -- --inspect

# Après création et examen d'un véritable adaptateur supporté :
npm run sync:library -- --dry-run --adapter /integration/library-adapter.ts --registry /persistent/corpus-sync/registry.json
npm run sync:library -- --apply --adapter /integration/library-adapter.ts --registry /persistent/corpus-sync/registry.json
```

Le mode `--apply` sans adaptateur s'arrête avant tout accès au backend. Une
exécution inchangée est silencieuse ; un import ou une réconciliation confirmée
produit un résumé JSON. Une erreur produit un code sûr sur stderr et un code de
sortie 1. Le futur orchestrateur devra notifier ces changements/échecs et pouvoir
consulter le registre pour décrire une exécution partiellement réussie.

## Reprise et verrou

Le registre distinct du registre du premier import contient les opérations,
résultats et une intention écrite **avant** chaque POST. Les écritures sont
atomiques et synchronisées sur disque. Après une réponse ambiguë, le programme
relit la base sans répéter le POST dans la même exécution. Au lancement suivant,
il réconcilie l'intention avant de lire les nouvelles sources : une version déjà
enregistrée n'est pas réimportée ; un état concurrent différent demande une
intervention. Un refus HTTP est consigné sans changement d'identité du client.

Un répertoire `<registre>.lock` exclut les exécutions concurrentes sur le même
volume. Il n'expire jamais automatiquement. Après un arrêt brutal, confirmer que
l'ancien processus est terminé, inspecter la base, conserver le registre puis
retirer uniquement le verrou abandonné avant une reprise contrôlée. Ne jamais
effacer le registre pour résoudre un verrou ou une réponse incertaine. Un stockage
distribué sans garanties de mkdir exclusif, rename atomique et fsync nécessite un
autre verrou/registre transactionnel avant mise en service.

## Vérifier avant une planification

Dans un environnement de test, confirmer l’accès Library, la vérification des originaux, l’injection des secrets, la persistance du registre, la reprise entre deux exécutions et la notification réservée aux changements ou incidents. `nextSyncAt()` calcule l’échéance dans le fuseau Europe/Paris et ses tests couvrent les changements d’heure. La mise en service de la planification relève de l’installation.
