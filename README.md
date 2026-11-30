# DFCI Carto

Carroyage DFCI sur fonds de carte IGN, avec cartes hors ligne et localisation d'équipe — navigateur, iOS et Android.

**Site : [m.dfci-carto.fr](https://m.dfci-carto.fr)**

| Dossier | Contenu |
|---|---|
| `app/` | Application (navigateur / PWA, iOS et Android via Capacitor) — voir `app/README.md` |
| `server/` | API Go : signalement des véhicules et message d'accueil — voir `server/README.md` |

Mise en production :

La configuration de déploiement (conteneurs, reverse proxy, réseau) n'est pas versionnée ici.

1. **Serveur** : image construite avec `server/Dockerfile` (binaire Go dans une image distroless), lancée
   derrière un reverse proxy HTTPS. Voir `server/README.md` pour les variables d'environnement et ce que le
   reverse proxy doit faire.
2. **Site web** : `cd app && npm ci && npm run build`, puis servir `app/dist/` en HTTPS sur le même domaine que
   l'API (API sous `/api`) : pas besoin de `VITE_API_URL` pour le site.
3. **Applis** : remplacer `appId` dans `app/capacitor.config.ts` par l'identifiant de l'ancienne fiche
   (App Store ID 445243187), puis `npm run cap:ios` / `npm run cap:android` avec `VITE_API_URL` pointant vers
   l'API (adresse complète, ex. `https://m.dfci-carto.fr`) et, si le site n'est pas `https://m.dfci-carto.fr/`,
   `VITE_PUBLIC_URL` pour les liens d'invitation.

Vérifications : `cd app && npm test` (conversion DFCI, coordonnées), `tsc` + `vite build` ;
`cd server && go vet ./... && go test ./...`.
