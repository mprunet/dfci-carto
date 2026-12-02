/**
 * Fonds IGN avec mode hors ligne.
 *
 * Les tuiles d'une zone téléchargée sont stockées dans IndexedDB (disponible
 * dans le navigateur comme dans les WebView iOS/Android). Le calque cherche
 * d'abord la tuile en local, puis sur le réseau, et à défaut agrandit une
 * tuile de niveau inférieur déjà stockée plutôt que d'afficher du blanc.
 */
import L from 'leaflet';

export interface IgnLayer {
  id: string;
  label: string;
  wmts: string;
  /** Style et jeu de tuiles exacts annoncés par le GetCapabilities de data.geopf.fr. */
  style: string;
  matrixSet: string;
  format: 'image/png' | 'image/jpeg';
  maxNativeZoom: number;
  /** Taille moyenne d'une tuile (mesurée en zone urbaine et forestière), pour estimer un téléchargement. */
  avgBytes: number;
}

export const LAYERS = {
  plan: { id: 'plan', label: 'Plan IGN', wmts: 'GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', style: 'normal', matrixSet: 'PM_0_19', format: 'image/png', maxNativeZoom: 19, avgBytes: 60000 },
  photos: { id: 'photos', label: 'Photos aériennes', wmts: 'ORTHOIMAGERY.ORTHOPHOTOS', style: 'normal', matrixSet: 'PM_0_19', format: 'image/jpeg', maxNativeZoom: 19, avgBytes: 20000 },
  shadow: { id: 'shadow', label: 'Relief', wmts: 'ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW', style: 'estompage_grayscale', matrixSet: 'PM_0_15', format: 'image/png', maxNativeZoom: 15, avgBytes: 13000 },
  dfci: { id: 'dfci', label: 'Carroyage DFCI officiel IGN', wmts: 'GEOGRAPHICALGRIDSYSTEM.DFCI', style: 'normal', matrixSet: 'PM_6_16', format: 'image/png', maxNativeZoom: 16, avgBytes: 4000 },
} satisfies Record<string, IgnLayer>;

/** Niveaux téléchargés : au zoom 15 un quart DFCI de 1 km fait ~300 px. */
export const OFFLINE_MIN_ZOOM = 6;
export const OFFLINE_MAX_ZOOM = 15;
/**
 * Plafonds : une zone ≈ un secteur d'intervention (20 × 20 km tout coché ≈ 2 500 tuiles, 80 Mo), pas un
 * département ni la France. Sans eux, un geste maladroit lançait des Go de téléchargement, sur la 4G
 * de l'utilisateur et sur la Géoplateforme IGN.
 */
export const MAX_TILES_PER_ZONE = 3000;
export const MAX_ZONE_BYTES = 120e6; // Mo décimaux, comme les tailles affichées
export const MAX_TOTAL_BYTES = 500e6;
/**
 * Une tuile IGN met 0,1 à 0,6 s à arriver (mesuré) : à 2 requêtes à la fois, 366 tuiles prenaient près
 * d'une minute. 6 à la fois (≈ 20 à 30 par seconde) ; si la Géoplateforme répond 429 / 503 (débit
 * dépassé), pause puis nouvel essai. Aucune limite n'est publiée pour le WMTS ; les autres services de
 * la Géoplateforme sont plafonnés entre 5 et 40 requêtes par seconde et par adresse IP.
 */
const DOWNLOAD_CONCURRENCY = 8;
/** Une tuile que l'IGN calcule à la demande peut mettre 20 s (mesuré) : abandonnée à 10 s, retentée en fin de liste. */
const TILE_TIMEOUT_MS = 10_000;
/** Tuiles écrites par transaction IndexedDB : une transaction par tuile ralentit nettement les téléphones. */
const WRITE_BATCH = 25;
const MAX_RETRIES = 4;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

/** Télécharge une tuile, en patientant si l'IGN signale un débit trop élevé. */
async function fetchTile(url: string, signal: AbortSignal): Promise<Blob> {
  for (let attempt = 0; ; attempt++) {
    // Délai par tuile, combiné à l'arrêt demandé (AbortSignal.any n'existe qu'à partir d'iOS 17.4)
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TILE_TIMEOUT_MS);
    const stop = () => ctl.abort();
    signal.addEventListener('abort', stop, { once: true });
    let res: Response;
    try {
      res = await fetch(url, { signal: ctl.signal });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
    if (res.ok) return res.blob();
    if ((res.status === 429 || res.status === 503) && attempt < MAX_RETRIES) {
      const retryAfter = Number(res.headers.get('Retry-After'));
      await sleep(retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt, signal);
      if (signal.aborted) throw new DOMException('Téléchargement annulé', 'AbortError');
      continue;
    }
    throw new Error(String(res.status));
  }
}

