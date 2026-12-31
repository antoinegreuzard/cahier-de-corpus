# Lecture et recherche documentaire

> Référence fonctionnelle migrée depuis `docs/evolutions.md` le 31 octobre 2026.
> Les états et preuves datés ci-dessous sont conservés ; cette migration ne valide
> ni une nouvelle implémentation ni une mise en service. Voir [le catalogue](../README.md).

Les fonctions de lecture et de recherche ci-dessous complètent la migration Next.js, sans OCR, service d’IA ni service payant.

| Fonction                  | Comportement                                                                                                                                                                                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lecture longue            | Sommaire des titres Markdown, liens de section partageables, titres répétés distingués. Dans le corpus : retour au dossier ou au ZIP et pièces précédente/suivante, en conservant l’instantané.                                                                                                               |
| Recherche et classement   | Dans Documents : dossier, format, catégorie et tri. Dans Corpus : recherche dans le dossier courant et ses descendants, format et tri. Les critères, la pagination et les instantanés figurent dans l’adresse et survivent à l’actualisation et au retour navigateur.                                         |
| Recherche dans le contenu | Sélecteur « Contenu des textes », extraits et surlignage. Markdown, TXT, CSV, JSON et JSONL du corpus publié utilisent un index SQLite FTS5. Les notes importées séparément conservent leur recherche existante.                                                                                              |
| Documents liés            | Références sortantes et mentions entrantes, évaluées dans l’instantané consulté. Distinction entre présence, absence, retrait, original indisponible et ancienne version purgée. Un lien absent ouvre la recherche de pièces dans les ZIP du même dossier ; l’archive d’origine reste explicitement indiquée. |

## Lecture des formats du corpus

Les lecteurs s’ouvrent depuis Documents ou Corpus, y compris pour une pièce dans un ZIP, en conservant son instantané et son téléchargement original. Les notes textuelles importées séparément utilisent aussi le lecteur adapté à leur extension.

| Formats                          | Lecture proposée                                                                                                                                                                                                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DOCX                             | Lecture Word simplifiée : paragraphes, titres intégrés au document, gras, italique, éléments de liste et tableaux. Les illustrations, la numérotation, les styles personnalisés, la pagination et les objets incorporés restent à consulter dans l’original.                               |
| CSV                              | Tableau stylisé, choix du séparateur, première ligne facultative comme en-têtes, filtre local, tri et pages de 50 lignes. Guillemets, retours à la ligne dans les cellules, UTF-8 et BOM sont pris en charge. Les formules sont du texte, jamais calculées.                                |
| PY, SH, CPP, HPP, CJS            | Code coloré, numéros de ligne, retour à la ligne facultatif et pages de 100 lignes. Aucun code n’est exécuté.                                                                                                                                                                              |
| JSON                             | Indentation et coloration, avec accès au texte brut. La précision des nombres est préservée, y compris au-delà des entiers JavaScript.                                                                                                                                                     |
| JSONL                            | Entrées dépliables, 20 par page, lignes invalides signalées, texte brut disponible.                                                                                                                                                                                                        |
| TXT, LEX, SHA256, sans extension | Texte paginé. Un fichier sans extension n’est affiché que si le contenu lu est un texte UTF-8 ou UTF-16 valide, sans contrôles binaires. Un saut de page (U+000C) s’affiche comme un retour à la ligne. LEX et SHA256 ne font l’objet d’aucune interprétation ni vérification automatique. |
| MD                               | Lecteur Markdown existant : sommaire, liens et tableaux.                                                                                                                                                                                                                                   |
| HTML                             | Atlas existant isolé dans son iframe.                                                                                                                                                                                                                                                      |
| PDF                              | Lecteur PDF du navigateur et téléchargement direct.                                                                                                                                                                                                                                        |
| PNG, JPG, JPEG                   | Affichage de l’image.                                                                                                                                                                                                                                                                      |
| ZIP                              | Liste des pièces et lecture individuelle ; une archive imbriquée est proposée au téléchargement.                                                                                                                                                                                           |
| BIN, PT, TRAINEDDATA             | Explication du format et téléchargement. Ni chargement de modèle ni interprétation de données binaires. Les anciens DOC restent également à ouvrir avec Word ou LibreOffice.                                                                                                               |

