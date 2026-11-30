import 'leaflet/dist/leaflet.css';
import './style.css';
import L from 'leaflet';
import { Geolocation, type Position as GeoPosition } from '@capacitor/geolocation';
import { decode, locate, toLatLng, type Cell } from './dfci';
import { DfciGrid, GRID_MODES } from './grid';
import { IgnTileLayer, LAYERS, MAX_TILES_PER_ZONE, deleteZone, downloadZone, estimateBytes, listZones, type IgnLayer } from './tiles';
import { GROUP_LENGTH, GROUP_RE, Vehicles, generateGroupCode, normalizeGroup, spellGroup, type RemoteVehicle } from './vehicles';
import { bearing, distanceMeters, formatDecimal, formatDegreesMinutes, formatDistance, mapsUrl } from './coords';
import { PUBLIC_URL } from './api';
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
map.attributionControl.setPrefix('<a href="/a-propos.html">À propos</a> · <a href="https://leafletjs.com">Leaflet</a>');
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

const vehicles = new Vehicles(map, () => {
  renderPosition();
  if (fleetDialog.open) renderFleet();
});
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
const vehicleSpell = $('vehicle-group-spell');
const shareWarning = $('vehicle-share-warning');
const inviteNotice = $('vehicle-invite-notice');

function updateGroupHelp(): void {
  const code = normalizeGroup(vehicleGroup.value);
  vehicleSpell.textContent =
    code.length === GROUP_LENGTH
      ? `À la radio : ${spellGroup(code)}`
      : code
        ? `${code.length} lettre${code.length > 1 ? 's' : ''} sur ${GROUP_LENGTH}`
        : 'Créez un nouveau code, ou saisissez celui reçu de votre équipe.';
  shareWarning.hidden = !vehicleEnabled.checked;
}

/** Ouvre la fenêtre « Mon véhicule » ; invitedGroup : arrivée par un lien d'invitation. */
function openVehicleDialog(invitedGroup?: string): void {
  vehicleName.value = vehicles.settings.name;
  vehicleGroup.value = invitedGroup ?? vehicles.settings.group;
  // Une invitation ne coche jamais le partage : c'est à la personne de le décider
  vehicleEnabled.checked = invitedGroup ? false : vehicles.settings.enabled;
  vehicleAwake.checked = vehicles.settings.keepAwake;
  vehicleError.textContent = '';
  inviteNotice.hidden = !invitedGroup;
  if (invitedGroup) {
    inviteNotice.textContent =
      `Vous êtes invité dans le groupe ${invitedGroup} (${spellGroup(invitedGroup)}). ` +
      'Si vous cochez « Partager ma position », votre position sera envoyée toutes les minutes et visible ' +
      "par tous les membres de ce groupe. N'acceptez que si vous connaissez la personne qui vous a envoyé ce lien.";
  }
  updateGroupHelp();
  vehicleDialog.showModal();
}

$('vehicle-btn').onclick = () => openVehicleDialog();
$('vehicle-close').onclick = () => vehicleDialog.close();
vehicleGroup.oninput = () => {
  vehicleGroup.value = normalizeGroup(vehicleGroup.value).slice(0, GROUP_LENGTH);
  updateGroupHelp();
};
vehicleEnabled.onchange = updateGroupHelp;
$('vehicle-new-group').onclick = () => {
  vehicleGroup.value = generateGroupCode();
  updateGroupHelp();
};

