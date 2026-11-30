import 'leaflet/dist/leaflet.css';
import './style.css';
import L from 'leaflet';
import { Geolocation, type Position as GeoPosition } from '@capacitor/geolocation';
import { decode, locate, toLatLng, type Cell } from './dfci';
import { DfciGrid, GRID_MODES } from './grid';
import { IgnTileLayer, LAYERS, MAX_TILES_PER_ZONE, deleteZone, downloadZone, estimateBytes, listZones, type IgnLayer } from './tiles';
import { GROUP_RE, Vehicles } from './vehicles';
import { keepAwakeSupported, setKeepAwake } from './wake';
import { showSplash } from './splash';

showSplash();

// --- Fonds de carte IGN (Géoplateforme, licence Etalab 2.0, sans clé) ---

const plan = new IgnTileLayer(LAYERS.plan);
const photos = new IgnTileLayer(LAYERS.photos);
const relief = L.layerGroup([new IgnTileLayer(LAYERS.plan), new IgnTileLayer(LAYERS.shadow, { opacity: 0.45 })]);
const officialGrid = new IgnTileLayer(LAYERS.dfci, { minZoom: 6 });

const map = L.map('map', { zoomControl: false, layers: [plan], minZoom: 5 }).setView([46.6, 2.5], 6);
L.control.zoom({ position: 'topright' }).addTo(map);
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
L.control
  .layers(
    { 'Plan IGN': plan, Relief: relief, 'Photos aériennes': photos },
    { 'Carroyage DFCI officiel IGN': officialGrid },
    { position: 'topright' },
  )
  .addTo(map);

const grid = new DfciGrid().addTo(map);

// Positions (la mienne et les véhicules) au-dessus des codes du carroyage, qui sont
// dans le markerPane (600) : un véhicule au centre d'un carré serait sinon masqué.
map.createPane('positions').style.zIndex = '650';
map.on('baselayerchange', (e) => grid.setLight(e.layer === photos));

// --- Éléments d'interface ---

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const title = $('title');
const positionPanel = $('position');
const searchDialog = $<HTMLDialogElement>('search');
const searchInput = $<HTMLInputElement>('search-input');
const searchError = $('search-error');
const gridButton = $<HTMLButtonElement>('grid-btn');
const locateButton = $<HTMLButtonElement>('locate-btn');

// --- Sélection d'un carré ---

let selection: L.Polygon | null = null;

function cellPolygon(cell: Cell): L.LatLng[] {
  const { x, y, size } = cell;
  const pts: L.LatLng[] = [];
  const n = 8; // côtés échantillonnés : les lignes Lambert ne sont pas droites en Mercator
  for (let i = 0; i < n; i++) pts.push(L.latLng(toLatLng(x + (size * i) / n, y)));
  for (let i = 0; i < n; i++) pts.push(L.latLng(toLatLng(x + size, y + (size * i) / n)));
  for (let i = 0; i < n; i++) pts.push(L.latLng(toLatLng(x + size - (size * i) / n, y + size)));
  for (let i = 0; i < n; i++) pts.push(L.latLng(toLatLng(x, y + size - (size * i) / n)));
  return pts;
}

function select(cell: Cell | null, extra?: string): void {
  selection?.remove();
  selection = null;
  if (!cell) {
    title.textContent = 'DFCI Carto';
    history.replaceState(null, '', location.pathname + location.search);
    return;
  }
  selection = L.polygon(cellPolygon(cell), { color: '#ffd600', weight: 4, fillOpacity: 0.08 })
    .on('click', () => select(null))
    .addTo(map);
  title.textContent = cell.code;
  if (extra) {
    const small = document.createElement('small');
    small.textContent = extra;
    title.append(' ', small);
  }
  history.replaceState(null, '', '#' + cell.code);
}

function goTo(cell: Cell): void {
  select(cell);
  const pad = cell.size / 2;
  const sw = toLatLng(cell.x - pad, cell.y - pad);
  const ne = toLatLng(cell.x + cell.size + pad, cell.y + cell.size + pad);
  following = false;
  map.fitBounds([
    [sw.lat, sw.lng],
    [ne.lat, ne.lng],
  ]);
}

