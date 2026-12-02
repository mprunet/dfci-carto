import 'leaflet/dist/leaflet.css';
import './style.css';
import L from 'leaflet';
import { Geolocation, type Position as GeoPosition } from '@capacitor/geolocation';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { decode, locate, toLatLng, type Cell } from './dfci';
import { DfciGrid, GRID_MODES } from './grid';
import { IgnTileLayer, LAYERS, MAX_TILES_PER_ZONE, MAX_TOTAL_BYTES, MAX_ZONE_BYTES, createZone, deleteZone, estimateBytes, fillZone, listZones, offlineMode, storedBytes, type IgnLayer, type Zone } from './tiles';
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
    searchError.textContent = 'Coordonnée DFCI invalide (exemples : KD40D8, KD40D8.4)';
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
const offlineZones = $('offline-zones');
let downloadAbort: AbortController | null = null;
let runningZoneId = '';

const mb = (bytes: number) => (bytes < 1e6 ? '< 1 Mo' : `${Math.round(bytes / 1e6)} Mo`);

function offlineLayers(): IgnLayer[] {
  return [LAYERS.plan, ...(offlinePhotos.checked ? [LAYERS.photos] : []), ...(offlineRelief.checked ? [LAYERS.shadow] : [])];
}

async function updateEstimate(): Promise<void> {
  const bounds = map.getBounds();
  const { tiles, bytes } = estimateBytes(bounds, offlineLayers());
  const km = (a: L.LatLng, b: L.LatLng) => Math.round(map.distance(a, b) / 1000);
  const size = `${km(bounds.getSouthWest(), bounds.getSouthEast())} × ${km(bounds.getSouthWest(), bounds.getNorthWest())} km`;
  const used = await storedBytes();
  const tooBig = tiles > MAX_TILES_PER_ZONE || bytes > MAX_ZONE_BYTES;
  const noRoom = used + bytes > MAX_TOTAL_BYTES;
  offlineEstimate.textContent = tooBig
    ? `Zone de ${size}, trop grande : zoomez sur votre secteur (environ 20 × 20 km au plus).`
    : noRoom
      ? `Plus de place (${mb(used)} déjà enregistrés sur ${mb(MAX_TOTAL_BYTES)}) : supprimez une zone.`
      : `Zone affichée : ${size}, environ ${mb(bytes)}.`;
  offlineEstimate.classList.toggle('error', tooBig || noRoom);
  offlineStart.disabled = tooBig || noRoom || downloadAbort !== null;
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
        info.textContent =
          zone.complete === false
            ? `incomplète${zone.id === runningZoneId ? ' (en cours)' : ''} · ${new Date(zone.created).toLocaleDateString('fr-FR')}`
            : `${mb(zone.bytes)} · ${new Date(zone.created).toLocaleDateString('fr-FR')}`;
        const del = document.createElement('button');
        del.className = 'link danger';
        del.textContent = 'Supprimer';
        del.onclick = async () => {
          await deleteZone(zone.id);
          renderZones();
          void updateEstimate(); // place libérée
        };
        li.append(go, info);
        if (zone.complete === false && downloadAbort === null) {
          const resume = document.createElement('button');
          resume.className = 'link';
          resume.textContent = 'Reprendre';
          resume.onclick = () => void runDownload(zone);
          li.append(resume);
        }
        li.append(del);
        return li;
      }),
  );
  if (!zones.length) offlineZones.innerHTML = '<li><small>Aucune zone enregistrée.</small></li>';
  $('offline-used').textContent = zones.length ? `· ${mb(await storedBytes())} sur ${mb(MAX_TOTAL_BYTES)}` : '';
}

$('offline-btn').onclick = () => {
  // Nom proposé : carrés DFCI de 2 km des coins nord-ouest et sud-est de la zone (modifiable)
  const bounds = map.getBounds();
  const nw = locate(bounds.getNorth(), bounds.getWest());
  const se = locate(bounds.getSouth(), bounds.getEast());
  const first = nw?.code.slice(0, 6);
  const last = se?.code.slice(0, 6);
  offlineName.value = first && last ? (first === last ? first : `${first} → ${last}`) : 'Ma zone';
  void updateEstimate();
  renderZones();
  offlineDialog.showModal();
};
offlinePhotos.onchange = offlineRelief.onchange = updateEstimate;
$('offline-close').onclick = () => offlineDialog.close();

