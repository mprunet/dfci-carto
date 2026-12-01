# DFCI Carto — site institutionnel

Site de présentation de DFCI Carto : [www.dfci-carto.fr](https://www.dfci-carto.fr). L'application elle-même est
servie sur [m.dfci-carto.fr](https://m.dfci-carto.fr) (dossier `app/` de ce dépôt).

Site statique (Vite, sans framework) : chaque page est un fichier HTML, l'en-tête, le pied de page et les balises
communes viennent de `src/partials/` (inclusions `<!--#head-->`, `<!--#header-->`, `<!--#footer-->`).

```sh
npm install
npm run dev        # http://localhost:5173
npm test           # lecture des coordonnées et conversion DFCI
npm run build      # site statique dans dist/, à servir tel quel en HTTPS
```

## Pages

| Adresse | Contenu |
|---|---|
| `/` | Accueil |
| `/carroyage-dfci/` | Le carroyage DFCI expliqué |
| `/convertisseur/` | Convertisseur GPS ↔ DFCI (degrés décimaux, degrés-minutes, degrés-minutes-secondes) |
| `/presentation/index.html` | Présentation (ancienne adresse du site, conservée pour le référencement) |
| `/installation/` | Installer l'application |
| `/installation/autreplateforme/index.html` | Ordinateur et autres plateformes (ancienne adresse conservée) |
| `/confidentialite/` | Politique de confidentialité (exigée par les stores) |
| `/mentions-legales/` | Mentions légales |
| `/404.html` | Page introuvable : à déclarer comme page d'erreur 404 du serveur web |

## Référencement

- Déclarer le site et `sitemap.xml` dans Google Search Console et Bing Webmaster Tools.

## Code partagé avec l'application

`src/dfci.ts` (conversion Lambert II étendu ↔ WGS84, codes DFCI) et `src/coords.ts` (mise en forme des
coordonnées) sont des copies de `../app/src/`. Les garder identiques en cas de modification.

## Licence

Copyright © 2011-2026 [Safe Pic Technologies](https://safepic.fr). Code sous licence **EUPL v1.2** (`../LICENSE`) ;
le nom « DFCI Carto » et le logo restent réservés. Composants tiers et données : voir `../NOTICE.md`.
