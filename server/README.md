# DFCI Carto — API véhicules

Petit serveur Go sans dépendance externe. Les positions sont gardées **en mémoire** 15 minutes
(un redémarrage efface tout : chaque appli se re-signale à la minute suivante).

```sh
go test ./...
go run .                         # :8080
docker build -t dfci-carto-api . && docker run -p 8080:8080 dfci-carto-api
```

Options :

| Option | Variable | Défaut | Rôle |
|---|---|---|---|
| `-addr` | `ADDR` | `:8080` | Adresse d'écoute |
| `-origin` | `ALLOWED_ORIGIN` | `*` | En-tête CORS `Access-Control-Allow-Origin` |
| `-ttl` | | `15m` | Durée de conservation d'un signalement |
| `-welcome` | `WELCOME_MESSAGE` | `Service offert par Safe Pic Technologies` | Message de l'écran de démarrage ; `-welcome=""` pour n'afficher aucun message |

Le message d'accueil est limité à 300 caractères côté appli ; les retours à la ligne présents dans la valeur sont
conservés. Il est pris en compte par les applis à leur prochain démarrage, sans republication sur les stores.

À placer derrière un reverse proxy HTTPS (Caddy, nginx…).

| Méthode | Chemin | Rôle |
|---|---|---|
| `GET` | `/api/v1/welcome` | Message d'accueil `{"message": "…"}` |
| `PUT` | `/api/v1/groups/{groupe}/vehicles/{id}` | Signale `{"name","lat","lng","accuracy"}` |
| `DELETE` | `/api/v1/groups/{groupe}/vehicles/{id}` | Retire le véhicule (arrêt du signalement) |
| `GET` | `/api/v1/groups/{groupe}/vehicles?bbox=minLng,minLat,maxLng,maxLat` | Véhicules actifs du groupe dans la zone |

Le code de groupe (6 à 64 caractères) fait office de secret partagé : quiconque le connaît voit
et peut signaler des véhicules dans ce groupe. Limites : 10 000 groupes, 500 véhicules par groupe,
corps de requête de 1 Ko maximum.
