/**
 * Signalement des véhicules : l'appli envoie sa position toutes les minutes
 * au serveur (server/), qui la garde 15 minutes. Les véhicules du même
 * groupe sont affichés sur la carte.
 *
 * Limite : quand l'appli passe en arrière-plan ou que l'écran s'éteint, le
 * système suspend le JavaScript et les signalements s'arrêtent.
 */
import L from 'leaflet';
import { API_URL } from './api';
import { locate } from './dfci';

const REPORT_EVERY_MS = 60_000;
const REFRESH_EVERY_MS = 30_000;
/** Au-delà, le véhicule est affiché grisé (il n'a pas émis depuis un moment). */
const STALE_AFTER_MS = 5 * 60_000;
/** Une position plus ancienne que ça n'est pas envoyée. */
const MAX_FIX_AGE_MS = 2 * 60_000;
/** Rayon minimal de recherche autour du centre de la carte, quel que soit le zoom (~30 km). */
const MIN_SEARCH_DEG = { lat: 0.27, lng: 0.37 };

export interface VehicleSettings {
  name: string;
  group: string;
  enabled: boolean;
  /** Garder l'écran allumé tant que le signalement est actif. */
  keepAwake: boolean;
}

interface RemoteVehicle {
  id: string;
  name: string;
  lat: number;
  lng: number;
  accuracy: number;
  updatedAt: string;
}

export interface Fix {
  lat: number;
  lng: number;
  accuracy: number;
  timestamp: number;
}

export type ReportStatus = { state: 'off' } | { state: 'ok'; at: number } | { state: 'error'; message: string };

export const GROUP_RE = /^[A-Za-z0-9_-]{6,64}$/;

const DEFAULT_SETTINGS: VehicleSettings = { name: '', group: '', enabled: false, keepAwake: true };

function loadSettings(): VehicleSettings {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('dfci.vehicle') ?? '{}') };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function vehicleId(): string {
  let id = localStorage.getItem('dfci.vehicleId');
  if (!id) {
    id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('dfci.vehicleId', id);
  }
  return id;
}

export class Vehicles {
  settings = loadSettings();
  status: ReportStatus = { state: 'off' };
  /** Nombre d'autres véhicules du groupe à proximité, visibles ou non à l'écran. */
  nearby = 0;
  private id = vehicleId();
  private fix: Fix | null = null;
  private layer = L.layerGroup();
  private markers = new Map<string, L.Marker>();
  private refreshTimer = 0;

  constructor(
    private map: L.Map,
    private onStatus: () => void,
  ) {
    this.layer.addTo(map);
    setInterval(() => this.report(), REPORT_EVERY_MS);
    map.on('moveend', () => this.scheduleRefresh(500));
    window.addEventListener('online', () => {
      this.report();
      this.scheduleRefresh(0);
    });
    this.scheduleRefresh(0);
  }

  private endpoint(path = ''): string {
    return `${API_URL}/api/v1/groups/${encodeURIComponent(this.settings.group)}/vehicles${path}`;
  }

  save(settings: VehicleSettings): void {
    const wasReporting = this.settings.enabled && GROUP_RE.test(this.settings.group);
    const previousGroup = this.settings.group;
    this.settings = settings;
    localStorage.setItem('dfci.vehicle', JSON.stringify(settings));
    if (wasReporting && (!settings.enabled || settings.group !== previousGroup)) {
      // Retire immédiatement le véhicule de l'ancien groupe
      fetch(`${API_URL}/api/v1/groups/${encodeURIComponent(previousGroup)}/vehicles/${this.id}`, { method: 'DELETE' }).catch(() => {});
    }
    this.status = { state: 'off' };
    this.report();
    this.scheduleRefresh(0);
  }

  /** Appelé à chaque nouvelle position GPS. Le premier fix déclenche un signalement immédiat. */
  setFix(fix: Fix): void {
    const first = !this.fix;
    this.fix = fix;
    if (first) this.report();
  }