// Mode hors ligne : la carte ne montre que les zones enregistrées (le reste reste vide)
const offlineModeBox = $<HTMLInputElement>('offline-mode');
const offlineBadge = $<HTMLButtonElement>('offline-badge');
function setOfflineMode(on: boolean): void {
  offlineMode.enabled = on;
  offlineModeBox.checked = on;
  offlineBadge.hidden = !on;
  try {
    localStorage.setItem('dfci.offlineMode', on ? '1' : '');
  } catch {
    /* stockage indisponible : réglage non retenu */
  }
  map.eachLayer((l) => {
    if (l instanceof IgnTileLayer) l.redraw();
  });
}
offlineModeBox.onchange = () => setOfflineMode(offlineModeBox.checked);
offlineBadge.onclick = () => $('offline-btn').click();
try {
  if (localStorage.getItem('dfci.offlineMode')) setOfflineMode(true);
} catch {
  /* stockage indisponible */
}

// --- Téléchargement en cours ---
// Progression et « Arrêter » dans la fenêtre « Cartes hors ligne » ; fenêtre fermée, une simple pastille
// en bas de la carte (⬇ 17 %) la rouvre. Les tuiles sont enregistrées au fil de l'eau : appli fermée,
// réseau perdu ou « Arrêter », la zone reste « incomplète » et se reprend depuis la liste des zones
// (un point orange sur le bouton ⬇ le signale).
const downloadPill = $<HTMLButtonElement>('download-pill');
const downloadPct = $('download-pct');
const offlineRunning = $('offline-running');
const downloadText = $('download-text');
const downloadProgress = $<HTMLProgressElement>('download-progress');
const offlineStop = $<HTMLButtonElement>('offline-stop');
downloadPill.onclick = () => $('offline-btn').click();
offlineStop.onclick = () => downloadAbort?.abort();

async function markPending(): Promise<void> {
  const zones = await listZones().catch(() => []);
  $('offline-btn').classList.toggle('pending', !downloadAbort && zones.some((z) => z.complete === false));
}

async function runDownload(zone: Zone): Promise<void> {
  if (downloadAbort) return;
  const abort = new AbortController();
  downloadAbort = abort;
  runningZoneId = zone.id;
  $('offline-btn').classList.remove('pending');
  offlineRunning.hidden = false;
  offlineStop.hidden = false;
  offlineStart.disabled = true;
  downloadPill.hidden = false;
  downloadPct.textContent = '';
  downloadText.textContent = `« ${zone.name} » : préparation…`;
  if (offlineDialog.open) renderZones();
  try {
    await fillZone(
      zone,
      (d, total) => {
        const pct = Math.round((100 * d) / total);
        downloadProgress.max = total;
        downloadProgress.value = d;
        downloadText.textContent = `« ${zone.name} » : ${pct} %`;
        downloadPct.textContent = `${pct} %`;
      },
      abort.signal,
    );
    toast('Zone disponible hors ligne');
  } catch (e) {
    toast((e as Error).name === 'AbortError' ? 'Téléchargement arrêté : reprise possible' : (e as Error).message);
  } finally {
    downloadAbort = null;
    runningZoneId = '';
    offlineRunning.hidden = true;
    offlineStop.hidden = true;
    downloadPill.hidden = true;
    void markPending();
    if (offlineDialog.open) {
      renderZones();
      void updateEstimate();
    }
  }
}

offlineStart.onclick = async () => {
  try {
    const zone = await createZone(offlineName.value.trim() || 'Ma zone', map.getBounds(), offlineLayers());
    void runDownload(zone);
  } catch (e) {
    alertInDialog(offlineEstimate, (e as Error).message);
  }
};

