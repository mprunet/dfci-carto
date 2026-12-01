# DFCI Carto — API véhicules

Serveur de [DFCI Carto](https://m.dfci-carto.fr). Petit serveur Go sans dépendance externe. Les positions sont
gardées **en mémoire** 15 minutes (un redémarrage efface tout : chaque appli se re-signale à la minute suivante).

```sh
go test ./...
go run .                         # :8080
```

## Conteneur

Le `Dockerfile` compile un binaire Go statique, exécuté dans l'image distroless `static-debian12:nonroot`
(ni shell ni compilateur, utilisateur non privilégié). La configuration de déploiement n'est pas versionnée ;
recommandations pour le conteneur : système de fichiers en lecture seule, aucune capacité système
(`--cap-drop ALL`), `no-new-privileges`, mémoire limitée (256 Mo suffisent), port publié uniquement vers le
reverse proxy, rotation du journal. Reconstruire régulièrement l'image (`--pull`) pour les correctifs de Go et de
distroless.

## Reverse proxy

Le reverse proxy sert le site (`app/dist`) en HTTPS et relaie `/api/` vers le conteneur. Il doit :

- **ajouter l'IP du client à `X-Forwarded-For`**, et `TRUSTED_PROXIES` doit contenir l'adresse (ou le réseau) par
  laquelle le proxy joint le conteneur, telle que l'API la voit. Sinon tous les clients partagent la même IP pour
  les limites et le journal ;
- **servir `index.html` pour toute adresse inconnue** (liens `#KD40D8`, `#groupe=…`) ;
- **ne pas mettre en cache** `index.html`, `a-propos.html`, `sw.js`, `registerSW.js` et `manifest.webmanifest`
  (`Cache-Control: no-cache`) ; `assets/` peut être mis en cache longtemps (noms avec empreinte) ;
- **rediriger en 301 vers `/`** les anciennes adresses de la version 1 (voir `../app/README.md`) ;
- envoyer les en-têtes de sécurité du **site web** (pas dans `index.html` : sur Android, Capacitor injecte un script
  dans la page) :

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://data.geopf.fr; connect-src 'self' https://data.geopf.fr; font-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: geolocation=(self), camera=(), microphone=()
```

(`'unsafe-inline'` pour les styles : Leaflet positionne la carte en style inline.) Le journal d'accès ne doit
contenir ni le corps des requêtes ni l'en-tête `Authorization`.

## Options

| Option | Variable | Défaut | Rôle |
|---|---|---|---|
| `-addr` | `ADDR` | `:8080` | Adresse d'écoute |
| `-origins` | `ALLOWED_ORIGINS` | `*` | Origines autorisées (CORS), séparées par des virgules |
| `-trusted-proxies` | `TRUSTED_PROXIES` | | Proxys de confiance (CIDR, séparés par des virgules) dont on lit `X-Forwarded-For` : l'adresse du reverse proxy vue par l'API |
| `-cloudflare-ips-file` | `CLOUDFLARE_IPS_FILE` | | Plages Cloudflare, si Cloudflare est devant le reverse proxy (`CF-Connecting-IP`) |
| `-ttl` | | `15m` | Durée de conservation d'un signalement |
| `-welcome` | `WELCOME_MESSAGE` | `Service offert par Safe Pic Technologies` | Message de l'écran de démarrage ; `-welcome=""` pour n'afficher aucun message |

Le message d'accueil est limité à 300 caractères côté appli ; les retours à la ligne présents dans la valeur sont
conservés. Il est pris en compte par les applis à leur prochain démarrage, sans republication sur les stores.

## API

Une seule requête : **on ne voit le groupe qu'en s'y signalant**. Le code de groupe et le jeton ne passent
jamais dans l'URL (corps JSON et en-tête `Authorization`), pour ne pas apparaître dans les journaux.

| Méthode | Chemin | Corps | Réponse |
|---|---|---|---|
| `POST` | `/api/v1/signal` | `{"group","name","lat","lng","accuracy"}` + `Authorization: Bearer <jeton>` | `{"vehicles":[…]}` : les autres véhicules du groupe à moins de 20 km (`left: true` pour ceux qui sont « partis ») |
| `POST` | `/api/v1/signal` | `{"group":""}` + `Authorization: Bearer <jeton>` | Le véhicule quitte son groupe (fin du partage) |
| `GET` | `/api/v1/welcome` | | Message d'accueil `{"message"}` |

- Changer de groupe = se signaler avec un autre code : le véhicule quitte l'ancien groupe.
- La position d'un véhicule est mise à jour au plus une fois toutes les 20 secondes ; un signalement plus
  rapproché renvoie la liste sans déplacer le véhicule.

## Journal

Une ligne par entrée ou sortie de groupe, sur la sortie standard : heure UTC, empreinte du groupe, identifiant
public du véhicule, nom, IP. Jamais de position ni de code de groupe en clair. Pour retrouver les lignes d'un
groupe, calculer l'empreinte de son code (`groupFingerprint` dans `api.go`). La durée de conservation (rotation
des journaux du conteneur) est à fixer selon vos obligations légales.

```
2026/11/30 21:10:14 entree groupe=09d6c7a69646 vehicule=3d235032c147f408 nom="CCF St Martin" ip=203.0.113.7
```

Toutes les 5 minutes, une ligne de statistiques, sans donnée personnelle : véhicules actifs (partis exclus),
groupes actifs, entrées dans des groupes, refus pour quota de groupes et pour excès de requêtes depuis la ligne
précédente. Une hausse des refus signale un abus, ou des limites trop basses pendant un gros feu.

```
2026/11/30 21:15:00 stats vehicules=42 groupes=6 entrees=9 refus_quota=0 refus_debit=0
```

## Sécurité

- **Code de groupe** : 8 lettres majuscules, tiré au hasard par l'appli et dictable à la radio en alphabet
  international (209 milliards de codes). Quiconque le connaît peut rejoindre le groupe, mais devient alors
  visible des autres membres.
- **Pas de passage inaperçu** : pour voir des véhicules, il faut déclarer une position à moins de 20 km d'eux.
  Un véhicule qui quitte le groupe (code vide ou changement de groupe), ou qui s'éloigne brusquement, reste
  affiché « parti » 2 minutes à sa dernière position proche ; les applis se signalant chaque minute, il est
  forcément vu. La mise à jour au plus toutes les 20 secondes empêche de balayer une zone en rafale.
- **Véhicule** : un jeton secret (≥ 32 caractères) généré par le téléphone l'authentifie ; les autres ne voient que
  l'identifiant public `sha256(jeton)` tronqué, qui ne permet ni de retrouver le jeton ni de modifier le véhicule.
- **Position déclarée** : elle n'est pas vérifiée. Le rayon de 20 km est un filtre d'affichage ; un membre
  malveillant peut déclarer de fausses positions ou de faux véhicules. Le journal permet de retrouver son IP.
- **Quota de groupes** : une IP peut avoir créé au plus 200 groupes vivants (un camion démarre seul dans son
  groupe). Rejoindre un groupe existant ne coûte rien, et quand un camion rejoint le groupe entendu à la radio,
  son groupe de départ se vide et la place est rendue. Choix assumé : une IP qui a atteint son quota peut savoir
  si un code existe (refus pour un code libre, acceptation pour un code en service), ce qui reste sans portée
  face à 209 milliards de codes.
- **Autres limites** : 300 requêtes/min par IP (large : un opérateur mobile partage une IP entre plusieurs
  téléphones) ; 10 changements de groupe par heure et par véhicule. Réponse `429` avec `Retry-After`.
- **IP du client** : résolue comme dans Site-Backend (`realip.go`) : `X-Forwarded-For` n'est lu que si la
  connexion vient d'un proxy déclaré, en remontant la chaîne de droite à gauche (toutes lignes confondues) ;
  `CF-Connecting-IP` seulement si Cloudflare est dans la chaîne, et s'il contient bien une IP.
- **CORS** : limité aux origines de `ALLOWED_ORIGINS` (site, applis Capacitor).
- **Mémoire bornée** : 50 000 véhicules au total, 1 000 par groupe, corps de requête de 1 Ko.
- **Noms** : 40 caractères, sans caractère de contrôle ni de mise en forme invisible.
