/** URL du serveur (server/). Vide : même origine que l'appli (site web, ou proxy Vite en développement). */
export const API_URL = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
