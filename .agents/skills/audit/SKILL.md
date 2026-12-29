---
name: audit
description: "Auditer Cahier de corpus sans modifier le code : recherche de défauts par domaine, vérification indépendante, puis rapport privé. À utiliser quand l'utilisateur demande un audit du projet ou d'une partie. Pour relire un simple diff, utiliser plutôt une revue de code."
---

# Audit du projet

Périmètre demandé : `$ARGUMENTS`. S'il est vide, auditer tout le projet.

L'audit ne modifie aucun fichier suivi par Git et ne publie rien.

## 1. Préparer

1. Noter le commit audité et l'état de `git status`.
2. Lire `AGENTS.md`, `.specify/memory/constitution.md` et `SECURITY.md`.
3. Relever les issues ouvertes et les rapports de `reports/`, pour ne pas présenter
   comme nouveau un défaut connu.
4. Créer hors du dépôt un clone du commit, puis y lancer `npm ci`. Tous les tests et
   toutes les reproductions s'exécutent dans ce clone, avec des données fictives.
5. Lancer dans le clone les contrôles existants et garder leurs résultats exacts.
   Un contrôle sauté ou impossible à lancer figure comme tel dans le rapport.

## 2. Chercher

Confier chaque domaine du périmètre à un `auditeur`. Pour tout le projet :

- accès, sessions, OAuth et relais `/api/*` ;
- stockage, synchronisation, rétention et publication ;
- lecture des fichiers : Markdown, HTML, recherche et aperçus ;
- interface, navigation, clavier et saisies en cours ;
- déploiement, configuration, scripts, CI et dépendances ;
- parité entre les backends Node, Cloudflare et portable.

Regrouper les domaines pour un périmètre réduit. Ne pas dépasser six auditeurs.
Fusionner ensuite les constats qui ont la même cause.

## 3. Vérifier

Confier les constats à un `verificateur` qui n'a pas participé à la recherche, par
lots, avec trois vérificateurs au plus.

Lui transmettre seulement l'affirmation, l'emplacement et les conditions annoncées.
**Ne pas lui donner** le raisonnement de l'auditeur, sa reproduction ni la gravité
proposée : il établit les siens. Une fois son verdict rendu, comparer les deux.
En cas de désaccord sur un constat critique ou élevé, le rejouer soi-même.

Un constat sans verdict est « non vérifié », jamais « confirmé ». Si aucun constat
n'est réfuté ni reclassé, contrôler un échantillon avant de conclure.

## 4. Chercher les oublis

Lister les dossiers suivis par Git que personne n'a lus, les profils non couverts,
les tests qui passeraient même sans la protection qu'ils visent et les affirmations
non testées. Relancer un auditeur sur les manques importants, une seule fois.

## 5. Rendre compte

Écrire `reports/audit-AAAA-MM-JJ.md`, après avoir vérifié avec `git check-ignore`
que Git l'ignore. Pour chaque constat : gravité, emplacement, conditions, effet
observé, reproduction, correction proposée et test à ajouter. Séparer ce qui a été
reproduit de ce qui est déduit du code. Terminer par les contrôles lancés et les
zones non couvertes.

| Gravité  | Critère                                                               |
| -------- | --------------------------------------------------------------------- |
| Critique | Action ou lecture privée sans autorisation, ou perte de données large |
| Haute    | Arrêt du service ou perte de données dans une utilisation plausible   |
| Moyenne  | Fonction importante en échec, ou protection contournable sous réserve |
| Basse    | Gêne limitée, documentation ou cas rare                               |

## 6. Publier, seulement sur demande

- Demander l'accord de l'utilisateur avant de créer la moindre issue.
- Une faille non corrigée ou un doute sur son caractère exploitable reste dans
  `reports/` ou passe par le signalement privé de `SECURITY.md`.
- Regrouper les autres constats par correction, pas un par issue.
- Vérifier que les issues publiques ne citent ni les constats retenus ni leurs
  fichiers.

## Sans sous-agents

Suivre les rôles décrits dans `.claude/agents/auditeur.md` puis
`.claude/agents/verificateur.md`. Pour la vérification, repartir du code et de
l'affirmation seule, sans relire les notes de recherche.
