/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL du serveur de véhicules (ex. https://api.dfci-carto.fr). Vide : même origine que l'appli. */
  readonly VITE_API_URL?: string;
}
