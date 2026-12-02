# DFCI Carto 2

Carroyage DFCI sur fonds de carte IGN — une seule base de code pour le navigateur (PWA installable), iOS et Android (Capacitor).
Site : [m.dfci-carto.fr](https://m.dfci-carto.fr).

- TypeScript + Vite + Leaflet, conversion Lambert II étendu ↔ WGS84 avec proj4 (changement de datum NTF inclus)
- Fonds IGN Géoplateforme (Plan IGN, Relief, Photos aériennes), licence Etalab 2.0, sans clé d'API
- Couche optionnelle « Carroyage DFCI officiel IGN » pour contrôle visuel
- Carroyage 100 km / 20 km / 2 km selon le zoom, puis quarts de 1 km et zone centrale `.5` tracés comme sur la
  couche IGN (les limites des quarts s'arrêtent au bord du `.5`). Un appui au centre d'un carré donne le `.5`.
- **Écran de démarrage** : logo DFCI Carto et message d'accueil paramétrable sur le serveur (voir `../server`).
  Par défaut : « Service offert par Safe Pic Technologies ». Le dernier message reçu est gardé pour le mode hors ligne.
- **Cartes hors ligne** : bouton ⤓, télécharge les fonds IGN de la zone affichée (zooms 6 à 15) dans IndexedDB.
  Au-delà du zoom 15, ou si une tuile manque, la tuile parente est agrandie.
  Taille indicative : Plan IGN 30 à 90 Ko par tuile selon la densité urbaine, photos ~20 Ko, ombrage ~13 Ko.
- **Véhicules** : bouton camion. Chaque appli signale sa position toutes les minutes au serveur `../server`,
  qui la garde 15 minutes et répond avec les véhicules du groupe à moins de 20 km : on ne voit les autres qu'en
  partageant sa propre position.
  - Code de groupe : 8 lettres (« Nouveau code »), épelé en alphabet international pour la radio.
  - Chaque téléphone a un jeton secret ; les autres ne voient qu'un identifiant public.
  - Sur la carte : points rouges, gris si muets depuis plus de 5 minutes ou « partis » (sortis du groupe ou
    éloignés, affichés encore 2 minutes) ; nom, carré et ancienneté en touchant le point.
  - « Inviter mon équipe » partage un lien `#groupe=…`. À l'ouverture, une fenêtre « Invitation » pose une seule
    question, « Partager ma position » ou « Non merci » : ouvrir le lien ne partage rien à lui seul.
  - Au moment de partager, une ligne dit qui voit la position et combien de temps elle reste, avec un lien vers
    la politique de confidentialité. Les fenêtres n'ouvrent pas le clavier d'elles-mêmes.
  - Pendant le signalement l'écran reste allumé (option), car un téléphone en veille ne se signale plus.
- **Page Véhicules** : en touchant le bandeau du bas. Ma position en tête, puis les véhicules du plus proche au
  plus éloigné : carré DFCI, degrés décimaux (copier / ouvrir dans Google Maps), degrés-minutes décimales,
  dernier signalement, distance et direction. Toucher un véhicule centre la carte sur lui.

## Référencement

- `index.html` : titre et description, lien canonique, aperçu de lien (Open Graph, `public/og-image.png`
  1200 × 630) et données structurées schema.org (`WebApplication`, gratuite, web / iOS / Android).
- `a-propos.html` : page statique, sans JavaScript, qui explique le carroyage DFCI et l'appli. C'est elle qui porte
  le texte indexable (la carte n'en a presque pas) ; elle est liée depuis la carte (« À propos », en bas à droite).
- `public/robots.txt` et `public/sitemap.xml` (domaine `https://m.dfci-carto.fr`, à adapter s'il change).
- Les anciennes adresses de la version 1 (`/rich.html`, `/search.html`, `/debug.html`, `/verification.html`,
  `/light/`, `/beta/`) doivent être redirigées en 301 vers `/` par le serveur web.
- Après la mise en ligne : déclarer le site et le sitemap dans Google Search Console et Bing Webmaster Tools.

## Développement

```sh
npm install
(cd ../server && go run .)   # API sur :8080, proxifiée par Vite sur /api
npm run dev        # http://localhost:5173 (accessible depuis un téléphone du réseau local)
npm test           # tests de conversion DFCI et de mise en forme des coordonnées
npm run build      # site statique dans dist/
```

Si l'API n'est pas servie sur la même origine que l'appli (cas des applis iOS/Android), construire avec
`VITE_API_URL=https://api.exemple.fr npm run build`.

Le contenu de `dist/` se déploie tel quel sur n'importe quel hébergement statique en HTTPS (obligatoire pour la
géolocalisation et la PWA).

Test sur téléphone sans déploiement : `npm run build && npx vite preview`, puis un tunnel HTTPS
(`cloudflared tunnel --url http://localhost:4173`) ; l'URL `*.trycloudflare.com` est autorisée dans `vite.config.ts`.

## Applications iOS / Android

Les projets natifs `android/` et `ios/` sont générés, avec les autorisations de localisation déclarées,
les icônes et les écrans de lancement au logo DFCI Carto.

Prérequis : Node 22+ (exigé par la CLI Capacitor 8), Android Studio, et pour iOS un Mac avec Xcode.

`VITE_PUBLIC_URL` (défaut `https://m.dfci-carto.fr/`) est l'adresse du site utilisée dans les liens d'invitation
envoyés depuis l'appli native, dont l'adresse interne (`capacitor://localhost`) est inutilisable par les autres.

```sh
VITE_API_URL=https://api.exemple.fr npm run cap:android   # build + ouverture dans Android Studio
VITE_API_URL=https://api.exemple.fr npm run cap:ios       # build + ouverture dans Xcode
npm run cap:assets   # régénère icônes et écrans de lancement depuis assets/ (logo à changer ? remplacer ces PNG)
```

**Reprendre l'ancienne fiche App Store** (DFCI Carto, Safe Pic Technologies, App Store ID 445243187) :
remplacer `appId` dans `capacitor.config.ts` par le *bundle ID* d'origine, visible dans App Store Connect
(Apps > DFCI Carto > Informations sur l'app), puis publier une nouvelle version sur cette même fiche.
Idem sur Android avec le nom de package d'origine (Play Console). `fr.safepic.dfcicarto` n'est qu'une valeur provisoire :
après modification, mettre à jour l'identifiant dans les projets natifs (`npx cap sync`, puis Xcode / Android Studio).

## Organisation du code

| Fichier | Rôle |
|---|---|
| `src/dfci.ts` | Conversion Lambert II étendu ↔ WGS84, codage/décodage DFCI (testé dans `dfci.test.ts`) |
| `src/grid.ts` | Calque Leaflet du carroyage (lignes, quarts, `.5`, codes) |
| `src/tiles.ts` | Couches IGN, téléchargement et lecture hors ligne (IndexedDB) |
| `src/vehicles.ts` | Signalement et affichage des véhicules du groupe, code de groupe |
| `src/coords.ts` | Degrés décimaux, degrés-minutes, distance et direction (testé dans `coords.test.ts`) |
| `src/api.ts` | Adresses du serveur (`VITE_API_URL`) et du site public (`VITE_PUBLIC_URL`) |
| `src/wake.ts` | Maintien de l'écran allumé pendant le signalement |
| `src/splash.ts` | Écran de démarrage et message d'accueil |
| `src/main.ts` | Assemblage de l'interface, page Véhicules |
| `public/logo.svg`, `public/icon.svg` | Logo vectoriel (redessiné d'après l'écran de démarrage de la v1) |
| `a-propos.html` | Page « À propos » statique (référencement) |

## Corrections par rapport à la version 1

| Problème v1 | Effet | Correction |
|---|---|---|
| Pas de changement de datum NTF → WGS84 | Grille décalée de 35 à 60 m (≈ 45 m à Marseille) | proj4 avec `towgs84`, vérifié sur les tuiles DFCI officielles IGN |
| Position GPS sans précision affichée, `maximumAge` 10 s | Codes différents selon le téléphone (localisation Wi-Fi/antenne) | Cercle et valeur de précision, alerte si > 30 m ou position ancienne |
| Zone `.5` : 600–1400 m au clic, 500–1500 m à la recherche | Le clic et la recherche ne désignaient pas la même zone | 500–1500 m partout, comme le tracé IGN ; le `.5` prime au centre |
| Recherche acceptant les lettres O–Z | `KP`, `KD02P5`… menaient à un mauvais endroit sans erreur | Validation stricte, saisie `KD40D84` ou `kd40 d8.4` acceptée |
| `Math.min` au lieu de `Math.max` sur l'emprise | Grille parfois coupée au bord de l'écran (est de la France) | Emprise calculée sur les 4 coins |
| `;` manquant dans le style des étiquettes | Codes décalés vers le bas, débordement possible | Étiquettes centrées |
