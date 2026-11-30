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
export const MAX_TILES_PER_ZONE = 40000;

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

export async function downloadZone(
  name: string,
  bounds: L.LatLngBounds,
  layers: IgnLayer[],
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<Zone> {
  const urls = zoneTiles(bounds, layers);
  if (urls.length > MAX_TILES_PER_ZONE) throw new Error('Zone trop grande, zoomez davantage');
  // Demande au navigateur de ne pas effacer ces données sous pression de stockage
  await navigator.storage?.persist?.().catch(() => false);

  let next = 0;
  let done = 0;
  let bytes = 0;
  const failed: string[] = [];
  const worker = async () => {
    while (next < urls.length && !signal.aborted) {
      const url = urls[next++];
      const existing = await getTile(url);
      if (existing) {
        bytes += existing.size;
      } else {
        try {
          const res = await fetch(url, { signal });
          if (!res.ok) throw new Error(String(res.status));
          const blob = await res.blob();
          await run('tiles', 'readwrite', (s) => s.put(blob, url));
          bytes += blob.size;
        } catch (e) {
          if (signal.aborted) return;
          failed.push(url);
        }
      }
      onProgress(++done, urls.length);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (signal.aborted) throw new DOMException('Téléchargement annulé', 'AbortError');
  // Tolère quelques tuiles absentes (mer, hors couverture IGN)
  if (failed.length > urls.length * 0.05) throw new Error(`${failed.length} tuiles n'ont pas pu être téléchargées`);

  const zone: Zone = {
    id: String(Date.now()),
    name,
    created: Date.now(),
    bounds: [
      [bounds.getSouth(), bounds.getWest()],
      [bounds.getNorth(), bounds.getEast()],
    ],
    layers: layers.map((l) => l.id),
    urls: urls.filter((u) => !failed.includes(u)),
    bytes,
  };
  await run('zones', 'readwrite', (s) => s.put(zone));
  return zone;
}

// --- Calque Leaflet ---

type Done = L.DoneCallback;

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