map.on('click', (e: L.LeafletMouseEvent) => {
  const pos = locate(e.latlng.lat, e.latlng.lng);
  if (!pos) return select(null);
  // Au zoom 2 km on pointe le quart de 1 km, sinon le carré de l'échelle affichée
  const size = grid.cellSize === 2000 ? 1000 : grid.cellSize;
  const code = size === 1000 ? pos.code : pos.code.slice(0, size === 20000 ? 4 : 2);
  select(decode(code), size === 1000 && pos.alsoIn ? `ou ${pos.alsoIn}` : undefined);
});

// --- Recherche ---

$('search-btn').onclick = () => {
  searchError.textContent = '';
  searchDialog.showModal();
  searchInput.select();
};
$('search-close').onclick = () => searchDialog.close();
$('search-form').onsubmit = (e) => {
  e.preventDefault();
  const cell = decode(searchInput.value);
  if (!cell) {
    searchError.textContent = 'Code DFCI invalide (exemples : KD40D8, KD40D8.4)';
    return;
  }
  searchDialog.close();
  goTo(cell);
};

// --- Mode du carroyage ---

const gridLabels = { 'lines+labels': 'Lignes + codes', lines: 'Lignes', labels: 'Codes', off: 'Masqué' };
let gridIndex = 0;
gridButton.onclick = () => {
  gridIndex = (gridIndex + 1) % GRID_MODES.length;
  grid.setMode(GRID_MODES[gridIndex]);
  gridButton.title = `Carroyage : ${gridLabels[GRID_MODES[gridIndex]]}`;
  toast(gridButton.title);
};

let toastTimer = 0;
function toast(text: string): void {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 1500);
}

// --- Cartes hors ligne ---

const offlineDialog = $<HTMLDialogElement>('offline');
const offlineEstimate = $('offline-estimate');
const offlineName = $<HTMLInputElement>('offline-name');
const offlinePhotos = $<HTMLInputElement>('offline-photos');
const offlineRelief = $<HTMLInputElement>('offline-relief');
const offlineStart = $<HTMLButtonElement>('offline-start');
const offlineProgress = $<HTMLProgressElement>('offline-progress');
const offlineZones = $('offline-zones');
let downloadAbort: AbortController | null = null;

const mb = (bytes: number) => (bytes < 1e6 ? '< 1 Mo' : `${Math.round(bytes / 1e6)} Mo`);

function offlineLayers(): IgnLayer[] {
  return [LAYERS.plan, ...(offlinePhotos.checked ? [LAYERS.photos] : []), ...(offlineRelief.checked ? [LAYERS.shadow] : [])];
}

function updateEstimate(): void {
  const { tiles, bytes } = estimateBytes(map.getBounds(), offlineLayers());
  const tooBig = tiles > MAX_TILES_PER_ZONE;
  offlineEstimate.textContent = tooBig
    ? `Zone trop grande (${tiles} tuiles) : zoomez sur votre secteur.`
    : `Zone affichée : ${tiles} tuiles, environ ${mb(bytes)}.`;
  offlineStart.disabled = tooBig || downloadAbort !== null;
}

async function renderZones(): Promise<void> {
  const zones = await listZones().catch(() => []);
  offlineZones.replaceChildren(
    ...zones
      .sort((a, b) => b.created - a.created)
      .map((zone) => {
        const li = document.createElement('li');
        const go = document.createElement('button');
        go.className = 'link';
        go.textContent = zone.name;
        go.onclick = () => {
          offlineDialog.close();
          map.fitBounds(zone.bounds);
        };
        const info = document.createElement('small');
        info.textContent = `${mb(zone.bytes)} · ${new Date(zone.created).toLocaleDateString('fr-FR')}`;
        const del = document.createElement('button');
        del.className = 'link danger';
        del.textContent = 'Supprimer';
        del.onclick = async () => {
          await deleteZone(zone.id);
          renderZones();
        };
        li.append(go, info, del);
        return li;
      }),
  );
  if (!zones.length) offlineZones.innerHTML = '<li><small>Aucune zone enregistrée.</small></li>';
}

$('offline-btn').onclick = () => {
  const c = map.getCenter();
  const here = locate(c.lat, c.lng);
  offlineName.value = here ? `Secteur ${here.code.slice(0, 4)}` : 'Ma zone';
  updateEstimate();
  renderZones();
  offlineDialog.showModal();
};
offlinePhotos.onchange = offlineRelief.onchange = updateEstimate;
$('offline-close').onclick = () => offlineDialog.close();

