import { decode, encode, locate, toLatLng } from './dfci';
import { formatDecimal, formatDegreesMinutes } from './coords';
import { parseCoordinates } from './parse';

const APP_URL = 'https://m.dfci-carto.fr/';
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function row(dl: HTMLElement, label: string, value: string): void {
  const dt = document.createElement('dt');
  const dd = document.createElement('dd');
  dt.textContent = label;
  dd.textContent = value;
  dl.append(dt, dd);
}

function mapLink(code: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.className = 'button secondary';
  a.href = `${APP_URL}#${code}`;
  a.textContent = 'Voir sur la carte';
  return a;
}

// --- GPS -> DFCI ---

const gpsForm = $<HTMLFormElement>('gps-form');
const gpsInput = $<HTMLInputElement>('gps-input');
const gpsError = $('gps-error');
const gpsResult = $('gps-result');

function showDfci(lat: number, lng: number, accuracy?: number): void {
  const pos = locate(lat, lng);
  gpsResult.replaceChildren();
  gpsResult.hidden = false;
  if (!pos) {
    gpsError.textContent = 'Ce point est en dehors du carroyage DFCI (France métropolitaine).';
    gpsResult.hidden = true;
    return;
  }
  gpsError.textContent = '';
  const big = document.createElement('div');
  big.className = 'big';
  big.textContent = pos.code;
  const dl = document.createElement('dl');
  if (pos.alsoIn) row(dl, 'Aussi dans', `${pos.alsoIn} (zone centrale .5)`);
  const { x, y } = pos.lambert;
  row(dl, 'Carré de 2 km', encode(x, y, 2000) ?? '');
  row(dl, 'Carré de 20 km', encode(x, y, 20000) ?? '');
  row(dl, 'Carré de 100 km', encode(x, y, 100000) ?? '');
  row(dl, 'Degrés décimaux', formatDecimal(lat, lng));
  row(dl, 'Degrés-minutes', formatDegreesMinutes(lat, lng));
  if (accuracy !== undefined) row(dl, 'Précision GPS', `±${Math.round(accuracy)} m`);
  gpsResult.append(big, dl, mapLink(pos.code));
}

gpsForm.onsubmit = (e) => {
  e.preventDefault();
  const p = parseCoordinates(gpsInput.value);
  if (!p) {
    gpsError.textContent = 'Coordonnées non reconnues. Exemples : 43.80000, 3.74500 ou N 43°48.000\' E 003°44.700\'';
    gpsResult.hidden = true;
    return;
  }
  showDfci(p.lat, p.lng);
};

$('gps-here').onclick = () => {
  if (!navigator.geolocation) {
    gpsError.textContent = 'La géolocalisation n\'est pas disponible sur cet appareil.';
    return;
  }
  gpsError.textContent = 'Recherche de votre position…';
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      gpsInput.value = formatDecimal(coords.latitude, coords.longitude);
      showDfci(coords.latitude, coords.longitude, coords.accuracy);
    },
    () => (gpsError.textContent = 'Position indisponible : autorisez la localisation pour ce site.'),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
  );
};

// --- DFCI -> GPS ---

const dfciForm = $<HTMLFormElement>('dfci-form');
const dfciInput = $<HTMLInputElement>('dfci-input');
const dfciError = $('dfci-error');
const dfciResult = $('dfci-result');

dfciForm.onsubmit = (e) => {
  e.preventDefault();
  const cell = decode(dfciInput.value);
  if (!cell) {
    dfciError.textContent = 'Coordonnée DFCI invalide. Exemples : KD40D8, KD40D8.4, kd40 d84';
    dfciResult.hidden = true;
    return;
  }
  dfciError.textContent = '';
  const centre = toLatLng(cell.x + cell.size / 2, cell.y + cell.size / 2);
  const big = document.createElement('div');
  big.className = 'big';
  big.textContent = formatDecimal(centre.lat, centre.lng);
  const dl = document.createElement('dl');
  row(dl, 'Carré', `${cell.code} (${cell.size >= 1000 ? cell.size / 1000 : cell.size} km de côté)`);
  row(dl, 'Centre, degrés-minutes', formatDegreesMinutes(centre.lat, centre.lng));
  const sw = toLatLng(cell.x, cell.y);
  const ne = toLatLng(cell.x + cell.size, cell.y + cell.size);
  row(dl, 'Coin sud-ouest', formatDecimal(sw.lat, sw.lng));
  row(dl, 'Coin nord-est', formatDecimal(ne.lat, ne.lng));
  dfciResult.replaceChildren(big, dl, mapLink(cell.code));
  dfciResult.hidden = false;
};
