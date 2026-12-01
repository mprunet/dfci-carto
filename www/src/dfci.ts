/**
 * Carroyage DFCI (Défense des Forêts Contre l'Incendie).
 *
 * Le carroyage est défini en Lambert II étendu, système géodésique NTF
 * (ellipsoïde Clarke 1880 IGN, méridien de Paris). Le GPS et les fonds de
 * carte sont en WGS84 : la conversion doit inclure le changement de datum
 * NTF -> WGS84, sinon la grille est décalée de 35 à 60 m selon la région
 * (bug de l'ancienne version, vérifié contre la couche officielle IGN
 * GEOGRAPHICALGRIDSYSTEM.DFCI).
 *
 * Structure d'un code, ex. "KD40D8.4" :
 *   K D    carré de 100 km (lettre X, lettre Y)
 *   4 0    carré de 20 km  (chiffre pair X, chiffre pair Y)
 *   D 8    carré de 2 km   (lettre X, chiffre Y)
 *   .4     quart de 1 km : 1=NO, 2=NE, 3=SE, 4=SO, 5=zone centrale
 *          (le .5 chevauche les quatre quarts : de 500 à 1500 m)
 */
import proj4 from 'proj4';

const LAMBERT_2E =
  '+proj=lcc +lat_1=46.8 +lat_0=46.8 +lon_0=0 +k_0=0.99987742 +x_0=600000 +y_0=2200000 ' +
  '+a=6378249.2 +b=6356515 +towgs84=-168,-60,320,0,0,0,0 +pm=paris +units=m +no_defs';
const converter = proj4(LAMBERT_2E, 'WGS84');

const L100_X = 'ABCDEFGHKLMN';
const L100_Y = 'BCDEFGHKLMN';
const D20 = '02468';
const L2_X = 'ABCDEFGHKL';
const D2_Y = '0123456789';

/** Emprise couverte par le carroyage (Lambert II étendu, mètres). */
export const EXTENT = { minX: 0, maxX: L100_X.length * 100000, minY: 1600000, maxY: 1600000 + L100_Y.length * 100000 };

export type CellSize = 100000 | 20000 | 2000 | 1000;

export interface Cell {
  code: string;
  /** Coin sud-ouest en Lambert II étendu. */
  x: number;
  y: number;
  size: number;
}

export interface LatLng {
  lat: number;
  lng: number;
}

export function toLatLng(x: number, y: number): LatLng {
  const [lng, lat] = converter.forward([x, y]);
  return { lat, lng };
}

export function toLambert(lat: number, lng: number): { x: number; y: number } {
  const [x, y] = converter.inverse([lng, lat]);
  return { x, y };
}

/** Quart de 1 km (1 à 4) contenant le point, position relative au carré de 2 km. */
function quarterOf(dx: number, dy: number): number {
  if (dy >= 1000) return dx < 1000 ? 1 : 2;
  return dx < 1000 ? 4 : 3;
}

export function isInCentralZone(dx: number, dy: number): boolean {
  return dx >= 500 && dx < 1500 && dy >= 500 && dy < 1500;
}

/** Code DFCI de la cellule de taille `size` contenant le point Lambert, ou null hors grille. */
export function encode(x: number, y: number, size: CellSize): string | null {
  if (x < EXTENT.minX || x >= EXTENT.maxX || y < EXTENT.minY || y >= EXTENT.maxY) return null;
  let rx = x;
  let ry = y - EXTENT.minY;
  let code = L100_X[Math.floor(rx / 100000)] + L100_Y[Math.floor(ry / 100000)];
  if (size === 100000) return code;
  rx %= 100000;
  ry %= 100000;
  code += D20[Math.floor(rx / 20000)] + D20[Math.floor(ry / 20000)];
  if (size === 20000) return code;
  rx %= 20000;
  ry %= 20000;
  code += L2_X[Math.floor(rx / 2000)] + D2_Y[Math.floor(ry / 2000)];
  if (size === 2000) return code;
  return code + '.' + quarterOf(rx % 2000, ry % 2000);
}

/** Met en forme une saisie libre : majuscules, sans espaces, "KD40D84" -> "KD40D8.4". */
export function normalize(input: string): string {
  const s = input.toUpperCase().replace(/[\s\-_]/g, '');
  return /^[A-Z]{2}\d\d[A-Z]\d[1-5]$/.test(s) ? s.slice(0, 6) + '.' + s[6] : s;
}

const CODE_RE = new RegExp(
  `^([${L100_X}])([${L100_Y}])(?:([${D20}])([${D20}])(?:([${L2_X}])([${D2_Y}])(?:\\.([1-5]))?)?)?$`,
);

/** Décode un code DFCI (saisie libre acceptée) ; null si le code est invalide. */
export function decode(input: string): Cell | null {
  const code = normalize(input);
  const m = CODE_RE.exec(code);
  if (!m) return null;
  const [, c100x, c100y, c20x, c20y, c2x, c2y, quarter] = m;
  let x = L100_X.indexOf(c100x) * 100000;
  let y = EXTENT.minY + L100_Y.indexOf(c100y) * 100000;
  if (!c20x) return { code, x, y, size: 100000 };
  x += D20.indexOf(c20x) * 20000;
  y += D20.indexOf(c20y) * 20000;
  if (!c2x) return { code, x, y, size: 20000 };
  x += L2_X.indexOf(c2x) * 2000;
  y += D2_Y.indexOf(c2y) * 2000;
  if (!quarter) return { code, x, y, size: 2000 };
  const offset: Record<string, [number, number]> = { '1': [0, 1000], '2': [1000, 1000], '3': [1000, 0], '4': [0, 0], '5': [500, 500] };
  const [ox, oy] = offset[quarter];
  return { code, x: x + ox, y: y + oy, size: 1000 };
}

export interface Position {
  /** Code à 1 km : la zone centrale ".5" quand le point s'y trouve, sinon le quart (ex. "KD40D8.4"). */
  code: string;
  /** Dans la zone .5, le quart qui contient aussi le point ; sinon null. */
  alsoIn: string | null;
  lambert: { x: number; y: number };
}

/** Localisation DFCI d'un point WGS84 ; null hors du carroyage. */
export function locate(lat: number, lng: number): Position | null {
  const lambert = toLambert(lat, lng);
  const quarter = encode(lambert.x, lambert.y, 1000);
  if (!quarter) return null;
  const dx = lambert.x - Math.floor(lambert.x / 2000) * 2000;
  const dy = lambert.y - Math.floor(lambert.y / 2000) * 2000;
  if (isInCentralZone(dx, dy)) return { code: quarter.slice(0, 7) + '5', alsoIn: quarter, lambert };
  return { code: quarter, alsoIn: null, lambert };
}