export function tileUrl(layer: IgnLayer, z: number, x: number, y: number): string {
  return (
    `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&STYLE=${layer.style}&TILEMATRIXSET=${layer.matrixSet}` +
    `&LAYER=${layer.wmts}&FORMAT=${layer.format}&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}`
  );
}

// --- Stockage IndexedDB ---

export interface Zone {
  id: string;
  name: string;
  created: number;
  bounds: [[number, number], [number, number]];
  layers: string[];
  urls: string[];
  bytes: number;
  /** false tant que le téléchargement n'est pas allé au bout : la zone peut être reprise. Absent = terminée (anciennes zones). */
  complete?: boolean;
  /** Taille estimée à la création, comptée tant que la zone est incomplète. */
  estimate?: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('dfci-offline', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('tiles');
      req.result.createObjectStore('zones', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run<T>(store: 'tiles' | 'zones', mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const tx = (await db()).transaction(store, mode);
  const req = fn(tx.objectStore(store));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

async function getTile(url: string): Promise<Blob | undefined> {
  try {
    return await run<Blob | undefined>('tiles', 'readonly', (s) => s.get(url));
  } catch {
    return undefined;
  }
}

export const listZones = () => run<Zone[]>('zones', 'readonly', (s) => s.getAll());

/** Place occupée par les zones enregistrées (les tuiles communes à deux zones comptent deux fois : majorant). */
export async function storedBytes(): Promise<number> {
  return (await listZones().catch(() => [])).reduce((sum, z) => sum + (z.complete === false ? (z.estimate ?? 0) : z.bytes), 0);
}

export async function deleteZone(id: string): Promise<void> {
  const zones = await listZones();
  const zone = zones.find((z) => z.id === id);
  if (!zone) return;
  const stillUsed = new Set(zones.filter((z) => z.id !== id).flatMap((z) => z.urls));
  const tx = (await db()).transaction(['tiles', 'zones'], 'readwrite');
  for (const url of zone.urls) if (!stillUsed.has(url)) tx.objectStore('tiles').delete(url);
  tx.objectStore('zones').delete(id);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// --- Téléchargement d'une zone ---

function tileRange(bounds: L.LatLngBounds, z: number) {
  const n = 2 ** z;
  const x = (lng: number) => Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)));
  const y = (lat: number) => {
    const r = (lat * Math.PI) / 180;
    return Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)));
  };
  return { x0: x(bounds.getWest()), x1: x(bounds.getEast()), y0: y(bounds.getNorth()), y1: y(bounds.getSouth()) };
}

export function zoneTiles(bounds: L.LatLngBounds, layers: IgnLayer[]): string[] {
  const urls: string[] = [];
  for (const layer of layers) {
    for (let z = OFFLINE_MIN_ZOOM; z <= Math.min(OFFLINE_MAX_ZOOM, layer.maxNativeZoom); z++) {
      const r = tileRange(bounds, z);
      for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) urls.push(tileUrl(layer, z, x, y));
    }
  }
  return urls;
}

export function estimateBytes(bounds: L.LatLngBounds, layers: IgnLayer[]): { tiles: number; bytes: number } {
  let tiles = 0;
  let bytes = 0;
  for (const layer of layers) {
    const n = zoneTiles(bounds, [layer]).length;
    tiles += n;
    bytes += n * layer.avgBytes;
  }
  return { tiles, bytes };
}

/**
 * Crée la zone AVANT de télécharger, marquée incomplète : si l'appli est fermée ou le réseau perdu en
 * route, elle reste listée et se reprend là où elle en était (les tuiles reçues sont déjà enregistrées).
 */
export async function createZone(name: string, bounds: L.LatLngBounds, layers: IgnLayer[]): Promise<Zone> {
  const urls = zoneTiles(bounds, layers);
  const { bytes: estimate } = estimateBytes(bounds, layers);
  if (urls.length > MAX_TILES_PER_ZONE || estimate > MAX_ZONE_BYTES) throw new Error('Zone trop grande, zoomez davantage');
  if ((await storedBytes()) + estimate > MAX_TOTAL_BYTES) throw new Error('Plus de place : supprimez une zone enregistrée');
  // Demande au navigateur de ne pas effacer ces données sous pression de stockage
  await navigator.storage?.persist?.().catch(() => false);
  const zone: Zone = {
    id: String(Date.now()),
    name,
    created: Date.now(),
    bounds: [
      [bounds.getSouth(), bounds.getWest()],
      [bounds.getNorth(), bounds.getEast()],
    ],
    layers: layers.map((l) => l.id),
    urls,
    bytes: 0,
    complete: false,
    estimate,
  };
  await run('zones', 'readwrite', (s) => s.put(zone));
  return zone;
}

