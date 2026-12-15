# BotID pour les connexions par clé

BotID est optionnel pour les installations Vercel. Il s’applique aux formulaires de connexion par clé. Dans une instance de test isolée, configurer `CAHIER_BOTID_ENABLED=true` côté Vercel et `CAHIER_BOTID_REQUIRED=true` côté Worker. Fournir l’origine publique correcte et enregistrer le même `CAHIER_BOTID_SECRET` dans les deux magasins de secrets. Chaque environnement doit avoir son propre secret, ses propres clés et sa propre origine.

Vérifier au navigateur les connexions de consultation et d’administration et confirmer qu’une soumission rejetée ne crée aucune session. Tester ensuite la déconnexion et les autres méthodes de connexion configurées. Avant une rotation, valider la procédure sur l’instance de test et coordonner le changement des deux côtés.
