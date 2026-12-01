/**
 * Lecture de coordonnées GPS saisies librement :
 *   « 43.80000, 3.74500 », « 43,8 ; 3,745 »                (degrés décimaux, latitude d'abord)
 *   « N 43°48.000' E 003°44.700' »                          (degrés-minutes décimales)
 *   « 43°48'00"N 3°44'42"E », « 44°12' N 0°57' O »          (degrés-minutes-secondes, O = ouest)
 */
export interface LatLng {
  lat: number;
  lng: number;
}

interface Group {
  nums: number[];
  hemi: string | null;
}

const toNumber = (s: string) => Number(s.replace(',', '.'));

function fromGroup(g: Group): number | null {
  const [deg, min = 0, sec = 0] = g.nums;
  if (g.nums.length > 1 && (min >= 60 || !Number.isInteger(deg))) return null;
  if (g.nums.length > 2 && (sec >= 60 || !Number.isInteger(min))) return null;
  const value = deg + min / 60 + sec / 3600;
  return g.hemi === 'S' || g.hemi === 'W' || g.hemi === 'O' ? -value : value;
}

export function parseCoordinates(input: string): LatLng | null {
  const text = input.toUpperCase();
  const tokens = text.match(/-?\d+(?:[.,]\d+)?|[NSEWO](?![A-Z])/g) ?? [];

  // Sans lettre d'hémisphère : deux nombres décimaux, latitude puis longitude
  if (!tokens.some((t) => /[NSEWO]/.test(t))) {
    if (tokens.length !== 2) return null;
    return check({ lat: toNumber(tokens[0]), lng: toNumber(tokens[1]) });
  }

  // Avec lettres : regroupe les nombres de chaque coordonnée (lettre avant ou après)
  const groups: Group[] = [];
  let cur: Group = { nums: [], hemi: null };
  for (const t of tokens) {
    if (/[NSEWO]/.test(t)) {
      if (cur.nums.length === 0) cur.hemi = t;
      else if (cur.hemi === null) {
        cur.hemi = t;
        groups.push(cur);
        cur = { nums: [], hemi: null };
      } else {
        groups.push(cur);
        cur = { nums: [], hemi: t };
      }
    } else {
      if (t.startsWith('-') || cur.nums.length === 3) return null;
      cur.nums.push(toNumber(t));
    }
  }
  if (cur.nums.length) groups.push(cur);
  if (groups.length !== 2 || groups.some((g) => !g.hemi || g.nums.length === 0)) return null;

  const latGroup = groups.find((g) => g.hemi === 'N' || g.hemi === 'S');
  const lngGroup = groups.find((g) => g.hemi === 'E' || g.hemi === 'W' || g.hemi === 'O');
  if (!latGroup || !lngGroup) return null;
  const lat = fromGroup(latGroup);
  const lng = fromGroup(lngGroup);
  return lat === null || lng === null ? null : check({ lat, lng });
}

function check(p: LatLng): LatLng | null {
  return Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 ? p : null;
}