/** Télécharge les tuiles manquantes de la zone (premier passage ou reprise), puis la marque terminée. */
export async function fillZone(zone: Zone, onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<Zone> {
  const urls = zone.urls;
  // Tuiles déjà enregistrées (passage précédent, ou autre zone qui se chevauche) : jamais redemandées
  const stored = new Set((await run('tiles', 'readonly', (s) => s.getAllKeys())) as string[]);
  let done = 0;
  const failed: string[] = [];
  const todo: string[] = [];
  for (const url of urls) {
    if (stored.has(url)) done++;
    else todo.push(url);
  }
  onProgress(done, urls.length);

  let pending: [string, Blob][] = [];
  const flush = async () => {
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    const tx = (await db()).transaction('tiles', 'readwrite');
    const store = tx.objectStore('tiles');
    for (const [url, blob] of batch) store.put(blob, url);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  };

  let next = 0;
  const retried = new Set<string>();
  const worker = async () => {
    while (next < todo.length && !signal.aborted) {
      const url = todo[next++];
      try {
        pending.push([url, await fetchTile(url, signal)]);
        if (pending.length >= WRITE_BATCH) await flush();
      } catch {
        if (signal.aborted) return;
        // Tuile lente ou en erreur : une seconde chance en fin de liste, sans bloquer les autres
        if (!retried.has(url)) {
          retried.add(url);
          todo.push(url);
          continue;
        }
        failed.push(url);
      }
      onProgress(++done, urls.length);
    }
  };
  await Promise.all(Array.from({ length: DOWNLOAD_CONCURRENCY }, worker));
  await flush(); // même interrompu : ce qui est reçu est gardé pour la reprise
  if (signal.aborted) throw new DOMException('Téléchargement interrompu', 'AbortError');
  // Tolère quelques tuiles absentes (mer, hors couverture IGN) ; au-delà, la zone reste à reprendre
  if (failed.length > urls.length * 0.05) throw new Error(`${failed.length} tuiles n'ont pas pu être téléchargées : reprenez plus tard`);

  let bytes = 0;
  for (const url of urls) bytes += (await getTile(url))?.size ?? 0;
  const finished: Zone = { ...zone, bytes, complete: true };
  await run('zones', 'readwrite', (s) => s.put(finished));
  return finished;
}

// --- Calque Leaflet ---

type Done = L.DoneCallback;

/**
 * Mode hors ligne : la carte n'affiche que ce qui est enregistré sur l'appareil (zones téléchargées),
 * sans aucune requête réseau. Ce qui manque reste vide : on voit exactement ce qui sera disponible
 * sans réseau. Au-delà du niveau 15, la tuile enregistrée est agrandie.
 */
export const offlineMode = { enabled: false };

export class IgnTileLayer extends L.TileLayer {
  constructor(
    private layer: IgnLayer,
    options: L.TileLayerOptions = {},
  ) {
    super('', {
      maxNativeZoom: layer.maxNativeZoom,
      maxZoom: 19,
      attribution: '© <a href="https://www.ign.fr">IGN</a>',
      ...options,
    });
  }

  createTile(coords: L.Coords, done: Done): HTMLElement {
    const tile = document.createElement('div');
    tile.className = 'ign-tile';
    const z = (this as unknown as { _getZoomForUrl(): number })._getZoomForUrl();
    this.load(tile, z, coords.x, coords.y, done);
    return tile;
  }

  private async load(tile: HTMLElement, z: number, x: number, y: number, done: Done): Promise<void> {
    const url = tileUrl(this.layer, z, x, y);
    const local = await getTile(url);
    if (local) return this.show(tile, local, 1, 0, 0, done);
    if (offlineMode.enabled) return this.fallback(tile, z, x, y, done);
    const img = new Image();
    img.onload = () => {
      tile.replaceChildren(img);
      done(undefined, tile);
    };
    img.onerror = () => this.fallback(tile, z, x, y, done);
    img.src = url;
  }

  /** Tuile indisponible : agrandit la tuile parente stockée la plus proche. */
  private async fallback(tile: HTMLElement, z: number, x: number, y: number, done: Done): Promise<void> {
    for (let dz = 1; z - dz >= OFFLINE_MIN_ZOOM; dz++) {
      const scale = 2 ** dz;
      const parent = await getTile(tileUrl(this.layer, z - dz, Math.floor(x / scale), Math.floor(y / scale)));
      if (parent) return this.show(tile, parent, scale, x % scale, y % scale, done);
    }
    done(new Error('tuile indisponible'), tile);
  }

  private show(tile: HTMLElement, blob: Blob, scale: number, ox: number, oy: number, done: Done): void {
    const img = new Image();
    const src = URL.createObjectURL(blob);
    img.style.width = img.style.height = `${scale * 100}%`;
    img.style.left = `${-ox * 100}%`;
    img.style.top = `${-oy * 100}%`;
    img.onload = img.onerror = () => {
      URL.revokeObjectURL(src);
      tile.replaceChildren(img);
      done(undefined, tile);
    };
    img.src = src;
  }
}
