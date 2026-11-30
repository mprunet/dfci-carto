import { describe, expect, it } from 'vitest';
import { bearing, distanceMeters, formatDecimal, formatDegreesMinutes, formatDistance, mapsUrl } from './coords';

describe('coordonnées', () => {
  it('formate les degrés décimaux (latitude d’abord, point décimal, longitude négative à l’ouest)', () => {
    expect(formatDecimal(43.8, 3.745)).toBe('43.80000, 3.74500');
    expect(formatDecimal(44.2, -0.95)).toBe('44.20000, -0.95000');
  });

  it('formate les degrés-minutes décimales', () => {
    expect(formatDegreesMinutes(43.8, 3.745)).toBe("N 43°48.000' E 003°44.700'");
    expect(formatDegreesMinutes(44.2, -0.95)).toBe("N 44°12.000' W 000°57.000'");
    // 59,9999 minutes s'arrondit au degré suivant, jamais « 60.000' »
    expect(formatDegreesMinutes(43.9999999, 3)).toBe("N 44°00.000' E 003°00.000'");
  });

  it('calcule distance et direction', () => {
    // Saint-Martin-de-Londres -> point de test à ~2 km au nord-est
    expect(distanceMeters(43.78657, 3.72889, 43.8, 3.745)).toBeCloseTo(2000, -2);
    expect(bearing(43.78657, 3.72889, 43.8, 3.745)).toBe('NE');
    expect(bearing(43.8, 3.745, 43.78657, 3.72889)).toBe('SO');
    expect(bearing(43, 3, 44, 3)).toBe('N');
    expect(bearing(43, 3, 43, 2)).toBe('O');
  });

  it('formate les distances à la française', () => {
    expect(formatDistance(850)).toBe('850 m');
    expect(formatDistance(2049)).toBe('2,0 km');
    expect(formatDistance(19_960)).toBe('20,0 km');
  });

  it('construit un lien de carte', () => {
    expect(mapsUrl(43.8, 3.745)).toBe('https://www.google.com/maps/search/?api=1&query=43.80000,3.74500');
  });
});
