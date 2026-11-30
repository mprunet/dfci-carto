/**
 * Signalement des véhicules : l'appli envoie sa position toutes les minutes
 * au serveur (server/), qui la garde 15 minutes. Les véhicules du même
 * groupe sont affichés sur la carte.
 *
 * On ne voit les autres véhicules qu'en partageant sa propre position : la
 * réponse à chaque signalement contient les autres véhicules du groupe.
 *
 * Groupe : code de 8 lettres, dictable à la radio en alphabet international.
 * Véhicule : un jeton secret, connu de ce seul téléphone, l'authentifie ; les
 * autres ne voient qu'un identifiant public dérivé par le serveur.
 *
 * Limite : quand l'appli passe en arrière-plan ou que l'écran s'éteint, le
 * système suspend le JavaScript et les signalements s'arrêtent.
 */
import L from 'leaflet';
import { API_URL } from './api';
import { locate } from './dfci';

const SIGNAL_EVERY_MS = 60_000;
/** Au-delà, le véhicule est affiché grisé (il n'a pas émis depuis un moment). */
const STALE_AFTER_MS = 5 * 60_000;
/** Une position plus ancienne que ça n'est pas envoyée. */
const MAX_FIX_AGE_MS = 2 * 60_000;

export interface VehicleSettings {
  name: string;
  group: string;
  enabled: boolean;
  /** Garder l'écran allumé tant que le signalement est actif. */
  keepAwake: boolean;
}

export interface RemoteVehicle {
  id: string;
  name: string;
  lat: number;
  lng: number;
  accuracy: number;
  updatedAt: string;
  /** Parti : a quitté le groupe ou s'est éloigné ; affiché encore 2 minutes. */
  left?: boolean;
}

export interface Fix {
  lat: number;
  lng: number;
  accuracy: number;
  timestamp: number;
}

export type ReportStatus = { state: 'off' } | { state: 'ok'; at: number } | { state: 'error'; message: string };

export const GROUP_LENGTH = 8;
export const GROUP_RE = /^[A-Z]{8}$/;

const NATO = ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett', 'Kilo', 'Lima', 'Mike',
  'November', 'Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Whiskey', 'X-ray', 'Yankee', 'Zulu'];

/** Saisie libre (« kilo alfa », « KIL-OAL ») -> lettres majuscules seules. */
export function normalizeGroup(input: string): string {
  return input.toUpperCase().replace(/[^A-Z]/g, '');
}

/** Code épelé pour la radio : « Kilo · Alfa · Lima · … ». */
export function spellGroup(code: string): string {
  return [...code].map((c) => NATO[c.charCodeAt(0) - 65] ?? c).join(' · ');
}

/** Nouveau code de groupe : 8 lettres tirées au hasard (209 milliards de possibilités). */
export function generateGroupCode(): string {
  let code = '';
  while (code.length < GROUP_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < 234) code += String.fromCharCode(65 + (byte % 26)); // 234 = 9 × 26 : pas de biais
  }
  return code;
}

const DEFAULT_SETTINGS: VehicleSettings = { name: '', group: '', enabled: false, keepAwake: true };

function loadSettings(): VehicleSettings {
  try {
    const settings = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('dfci.vehicle') ?? '{}') };
    // Codes de l'ancien format (choisis librement) : plus acceptés
    if (!GROUP_RE.test(settings.group)) Object.assign(settings, { group: '', enabled: false });
    return settings;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** Jeton secret du véhicule : 256 bits d'aléa, ne quitte ce téléphone que vers le serveur. */
function vehicleToken(): string {
  // Anciennes clés : identifiant public de la première version, identifiant renvoyé par l'ancienne API
  localStorage.removeItem('dfci.vehicleId');
  localStorage.removeItem('dfci.vehiclePublicId');
  let token = localStorage.getItem('dfci.vehicleToken');
  if (!token) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    localStorage.setItem('dfci.vehicleToken', token);
  }
  return token;
}

