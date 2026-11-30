/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL du serveur de véhicules (ex. https://api.dfci-carto.fr). Vide : même origine que l'appli. */
  readonly VITE_API_URL?: string;
  /** Adresse publique du site, pour les liens d'invitation envoyés depuis l'appli native. */
  readonly VITE_PUBLIC_URL?: string;
}
