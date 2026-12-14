# Vérifier la conversion Spec Kit vers GitHub

Les fichiers `tests/fixtures/speckit/github-conversion/` fournissent des tâches fictives pour qualifier le mécanisme de conversion. Pour une recette avec GitHub, utiliser un dépôt de test contrôlé par la personne qui réalise les essais et vérifier le dépôt cible avant chaque opération.

1. Prévisualiser les tâches et vérifier que chaque identité associe un dossier de fonctionnalité et un identifiant de tâche.
2. Vérifier que les dépendances suivent l’ordre des tâches et qu’un même identifiant dans deux fonctionnalités reste distinct.
3. Après création des issues de test, rejouer la conversion et confirmer la déduplication sur les issues ouvertes et fermées, y compris au-delà de la première page.
4. Si une réponse de création est incertaine, relire les issues pour retrouver le marqueur de la tâche avant d’envisager une nouvelle création. Fermer uniquement les issues créées pour la recette.