// Au lancement : zone restée incomplète (appli fermée en route) → point orange sur ⬇ ; la reprise se
// fait depuis la liste des zones, jamais d'office (pas de téléchargement surprise sur la 4G)
void markPending();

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
  const hint = $('vehicle-awake-hint');
  hint.textContent = "Impossible dans ce navigateur : réglez la mise en veille sur 10 min ou plus, sinon le partage s'arrête écran éteint.";
  hint.hidden = false;
}

const applyKeepAwake = () => setKeepAwake(vehicles.settings.enabled && vehicles.settings.keepAwake);
applyKeepAwake();
const vehicleError = $('vehicle-error');
const vehicleSpell = $('vehicle-group-spell');
const shareHint = $('vehicle-share-hint');

function updateGroupHelp(): void {
  const code = normalizeGroup(vehicleGroup.value);
  vehicleSpell.textContent =
    code.length === GROUP_LENGTH
      ? `À la radio : ${spellGroup(code)}`
      : code
        ? `${code.length} lettre${code.length > 1 ? 's' : ''} sur ${GROUP_LENGTH}`
        : 'Créez un code, ou saisissez celui de votre équipe.';
  shareHint.hidden = !vehicleEnabled.checked;
  noShareConfirmed = false; // une modification relance l'avertissement « sans partage »
  vehicleError.textContent = '';
}
let noShareConfirmed = false;