  private async report(): Promise<void> {
    const { enabled, name, group } = this.settings;
    if (!enabled || !name || !GROUP_RE.test(group)) return this.setStatus({ state: 'off' });
    if (!this.fix || Date.now() - this.fix.timestamp > MAX_FIX_AGE_MS) {
      return this.setStatus({ state: 'error', message: 'pas de position GPS récente' });
    }
    try {
      const res = await fetch(this.endpoint('/' + this.id), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, lat: this.fix.lat, lng: this.fix.lng, accuracy: Math.round(this.fix.accuracy) }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `erreur ${res.status}`);
      this.setStatus({ state: 'ok', at: Date.now() });
    } catch (e) {
      this.setStatus({ state: 'error', message: navigator.onLine ? (e as Error).message : 'hors ligne' });
    }
  }

  private setStatus(status: ReportStatus): void {
    this.status = status;
    this.onStatus();
  }

  private scheduleRefresh(delay: number): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => this.refresh(), delay);
  }

  private async refresh(): Promise<void> {
    this.scheduleRefresh(REFRESH_EVERY_MS);
    if (!GROUP_RE.test(this.settings.group)) {
      this.render([]);
      return;
    }
    if (!navigator.onLine) return; // garde les derniers véhicules connus
    // Zone affichée, élargie à ~30 km autour du centre : au zoom fort un téléphone
    // ne couvre que quelques km et un véhicule voisin serait sinon ignoré.
    const c = this.map.getCenter();
    const b = this.map
      .getBounds()
      .pad(0.5)
      .extend([c.lat - MIN_SEARCH_DEG.lat, c.lng - MIN_SEARCH_DEG.lng])
      .extend([c.lat + MIN_SEARCH_DEG.lat, c.lng + MIN_SEARCH_DEG.lng]);
    try {
      const res = await fetch(this.endpoint(`?bbox=${b.getWest()},${b.getSouth()},${b.getEast()},${b.getNorth()}`));
      if (!res.ok) return;
      this.render(await res.json());
    } catch {
      /* réseau indisponible : on réessaiera */
    }
  }

  /**
   * Met à jour les points existants plutôt que de tout redessiner, pour ne pas
   * refermer la bulle d'un véhicule à chaque rafraîchissement.
   */
  private render(vehicles: RemoteVehicle[]): void {
    const others = vehicles.filter((v) => v.id !== this.id);
    this.nearby = others.length;
    this.onStatus();
    const seen = new Set<string>();
    for (const v of others) {
      seen.add(v.id);
      const stale = Date.now() - Date.parse(v.updatedAt) > STALE_AFTER_MS;
      let marker = this.markers.get(v.id);
      if (!marker) {
        // Point de 16 px dans une zone de toucher de 44 px (taille minimale recommandée sur iPhone).
        // Un marqueur ne transmet pas l'appui à la carte : toucher un véhicule ne sélectionne pas le carré.
        marker = L.marker([v.lat, v.lng], {
          pane: 'positions',
          icon: L.divIcon({ className: 'vehicle', html: '<span></span>', iconSize: [44, 44], popupAnchor: [0, -12] }),
          keyboard: false,
        })
          .bindPopup('')
          .addTo(this.layer);
        this.markers.set(v.id, marker);
      } else {
        marker.setLatLng([v.lat, v.lng]);
      }
      marker.getElement()?.classList.toggle('vehicle--stale', stale);
      marker.setPopupContent(popupContent(v));
    }
    for (const [id, marker] of this.markers) {
      if (!seen.has(id)) {
        marker.remove();
        this.markers.delete(id);
      }
    }
  }
}

function popupContent(v: RemoteVehicle): HTMLElement {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(v.updatedAt)) / 60_000));
  const dfci = locate(v.lat, v.lng);
  const p = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = v.name;
  p.append(
    title,
    document.createElement('br'),
    `${dfci ? dfci.code : 'Hors carroyage'} · ±${Math.round(v.accuracy)} m`,
    document.createElement('br'),
    minutes === 0 ? "à l'instant" : `il y a ${minutes} min`,
  );
  return p;
}
