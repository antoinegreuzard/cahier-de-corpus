# Modèle métier : Transfert, publication et conservation du corpus

## Lot

identifiant, manifeste, état réception/validé/publié, dates réelles.

## Entrée

identité Library, chemin, taille, empreinte, révision et date source éventuellement nulles.

## Original

octets vérifiés, références depuis versions et protections de lecture ; une purge conserve la trace.

## Emplacement R2 et budget

L’empreinte unique identifie l’original, auquel SQLite associe la clé de stockage
privée et le volume vérifié. La réservation règle l’admission avant écriture ;
le journal reprend une tentative qui n’a pas encore été rattachée. Une référence
de publication reste fondée sur le manifeste et les versions dans SQLite. Le
budget distingue octets en réserve et consommations A et B.

## Invariants

Les états acceptés/refusés et leurs transitions sont définis par les critères AC
de [spec.md](spec.md). Identité, date de réception, date source et publication
ne sont jamais substituées l’une à l’autre. Les nouvelles données de localisation
ne changent ni le format du manifeste ni les références de publication.
