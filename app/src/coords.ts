/**
 * Mise en forme des coordonnées pour la page Véhicules.
 *
 * - Degrés décimaux « 43.80000, 3.74500 » : latitude d'abord, point décimal,
 *   5 décimales (~1 m). Format collable dans Google Maps, Plans, Waze, Géoportail.
 *   À l'ouest de Greenwich la longitude est négative.
 * - Degrés-minutes décimales « N 43°48.000' E 003°44.700' » : usage aéronautique.
 */

export function formatDecimal(lat: number, lng: number): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function dmd(value: number, degDigits: number, positive: string, negative: string): string {
  const hemisphere = value < 0 ? negative : positive;
  // Arrondi au millième de minute d'abord, pour ne jamais afficher « 60.000' »
  const totalMinutes = Math.round(Math.abs(value) * 60 * 1000) / 1000;
  const deg = Math.floor(totalMinutes / 60);
  const min = totalMinutes - deg * 60;
  return `${hemisphere} ${String(deg).padStart(degDigits, '0')}°${min.toFixed(3).padStart(6, '0')}'`;
}

export function formatDegreesMinutes(lat: number, lng: number): string {
  return `${dmd(lat, 2, 'N', 'S')} ${dmd(lng, 3, 'E', 'W')}`;
}

/** Distance en mètres entre deux points WGS84 (haversine). */
export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = Math.PI / 180;
  const h =
    Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lng2 - lng1) * r) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];

/** Direction (8 points cardinaux, en français) pour aller du premier point au second. */
export function bearing(lat1: number, lng1: number, lat2: number, lng2: number): string {
  const r = Math.PI / 180;
  const y = Math.sin((lng2 - lng1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lng2 - lng1) * r);
  const deg = (Math.atan2(y, x) / r + 360) % 360;
  return COMPASS[Math.round(deg / 45) % 8];
}

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
  return `${(meters / 1000).toFixed(1).replace('.', ',')} km`;
}

/** Lien ouvrant le point dans l'appli de cartes (Google Maps, ou le navigateur à défaut). */
export function mapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(5)},${lng.toFixed(5)}`;
}