/** Unique requête de l'API : se signaler (ou quitter son groupe avec un code vide). */
async function post(body: unknown, token: string): Promise<Response> {
  return fetch(`${API_URL}/api/v1/signal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

async function errorMessage(res: Response): Promise<string> {
  if (res.status === 429) return 'trop de requêtes, nouvel essai dans une minute';
  return (await res.json().catch(() => null))?.error ?? `erreur ${res.status}`;
}

export class Vehicles {
  settings = loadSettings();
  status: ReportStatus = { state: 'off' };
  /** Nombre d'autres véhicules du groupe à moins de 20 km, visibles ou non à l'écran. */
  nearby = 0;
  /** Derniers véhicules reçus (autres que celui-ci), pour la page Véhicules. */
  list: RemoteVehicle[] = [];
  private token = vehicleToken();
  private fix: Fix | null = null;
  private layer = L.layerGroup();
  private markers = new Map<string, L.Marker>();

  constructor(
    map: L.Map,
    private onStatus: () => void,
  ) {
    this.layer.addTo(map);
    setInterval(() => this.signal(), SIGNAL_EVERY_MS);
    window.addEventListener('online', () => this.signal());
  }

  /** Partage actif : seul cas où l'on voit les autres véhicules du groupe. */
  get sharing(): boolean {
    const { enabled, name, group } = this.settings;
    return enabled && name !== '' && GROUP_RE.test(group);
  }

  save(settings: VehicleSettings): void {
    const wasSharing = this.sharing;
    this.settings = settings;
    localStorage.setItem('dfci.vehicle', JSON.stringify(settings));
    if (wasSharing && !this.sharing) {
      // Fin du partage : le véhicule disparaît tout de suite du groupe (code vide)
      post({ group: '' }, this.token).catch(() => {});
    }
    // Un changement de groupe est un simple signalement avec le nouveau code
    this.signal();
  }

  /** Appelé à chaque nouvelle position GPS. Le premier fix déclenche un signalement immédiat. */
  setFix(fix: Fix): void {
    const first = !this.fix;
    this.fix = fix;
    if (first) this.signal();
  }

  /** Envoie la position et reçoit en retour les autres véhicules du groupe. */
  private async signal(): Promise<void> {
    if (!this.sharing) {
      this.render([]);
      return this.setStatus({ state: 'off' });
    }
    if (!this.fix || Date.now() - this.fix.timestamp > MAX_FIX_AGE_MS) {
      return this.setStatus({ state: 'error', message: 'pas de position GPS récente' });
    }
    const { name, group } = this.settings;
    try {
      const res = await post(
        { group, name, lat: this.fix.lat, lng: this.fix.lng, accuracy: Math.round(this.fix.accuracy) },
        this.token,
      );
      if (!res.ok) throw new Error(await errorMessage(res));
      const { vehicles } = await res.json();
      this.render(Array.isArray(vehicles) ? vehicles : []);
      this.setStatus({ state: 'ok', at: Date.now() });
    } catch (e) {
      // Les derniers véhicules connus restent affichés (grisés au bout de 5 minutes)
      this.setStatus({ state: 'error', message: navigator.onLine ? (e as Error).message : 'hors ligne' });
    }
  }

  private setStatus(status: ReportStatus): void {
    this.status = status;
    this.onStatus();
  }

  /**
   * Met à jour les points existants plutôt que de tout redessiner, pour ne pas
   * refermer la bulle d'un véhicule à chaque rafraîchissement.
   */
  private render(vehicles: RemoteVehicle[]): void {
    // Le serveur n'inclut pas ce véhicule dans la liste
    const others = vehicles;
    this.list = others;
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
      marker.getElement()?.classList.toggle('vehicle--stale', stale || v.left === true);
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
    (v.left ? 'parti · ' : '') + (minutes === 0 ? "vu à l'instant" : `vu il y a ${minutes} min`),
  );
  return p;
}
