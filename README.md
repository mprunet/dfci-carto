# DFCI Carto

Carroyage DFCI sur fonds de carte IGN, avec cartes hors ligne et localisation d'équipe — navigateur, iOS et Android.

| Dossier | Contenu |
|---|---|
| `app/` | Application (navigateur / PWA, iOS et Android via Capacitor) — voir `app/README.md` |
| `server/` | API Go : signalement des véhicules et message d'accueil — voir `server/README.md` |

Mise en production :

1. **Serveur** : `cd server && docker build -t dfci-carto-api .`, puis le lancer derrière un reverse proxy HTTPS
   (ex. `https://api.dfci-carto.fr`), avec `WELCOME_MESSAGE` si besoin.
2. **Site web** : `cd app && npm ci && VITE_API_URL=https://api.dfci-carto.fr npm run build`, puis publier `app/dist/`
   en HTTPS (ex. `https://m.dfci-carto.fr`). Si le site et l'API partagent le même domaine (API sous `/api`),
   `VITE_API_URL` est inutile.
3. **Applis** : remplacer `appId` dans `app/capacitor.config.ts` par l'identifiant de l'ancienne fiche
   (App Store ID 445243187), puis `npm run cap:ios` / `npm run cap:android` avec le même `VITE_API_URL`.

Vérifications faites avant livraison : `npm test` (conversion DFCI), `tsc` + `vite build`, `go vet` + `go test`.
