# Aperçus de développement

Le [corpus fictif local](../README.md#essayer-en-local) et les tests navigateur servent à vérifier les changements des pull requests. Utiliser des données synthétiques dans les rapports et les captures.

Pour héberger des aperçus d’une installation, créer un projet, un Worker, un espace de stockage et des identifiants dédiés. Protéger l’accès à l’aperçu, isoler les origines et les cookies, et réserver les déploiements privilégiés à des révisions approuvées par une personne autorisée. Configurer des quotas, une expiration et le nettoyage du stockage, des déploiements et des identifiants des aperçus fermés.

Pour un projet Vercel d’aperçu dont le nom diffère de `cahier-de-corpus`, renseigner `CAHIER_PREVIEW_VERCEL_PROJECT_SLUG` avec son nom exact. Le déploiement vérifie aussi l’identité du projet et le domaine de son équipe avant d’envoyer la configuration au Worker.

Nettoyer les anciens aperçus temporaires avec la version de l’outil qui les a créés avant de changer de convention de nommage.
