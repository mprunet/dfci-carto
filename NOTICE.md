# DFCI Carto

Copyright © 2011-2026 [Safe Pic Technologies](https://safepic.fr)

Le code de DFCI Carto (application, serveur et site vitrine www.dfci-carto.fr) est distribué sous la licence publique de l'Union européenne
**EUPL v1.2** (fichier `LICENSE`). Cette licence existe dans toutes les langues officielles de l'Union, chaque
version faisant également foi : https://joinup.ec.europa.eu/collection/eupl/eupl-text-eupl-12

## Nom et logo

Le nom « DFCI Carto » et le logo (montagne rouge, orange et verte) ne sont pas couverts par la licence : ils
restent la propriété de Safe Pic Technologies. Une version modifiée du code doit porter un autre nom et un autre
logo.

## Composants tiers

| Composant | Licence |
|---|---|
| [Leaflet](https://leafletjs.com) | BSD-2-Clause |
| [proj4js](https://proj4js.org) | MIT |
| [Capacitor](https://capacitorjs.com) et `@capacitor-community/keep-awake` | MIT |
| [vite-plugin-pwa](https://vite-pwa-org.netlify.app) / Workbox | MIT |

Les licences complètes figurent dans les paquets correspondants (`node_modules`). Le serveur Go n'utilise que la
bibliothèque standard de Go (licence BSD-3-Clause).

## Données

Les fonds de carte et le carroyage DFCI officiel proviennent de l'IGN (Géoplateforme), sous licence ouverte
**Etalab 2.0**. Ils ne sont pas inclus dans ce dépôt : l'application les charge à l'usage.

## Du même éditeur

Safe Pic Technologies réalise aussi des [audits de sécurité](https://safepic.fr) et édite
[Hortval](https://hortval.com), un serveur PKI / ACME pour Microsoft ADCS : automatisez l'émission et le
renouvellement des certificats avec votre PKI existante.
