import { Capacitor } from '@capacitor/core';

/** URL du serveur (server/). Vide : même origine que l'appli (site web, ou proxy Vite en développement). */
export const API_URL = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

/**
 * Adresse publique du site, pour les liens partagés : dans l'appli iOS / Android,
 * location vaut capacitor://localhost ou https://localhost, inutilisable par les autres.
 */
export const PUBLIC_URL = Capacitor.isNativePlatform()
  ? (import.meta.env.VITE_PUBLIC_URL ?? 'https://m.dfci-carto.fr/')
  : location.origin + location.pathname;