offlineStart.onclick = async () => {
  downloadAbort = new AbortController();
  offlineStart.disabled = true;
  offlineProgress.hidden = false;
  offlineProgress.value = 0;
  $('offline-cancel').hidden = false;
  try {
    await downloadZone(
      offlineName.value.trim() || 'Ma zone',
      map.getBounds(),
      offlineLayers(),
      (done, total) => {
        offlineProgress.max = total;
        offlineProgress.value = done;
        offlineEstimate.textContent = `Téléchargement : ${done} / ${total} tuiles`;
      },
      downloadAbort.signal,
    );
    toast('Zone disponible hors ligne');
  } catch (e) {
    if ((e as Error).name !== 'AbortError') alertInDialog(offlineEstimate, (e as Error).message);
  } finally {
    downloadAbort = null;
    offlineProgress.hidden = true;
    $('offline-cancel').hidden = true;
    renderZones();
    if (!offlineEstimate.classList.contains('error')) updateEstimate();
  }
};
$('offline-cancel').onclick = () => downloadAbort?.abort();

function alertInDialog(el: HTMLElement, message: string): void {
  el.textContent = message;
  el.classList.add('error');
  setTimeout(() => el.classList.remove('error'), 4000);
}

// --- Véhicules ---

const vehicles = new Vehicles(map, () => renderPosition());
const vehicleDialog = $<HTMLDialogElement>('vehicle');
const vehicleName = $<HTMLInputElement>('vehicle-name');
const vehicleGroup = $<HTMLInputElement>('vehicle-group');
const vehicleEnabled = $<HTMLInputElement>('vehicle-enabled');
const vehicleAwake = $<HTMLInputElement>('vehicle-awake');

if (!keepAwakeSupported) {
  vehicleAwake.disabled = true;
  $('vehicle-awake-hint').textContent =
    "Ce navigateur ne peut pas garder l'écran allumé : réglez la mise en veille du téléphone sur 10 min ou plus, sinon le signalement s'arrête quand l'écran s'éteint.";
}

const applyKeepAwake = () => setKeepAwake(vehicles.settings.enabled && vehicles.settings.keepAwake);
applyKeepAwake();
const vehicleError = $('vehicle-error');

$('vehicle-btn').onclick = () => {
  vehicleName.value = vehicles.settings.name;
  vehicleGroup.value = vehicles.settings.group;
  vehicleEnabled.checked = vehicles.settings.enabled;
  vehicleAwake.checked = vehicles.settings.keepAwake;
  vehicleError.textContent = '';
  vehicleDialog.showModal();
};
$('vehicle-close').onclick = () => vehicleDialog.close();

// Lien d'invitation : ouvre l'appli avec le code de groupe pré-rempli (?groupe=…)
const inviteButton = $<HTMLButtonElement>('vehicle-invite');
inviteButton.onclick = async () => {
  const group = vehicleGroup.value.trim();
  if (!GROUP_RE.test(group)) {
    vehicleError.textContent = "Saisissez d'abord un code de groupe (6 caractères minimum).";
    return;
  }
  const url = `${location.origin}${location.pathname}?groupe=${encodeURIComponent(group)}`;
  const text = `Rejoins le groupe « ${group} » sur DFCI Carto pour voir nos véhicules sur la carte : ${url}`;
  try {
    if (navigator.share) await navigator.share({ title: 'DFCI Carto', text });
    else {
      await navigator.clipboard.writeText(text);
      inviteButton.textContent = 'Invitation copiée';
    }
  } catch {
    /* partage annulé */
  }
};

const invitedGroup = new URLSearchParams(location.search).get('groupe');
if (invitedGroup) {
  history.replaceState(null, '', location.pathname + location.hash);
  if (GROUP_RE.test(invitedGroup) && invitedGroup !== vehicles.settings.group) {
    vehicleName.value = vehicles.settings.name;
    vehicleGroup.value = invitedGroup;
    vehicleEnabled.checked = true;
    vehicleAwake.checked = vehicles.settings.keepAwake;
    vehicleError.textContent = '';
    vehicleDialog.showModal();
    vehicleName.focus();
  }
}
$('vehicle-form').onsubmit = (e) => {
  e.preventDefault();
  const name = vehicleName.value.trim();
  const group = vehicleGroup.value.trim();
  if (group && !GROUP_RE.test(group)) {
    vehicleError.textContent = 'Code de groupe : 6 caractères minimum (lettres, chiffres, - ou _)';
    return;
  }
  if (vehicleEnabled.checked && (!name || !group)) {
    vehicleError.textContent = 'Indiquez le nom du véhicule et le code de groupe pour vous signaler.';
    return;
  }
  vehicles.save({ name, group, enabled: vehicleEnabled.checked, keepAwake: vehicleAwake.checked });
  applyKeepAwake();
  vehicleDialog.close();
};

