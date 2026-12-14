# Modèle métier : Comptes et autorisations de consultation

## Identité

fournisseur, adresse vérifiée, identifiant stable ; Google lecteur exige une autorisation explicite.

## Autorisation

identifiant, nom/adresse, rôle lecteur, état actif/révoqué.

## Clé individuelle

secret montré une seule fois, empreinte conservée ; perte résolue par création puis révocation.

## Invariants

Les états acceptés/refusés et leurs transitions sont définis par les critères AC
de [spec.md](spec.md). Identité, date de réception, date source et publication
ne sont jamais substituées l’une à l’autre. Aucun changement du schéma stocké.