// Le titre reçoit le focus à l'ouverture (autofocus) : sinon le premier champ le prend et le
// clavier recouvre la fenêtre avant même que l'on ait lu quoi que ce soit.
function openVehicleDialog(): void {
  vehicleName.value = vehicles.settings.name;
  vehicleGroup.value = vehicles.settings.group;
  vehicleEnabled.checked = vehicles.settings.enabled;
  vehicleAwake.checked = vehicles.settings.keepAwake;
  vehicleError.textContent = '';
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
// Créer un groupe, c'est vouloir s'en servir : le partage est coché (geste de l'utilisateur dans sa
// propre fenêtre, pas un lien reçu ; il peut le décocher avant d'enregistrer)
$('vehicle-new-group').onclick = () => {
  vehicleGroup.value = generateGroupCode();
  vehicleEnabled.checked = true;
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

// Lien d'invitation reçu (#groupe=CODE ; le fragment n'est pas envoyé au serveur, donc absent de ses
// journaux). Ouvrir un lien ne partage JAMAIS rien : la fenêtre pose la question, et seul le bouton
// « Partager ma position », touché par la personne, active le partage.
const inviteDialog = $<HTMLDialogElement>('invite');
const inviteName = $<HTMLInputElement>('invite-name');
const inviteNameRow = $('invite-name-row');
const inviteError = $('invite-error');
let invitedGroup = '';

function openInvite(hash: string): void {
  const invitedParam = new URLSearchParams(hash.replace(/^#/, '')).get('groupe');
  if (invitedParam === null) return;
  const group = normalizeGroup(invitedParam);
  if (!GROUP_RE.test(group)) return;
  if (group === vehicles.settings.group && vehicles.settings.enabled) {
    toast(`Vous partagez déjà votre position avec le groupe ${group}`);
    return;
  }
  invitedGroup = group;
  $('invite-group').textContent = `Groupe ${group}`;
  $('invite-spell').textContent = spellGroup(group);
  inviteName.value = vehicles.settings.name;
  inviteNameRow.hidden = !!vehicles.settings.name; // nom demandé seulement s'il n'a jamais été saisi
  inviteError.textContent = '';
  if (vehicleDialog.open) vehicleDialog.close();
  inviteDialog.showModal();
}
$('invite-no').onclick = () => inviteDialog.close();
$('invite-form').onsubmit = (e) => {
  e.preventDefault();
  const name = inviteName.value.trim();
  if (!name) {
    inviteNameRow.hidden = false;
    inviteError.textContent = 'Indiquez le nom du véhicule.';
    inviteName.focus();
    return;
  }
  vehicles.save({ name, group: invitedGroup, enabled: true, keepAwake: vehicles.settings.keepAwake });
  applyKeepAwake();
  inviteDialog.close();
  toast(`Position partagée avec le groupe ${invitedGroup}`);
};
if (location.hash.includes('groupe=')) {
  const hash = location.hash;
  history.replaceState(null, '', location.pathname);
  openInvite(hash);
}
// Applis iOS / Android : le lien d'invitation (https://m.dfci-carto.fr/#groupe=…) ouvre l'appli installée
// (Universal Links / App Links) au lieu du site ; l'adresse arrive ici, appli lancée ou déjà ouverte.
if (Capacitor.isNativePlatform()) {
  void App.addListener('appUrlOpen', ({ url }) => {
    try {
      openInvite(new URL(url).hash);
    } catch {
      /* adresse mal formée : ignorée */
    }
  });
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
  // Un code sans partage ne montre rien : on le dit au lieu de laisser croire à une panne
  if (group && !vehicleEnabled.checked && !noShareConfirmed) {
    vehicleError.textContent =
      'Position non partagée : vous ne verrez pas les véhicules du groupe et ils ne vous verront pas. ' +
      'Cochez « Partager ma position », ou touchez Enregistrer à nouveau pour continuer sans partager.';
    noShareConfirmed = true;
    vehicleEnabled.parentElement?.scrollIntoView({ block: 'center' });
    return;
  }
  vehicles.save({ name, group, enabled: vehicleEnabled.checked, keepAwake: vehicleAwake.checked });
  applyKeepAwake();
  vehicleDialog.close();
  if (group) toast(vehicleEnabled.checked ? `Position partagée avec le groupe ${group}` : 'Position non partagée');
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
let centered = false; // premier centrage fait (le seul qui impose un zoom minimal)
let autoMove = false; // déplacement fait par le suivi de position, pas par l'utilisateur

// Le suivi s'arrête dès que l'utilisateur déplace OU zoome la carte (pincement, molette, boutons) :
// sinon chaque nouvelle position le recentrait et le ramenait au zoom 14. Le bouton de
// localisation le relance.
map.on('dragstart', () => (following = false));
map.on('zoomstart', () => {
  if (!autoMove) following = false;
});

// Sans animation : l'événement zoomstart part pendant l'appel, quand autoMove est encore vrai
function follow(latlng: L.LatLngExpression, zoom: number): void {
  autoMove = true;
  try {
    map.setView(latlng, zoom, { animate: false });
  } finally {
    autoMove = false;
  }
}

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
  if (following) {
    // Zoom imposé au premier centrage seulement ; ensuite le zoom choisi est conservé
    follow(latlng, centered ? map.getZoom() : Math.max(map.getZoom(), 14));
    centered = true;
  }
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
  if (lastFix) follow([lastFix.coords.latitude, lastFix.coords.longitude], Math.max(map.getZoom(), 14));
  else toast('Recherche de la position…');
};

async function startGeolocation(): Promise<void> {
  try {
    await Geolocation.watchPosition({ enableHighAccuracy: true, maximumAge: 0, timeout: 30000 }, onPosition);
  } catch (err) {
    onPosition(null, err);
  }
}

// --- Mise à jour de l'appli web (service worker) ---
// Le service worker sert la version en cache (hors ligne) et installe la nouvelle en arrière-plan ;
// elle prend la main aussitôt (skipWaiting, clientsClaim) mais la page affichée reste l'ancienne.
// On le signale au lieu de recharger d'office : pas de carte qui se recharge en pleine intervention.
// Sans objet dans les applis iOS / Android : le site y est intégré, il vient avec chaque version.
if ('serviceWorker' in navigator && !Capacitor.isNativePlatform()) {
  const banner = $<HTMLButtonElement>('update-banner');
  banner.onclick = () => location.reload();
  let controlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controlled) banner.hidden = false; // premier contrôle (première visite) : rien à signaler
    controlled = true;
  });
  // Recherche d'une nouvelle version au retour sur l'onglet ou dans l'appli, et toutes les heures
  const checkUpdate = () => void navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkUpdate();
  });
  setInterval(checkUpdate, 60 * 60 * 1000);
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