// --- Géolocalisation ---
// La précision est toujours affichée : un téléphone localisé par Wi-Fi ou
// antenne (±100 m à ±1 km) ne doit pas sembler aussi fiable qu'un fix GPS.

const ACCURACY_OK = 30;
const MAX_AGE_MS = 30000;
let marker: L.CircleMarker | null = null;
let accuracyCircle: L.Circle | null = null;
let lastFix: GeoPosition | null = null;
let following = true;

map.on('dragstart', () => (following = false));

function onPosition(fix: GeoPosition | null, err?: unknown): void {
  if (err || !fix) {
    positionPanel.className = 'panel warn';
    positionPanel.textContent = 'Position indisponible (autorisez la localisation)';
    positionPanel.hidden = false;
    return;
  }
  lastFix = fix;
  const { latitude: lat, longitude: lng, accuracy } = fix.coords;
  vehicles.setFix({ lat, lng, accuracy, timestamp: fix.timestamp });
  const latlng = L.latLng(lat, lng);
  if (!marker) {
    accuracyCircle = L.circle(latlng, { radius: accuracy, weight: 1, color: '#1565c0', fillOpacity: 0.1, interactive: false }).addTo(map);
    marker = L.circleMarker(latlng, { pane: 'positions', radius: 7, color: '#fff', weight: 2, fillColor: '#1565c0', fillOpacity: 1 }).addTo(map);
  } else {
    marker.setLatLng(latlng);
    accuracyCircle!.setLatLng(latlng).setRadius(accuracy);
  }
  renderPosition();
  if (following) map.setView(latlng, Math.max(map.getZoom(), 14));
}

function renderPosition(): void {
  if (!lastFix) return;
  const { latitude, longitude, accuracy } = lastFix.coords;
  const pos = locate(latitude, longitude);
  const stale = Date.now() - lastFix.timestamp > MAX_AGE_MS;
  const parts = [pos ? pos.code : 'Hors DFCI', `±${Math.round(accuracy)} m`];
  const details = [pos?.alsoIn ? `aussi dans ${pos.alsoIn}` : ''];
  let warn = false;
  if (stale) {
    parts.push('ancienne');
    warn = true;
  } else if (accuracy > ACCURACY_OK) {
    parts.push('imprécise');
    details.push('précision insuffisante, le quart peut être faux');
    warn = true;
  }
  if (vehicles.nearby) parts.push(`${vehicles.nearby} véh.`);
  const report = vehicles.status;
  if (report.state === 'ok') details.push('véhicule signalé');
  else if (report.state === 'error') {
    parts.push('non signalé');
    details.push(`signalement impossible : ${report.message}`);
    warn = true;
  }
  if (vehicles.nearby) details.push(`${vehicles.nearby} véhicule(s) du groupe à proximité`);
  positionPanel.className = 'panel' + (warn ? ' warn' : '');
  positionPanel.textContent = parts.join(' · ');
  positionPanel.title = details.filter(Boolean).join('\n');
  positionPanel.hidden = false;
}
setInterval(renderPosition, 5000);

positionPanel.onclick = () => {
  const pos = lastFix && locate(lastFix.coords.latitude, lastFix.coords.longitude);
  if (pos) select(decode(pos.code), pos.alsoIn ? `ou ${pos.alsoIn}` : undefined);
};

locateButton.onclick = () => {
  following = true;
  if (lastFix) map.setView([lastFix.coords.latitude, lastFix.coords.longitude], Math.max(map.getZoom(), 14));
  else toast('Recherche de la position…');
};

async function startGeolocation(): Promise<void> {
  try {
    await Geolocation.watchPosition({ enableHighAccuracy: true, maximumAge: 0, timeout: 30000 }, onPosition);
  } catch (err) {
    onPosition(null, err);
  }
}

// --- Démarrage ---

const initial = decode(decodeURIComponent(location.hash.slice(1)));
if (initial) goTo(initial);
startGeolocation();
