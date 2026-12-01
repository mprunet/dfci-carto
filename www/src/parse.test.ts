import { describe, expect, it } from 'vitest';
import { decode, locate, toLatLng } from './dfci';
import { parseCoordinates } from './parse';

const near = (a: { lat: number; lng: number } | null, lat: number, lng: number) => {
  expect(a).not.toBeNull();
  expect(a!.lat).toBeCloseTo(lat, 5);
  expect(a!.lng).toBeCloseTo(lng, 5);
};

describe('lecture des coordonnées', () => {
  it('degrés décimaux', () => {
    near(parseCoordinates('43.80000, 3.74500'), 43.8, 3.745);
    near(parseCoordinates('43.8 3.745'), 43.8, 3.745);
    near(parseCoordinates('43,8 ; 3,745'), 43.8, 3.745);
    near(parseCoordinates('44.2, -0.95'), 44.2, -0.95);
  });

  it('degrés-minutes décimales', () => {
    near(parseCoordinates("N 43°48.000' E 003°44.700'"), 43.8, 3.745);
    near(parseCoordinates("N 44°12.000' W 000°57.000'"), 44.2, -0.95);
  });

  it('degrés-minutes-secondes, lettre avant ou après, O pour ouest', () => {
    near(parseCoordinates('43°48\'00"N 3°44\'42"E'), 43.8, 3.745);
    near(parseCoordinates("44°12' N 0°57' O"), 44.2, -0.95);
    near(parseCoordinates('E 3 44 42 N 43 48 0'), 43.8, 3.745); // ordre inversé
  });

  it('refuse les saisies invalides', () => {
    for (const bad of ['', '43.8', '1 2 3', '95, 3', "N 43°61' E 3°0'", 'N 43 E', 'N 43 N 44', 'bonjour']) {
      expect(parseCoordinates(bad), bad).toBeNull();
    }
  });
});

describe('conversion (code partagé avec l’appli)', () => {
  it('GPS -> DFCI et retour', () => {
    expect(locate(43.8, 3.745)?.code).toBe('HD06G3.5');
    const cell = decode('HD06G3')!;
    const centre = toLatLng(cell.x + cell.size / 2, cell.y + cell.size / 2);
    expect(locate(centre.lat, centre.lng)?.code.slice(0, 6)).toBe('HD06G3');
  });
});