Les nouveaux aperçus textuels chargent au plus **1 Mio** par fichier. Un extrait tronqué est signalé ; le filtre et le tri CSV portent uniquement sur cet extrait, plafonné à **5 000 lignes et 64 colonnes**. Un texte trop grand dans un ZIP reste proposé au téléchargement, sans extraction partielle. Les très longues pages de code conservent le texte sans coloration pour préserver la réactivité.

Un DOCX doit peser au plus **8 Mio** ; son XML principal est limité à **2 Mio**, 20 000 éléments et 64 niveaux. Les tableaux dépassant 500 lignes ou 64 colonnes entraînent un repli vers l’original. Les fichiers chiffrés, malformés, les DTD et les encodages non reconnus sont refusés avec une explication. Les contenus sont rendus comme éléments React et texte, sans insertion HTML, exécution de code, chargement de liens externes ni conversion distante.

Ces aperçus sont calculés à la demande par l’API Cloudflare privée ; aucun dérivé n’est stocké et aucun fichier du corpus n’est retransféré. Les lecteurs supplémentaires sont chargés à la demande dans le navigateur. L’index de recherche et les calendriers de synchronisation/publication ne sont pas modifiés.

## Recherche : couverture et limites

La recherche ignore la casse et les accents et exige la présence de tous les mots saisis, sans recherche sémantique. Les résultats sont plafonnés à 2 000 correspondances avant filtrage et pagination ; un message demande alors de préciser les termes. Le surlignage limite le nombre de marques dans un même bloc pour préserver la lecture.

L’indexation analyse au plus **256 Kio par fichier** et conserve au plus **384 Mio de texte source** dans son index. Les fichiers tronqués et la couverture encore partielle sont signalés. Les liens sont extraits des Markdown et HTML par des parseurs, sans exécuter les documents, avec un maximum de 256 références distinctes par contenu. Les images, PDF et pièces internes aux ZIP ne font pas partie de la recherche textuelle. Les références entrantes restent partielles lorsque certains contenus n’ont pas été analysés intégralement.

La recherche de pièces dans les ZIP inspecte au plus cinq archives par page, à la demande. Une absence dans ces archives n’est pas assimilée à une absence dans toute la Bibliothèque. Les métadonnées d’une pièce ZIP ne nécessitent plus sa décompression ; les lectures voisines de la table ZIP réutilisent un cache limité à 2 Mio, propre à cette inspection.

## Avancement et couverture de l’index

**Statut : implémenté, avec contrôles Node, Worker et Chromium.**

Une fois le traitement terminé, l’interface distingue les fichiers examinés des contenus distincts partiellement couverts. Les compteurs reflètent l’état courant de l’index.

### Comportement attendu

- Séparer **l’avancement du traitement** de **la couverture de l’analyse**. À 100 %, afficher « Traitement terminé » et préciser que tous les contenus éligibles ont été examinés. Afficher séparément « Couverture partielle » et le nombre d’analyses limitées lorsque nécessaire.
- Réserver les messages d’attente ou de progression aux contenus restant effectivement à traiter. Une analyse limitée par fichier ne doit pas laisser croire qu’attendre ou reprendre l’indexation la complétera automatiquement.
- Dans les références sortantes, expliquer la limite du document consulté : extrait limité aux 256 Kio initiaux, plafond de 256 références distinctes atteint, ou cause non détaillée pour une ancienne analyse. Atteindre le plafond indique que des références peuvent manquer, sans affirmer qu’il en manque nécessairement.
- Dans les mentions entrantes, distinguer le traitement encore en cours, les analyses partielles dans le corpus, le plafond de 100 mentions affichées et la couverture d’un autre instantané. Afficher les raisons applicables ensemble, sans attribuer au document consulté une limite provenant d’un autre fichier.
- Lorsque le traitement est terminé mais que des analyses partielles subsistent, remplacer le message de progression par : **« Certaines mentions peuvent manquer, car des documents n’ont été analysés qu’en partie. »**
- Présenter les limites et les formats couverts dans un détail accessible « Comprendre la couverture », commun à l’administration, à la recherche et aux documents liés. L’avertissement principal reste court et compréhensible sur mobile.