// Lien d'invitation : ouvre l'appli avec le code de groupe pré-rempli (#groupe=…)
const inviteButton = $<HTMLButtonElement>('vehicle-invite');
inviteButton.onclick = async () => {
  const group = normalizeGroup(vehicleGroup.value);
  if (!GROUP_RE.test(group)) {
    vehicleError.textContent = `Créez ou saisissez d'abord un code de groupe (${GROUP_LENGTH} lettres).`;
    return;
  }
  // Code dans le fragment (#) : il n'est pas envoyé au serveur web, donc absent de ses journaux
  const url = `${PUBLIC_URL}#groupe=${group}`;
  const text = `Groupe DFCI Carto ${group} (${spellGroup(group)}) : ouvre ce lien pour voir nos véhicules sur la carte et partager ta position : ${url}`;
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

// #groupe=CODE (le fragment n'est pas envoyé au serveur, donc absent de ses journaux)
const invitedParam = new URLSearchParams(location.hash.slice(1)).get('groupe');
if (invitedParam !== null) {
  history.replaceState(null, '', location.pathname);
  const invitedGroup = normalizeGroup(invitedParam);
  if (GROUP_RE.test(invitedGroup) && invitedGroup !== vehicles.settings.group) openVehicleDialog(invitedGroup);
}
$('vehicle-form').onsubmit = (e) => {
  e.preventDefault();
  const name = vehicleName.value.trim();
  const group = normalizeGroup(vehicleGroup.value);
  if (group && !GROUP_RE.test(group)) {
    vehicleError.textContent = `Le code de groupe fait ${GROUP_LENGTH} lettres.`;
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
  if (vehicles.nearby) details.push(`${vehicles.nearby} autre(s) véhicule(s) du groupe à moins de 20 km`);
  positionPanel.className = 'panel' + (warn ? ' warn' : '');
  positionPanel.textContent = parts.join(' · ');
  positionPanel.title = details.filter(Boolean).join('\n');
  positionPanel.hidden = false;
}
setInterval(renderPosition, 5000);

// --- Page Véhicules : carré DFCI, GPS et dernier signalement de chaque véhicule ---

const fleetDialog = $<HTMLDialogElement>('fleet');
const fleetList = $('fleet-list');
const fleetHint = $('fleet-hint');

interface FleetEntry {
  name: string;
  lat: number;
  lng: number;
  accuracy: number;
  /** Date du dernier signalement (ms) ; null pour ma propre position. */
  seenAt: number | null;
  left: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function fleetItem(entry: FleetEntry, me: { lat: number; lng: number } | null): HTMLLIElement {
  const { lat, lng } = entry;
  const pos = locate(lat, lng);
  const ageMin = entry.seenAt === null ? 0 : Math.max(0, Math.round((Date.now() - entry.seenAt) / 60_000));
  const li = el('li', 'fleet-item');
  li.classList.toggle('left', entry.left);
  li.classList.toggle('stale', ageMin >= 5);

  // Nom et carré DFCI : toucher centre la carte sur le véhicule
  const main = el('button', 'fleet-main');
  main.type = 'button';
  main.append(el('span', 'fleet-name', entry.name), el('span', 'fleet-code', pos ? pos.code : 'Hors DFCI'));
  main.onclick = () => {
    fleetDialog.close();
    following = false;
    map.setView([lat, lng], Math.max(map.getZoom(), 14));
    if (pos) select(decode(pos.code), pos.alsoIn ? `ou ${pos.alsoIn}` : undefined);
  };

  const decimal = formatDecimal(lat, lng);
  const copy = el('button', 'link', 'Copier');
  copy.type = 'button';
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(decimal);
      copy.textContent = 'Copié';
      setTimeout(() => (copy.textContent = 'Copier'), 1500);
    } catch {
      toast('Copie impossible');
    }
  };
  const open = el('a', 'link', 'Carte');
  open.href = mapsUrl(lat, lng);
  open.target = '_blank';
  open.rel = 'noopener';
  const gps = el('div', 'fleet-gps');
  gps.append(el('span', '', decimal), copy, open);

  const meta = el('div', 'fleet-meta');
  if (entry.left) meta.append(el('span', 'tag', 'parti'), ' ');
  const parts: string[] = [];
  parts.push(entry.seenAt === null ? 'ma position' : ageMin === 0 ? "vu à l'instant" : `vu il y a ${ageMin} min`);
  if (me && entry.seenAt !== null) {
    parts.push(`${formatDistance(distanceMeters(me.lat, me.lng, lat, lng))} ${bearing(me.lat, me.lng, lat, lng)}`);
  }
  parts.push(`±${Math.round(entry.accuracy)} m`);
  if (pos?.alsoIn) parts.push(`ou ${pos.alsoIn}`);
  meta.append(parts.join(' · '));

  li.append(main, gps, el('div', 'fleet-dmd', formatDegreesMinutes(lat, lng)), meta);
  return li;
}

function renderFleet(): void {
  const me = lastFix ? { lat: lastFix.coords.latitude, lng: lastFix.coords.longitude } : null;
  const others: FleetEntry[] = vehicles.list.map((v: RemoteVehicle) => ({
    name: v.name,
    lat: v.lat,
    lng: v.lng,
    accuracy: v.accuracy,
    seenAt: Date.parse(v.updatedAt),
    left: v.left === true,
  }));
  if (me) others.sort((a, b) => distanceMeters(me.lat, me.lng, a.lat, a.lng) - distanceMeters(me.lat, me.lng, b.lat, b.lng));

  const items: HTMLLIElement[] = [];
  if (me && lastFix) {
    const name = vehicles.settings.name || 'Ma position';
    items.push(fleetItem({ name, lat: me.lat, lng: me.lng, accuracy: lastFix.coords.accuracy, seenAt: null, left: false }, me));
  }
  items.push(...others.map((entry) => fleetItem(entry, me)));
  fleetList.replaceChildren(...items);
  fleetHint.textContent = !vehicles.sharing
    ? 'Partagez votre position (bouton camion) pour voir les véhicules de votre groupe.'
    : `Groupe ${vehicles.settings.group} · véhicules à moins de 20 km · ${others.length} autre${others.length > 1 ? 's' : ''}`;
  if (!me) fleetHint.textContent = 'Position GPS en attente. ' + fleetHint.textContent;
}

let fleetTimer = 0;
positionPanel.onclick = () => {
  renderFleet();
  fleetDialog.showModal();
  fleetTimer = window.setInterval(renderFleet, 15_000); // âges et distances à jour
};
fleetDialog.addEventListener('close', () => clearInterval(fleetTimer));
$('fleet-close').onclick = () => fleetDialog.close();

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

let initialHash = '';
try {
  initialHash = decodeURIComponent(location.hash.slice(1));
} catch {
  /* lien mal formé (ex. « #%E0 ») : ignoré */
}
const initial = decode(initialHash);
if (initial) goTo(initial);
startGeolocation();
