# Données et versions

Le profil Node associe la base SQLite à l’empreinte de l’identité de sa source. Un inventaire contient des identifiants de fichiers stables, des chemins relatifs, des tailles, des révisions opaques et les dates fournies. Le lot conserve les métadonnées et les empreintes des octets validés. La tâche d’import reprend depuis son état persisté et les fichiers déjà vérifiés. Le modèle historique Work v3 est conservé.

Le profil portable comptabilise chaque clé de stockage une seule fois, avec son nombre d’octets, son état et son échéance de réservation ou de suppression. Les téléchargements inscrivent des protections temporaires en base. Les exports et les téléchargements réservent aussi une place en base, partagée par toutes les instances, avec une échéance de deux minutes renouvelée pendant l’envoi. La suppression des octets d’une ancienne version conserve ses métadonnées, son empreinte et son lien historique.