### Données et contraintes

L’API expose les raisons de couverture insuffisante, en complément des booléens conservés pour la compatibilité. Distinguer la troncature du texte du plafonnement des références : un plafond de liens ne signifie pas nécessairement que le texte a été tronqué. Conserver la compatibilité avec les analyses déjà stockées ; si leur cause exacte n’est pas connue, afficher une explication générale honnête.

Les compteurs doivent préciser leur périmètre : fichiers examinés et contenus distincts réutilisés par empreinte ne sont pas toujours équivalents. Ne pas calculer un nombre de fichiers intégralement analysés en soustrayant des compteurs de périmètres différents.

Cette évolution porte sur l’information et les métadonnées nécessaires à son exactitude. Elle conserve les plafonds, les offres gratuites et les calendriers existants. Elle ne nécessite aucun retransfert du corpus ni relance globale de l’indexation. Une éventuelle extension de l’analyse intégrale fera l’objet d’une évolution distincte, avec mesure préalable du coût.

### Critères de validation

- Traitement terminé avec et sans analyses partielles : progression à 100 % correcte, couverture expliquée, aucune promesse de travail encore en cours.
- Traitement en cours, suspension manuelle, pause quotidienne et reprise : messages cohérents avec l’état réel.
- Références limitées par taille ou par nombre, ancien résultat sans cause détaillée, plafond de mentions et consultation d’un ancien instantané : raisons exactes et cumulables.
- Un fichier entièrement analysé peut recevoir un avertissement sur ses mentions entrantes si d’autres fichiers sont partiels ; ses propres références ne sont pas présentées comme tronquées pour autant.
- Compteurs cohérents en présence de doublons de contenu ; libellés lisibles au clavier et sur mobile ; droits d’accès et limites de consommation conservés.

## Documents de référence sur l’accueil

Dans Administration → Documents de l’accueil, un administrateur peut rechercher les documents publiés, en choisir jusqu’à trois, les réordonner et enregistrer sa sélection. Elle s’applique à tous les lecteurs. Les identifiants sont conservés : une nouvelle publication ou un renommage utilise le document courant, avec son instantané exact.

Un document retiré du corpus est signalé dans l’administration et n’est plus présenté sur l’accueil. Il n’est pas remplacé silencieusement. Retirer toute la sélection puis enregistrer restaure le choix automatique précédent : racine d’abord, puis ordre alphabétique des chemins. Aucun original ni historique n’est modifié.

## Indexation et offres gratuites

L’index est activé après mesure sur un échantillon. Il traite huit contenus au maximum par lot et conserve son avancement en SQLite. Les documents hors du dossier Archives, puis les documents proches de la racine, passent en premier. Les empreintes des originaux servent à réutiliser les contenus inchangés ; une nouvelle publication prépare uniquement les nouveaux contenus et retire les entrées dérivées devenues inutiles. L’historique et les originaux restent conservés selon leur politique de rétention existante.

Le travail d’indexation est limité à **100 000 lignes lues et 20 000 lignes écrites par jour UTC**, avec une réserve avant la limite. Ce sont des budgets propres à l’indexation, pas une mesure de toute la consommation du compte Cloudflare. En cas de plafond quotidien, la reprise est automatique le lendemain. En cas de plafond de stockage ou d’erreur, l’indexation s’arrête et le message administratif indique la cause. La recherche déjà indexée et la consultation des originaux restent disponibles.

Le plafond applicatif de la base est de **4 Gio** ; celui des originaux est de **3 Gio**. L’index tient compte de la taille de la base avant chaque ajout. Les lots de maintenance utilisent l’alarme du Durable Object en préservant la prochaine publication.

Dans Administration, « Index de recherche » indique la progression et permet de suspendre ou reprendre l’indexation. Suspendre le travail ne supprime pas les résultats déjà indexés.

## Mesures et vérification

Le script `scripts/measure-reading-index.mjs` permet de mesurer l’indexation dans un Worker local jetable. Pour une mesure partageable, utiliser des échantillons fictifs.
