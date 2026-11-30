import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { decode, encode, locate, normalize, toLatLng, toLambert, type CellSize } from './dfci';

// Ancienne implémentation (copie de js/lambert.js de la v1), pour vérifier que les codes restent identiques en Lambert.
const legacyCtx: { LambertIIe?: { lambert2Dfci(x: number, y: number, inc: number): string | null } } = {};
runInNewContext(readFileSync(new URL('./testdata/lambert-v1.js', import.meta.url), 'utf8') + ';this.LambertIIe=LambertIIe;', legacyCtx);
const legacy = legacyCtx.LambertIIe!;

/** Point WGS84 décalé de (est, nord) mètres. */
function offset(p: { lat: number; lng: number }, east: number, north: number) {
  return { lat: p.lat + north / 111132, lng: p.lng + east / (111320 * Math.cos((p.lat * Math.PI) / 180)) };
}

describe('codage Lambert -> DFCI', () => {
  it('donne les mêmes codes que l’ancienne version pour 100 km, 20 km et 2 km', () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 5000; i++) {
      const x = rnd() * 1200000;
      const y = 1600000 + rnd() * 1100000;
      for (const size of [100000, 20000, 2000] as const) {
        expect(encode(x, y, size)).toBe(legacy.lambert2Dfci(x, y, size));
      }
    }
  });

  it('numérote les quarts comme la carte IGN (1=NO, 2=NE, 3=SE, 4=SO)', () => {
    // Autour de l'intersection X=846000 Y=1816000 (Marseille), étiquettes lues sur la couche IGN
    expect(encode(846500, 1816500, 1000)).toBe('KD40D8.4');
    expect(encode(846500, 1815500, 1000)).toBe('KD40D7.1');
    expect(encode(845500, 1816500, 1000)).toBe('KD40C8.3');
    expect(encode(845500, 1815500, 1000)).toBe('KD40C7.2');
  });

  it('renvoie null hors du carroyage', () => {
    expect(encode(-1, 2000000, 2000)).toBeNull();
    expect(encode(600000, 1599999, 2000)).toBeNull();
    expect(encode(1200000, 2000000, 2000)).toBeNull();
  });
});

describe('décodage', () => {
  it('accepte les saisies libres', () => {
    expect(normalize(' kd40 d84 ')).toBe('KD40D8.4');
    expect(decode('kd40d84')).toEqual({ code: 'KD40D8.4', x: 846000, y: 1816000, size: 1000 });
    expect(decode('KD40D8.5')).toEqual({ code: 'KD40D8.5', x: 846500, y: 1816500, size: 1000 });
    expect(decode('KD')).toEqual({ code: 'KD', x: 800000, y: 1800000, size: 100000 });
  });

  it('refuse les codes que l’ancienne regex laissait passer', () => {
    for (const bad of ['KP', 'OD', 'KD02M5', 'KD02P5', 'KD13A1', 'KD40D8.6', 'KD4', '']) {
      expect(decode(bad)).toBeNull();
    }
  });

  it('est l’inverse du codage', () => {
    for (const code of ['AB', 'NN', 'HD06G1', 'KD40D8.1', 'KD40D8.2', 'KD40D8.3', 'KD40D8.4']) {
      const cell = decode(code)!;
      expect(encode(cell.x + cell.size / 2, cell.y + cell.size / 2, cell.size as CellSize)).toBe(code);
    }
  });
});

describe('conversion WGS84 (alignée sur la couche DFCI officielle IGN)', () => {
  it('fait l’aller-retour Lambert <-> WGS84 au centimètre', () => {
    const p = toLatLng(846000, 1816000);
    const back = toLambert(p.lat, p.lng);
    expect(back.x).toBeCloseTo(846000, 2);
    expect(back.y).toBeCloseTo(1816000, 2);
  });

  it('place correctement un point à 20 m d’une limite (l’ancienne version se trompait de carré)', () => {
    const corner = toLatLng(846000, 1816000); // intersection vérifiée sur les tuiles IGN
    expect(locate(...latLng(offset(corner, 20, 20)))!.code).toBe('KD40D8.4');
    expect(locate(...latLng(offset(corner, -20, -20)))!.code).toBe('KD40C7.2');
  });

  it('donne la zone centrale .5 en priorité, avec le quart qui la recouvre', () => {
    const centre = toLatLng(847000, 1817000);
    const pos = locate(centre.lat + 0.0001, centre.lng + 0.0001)!;
    expect(pos.code).toBe('KD40D8.5');
    expect(pos.alsoIn).toBe('KD40D8.2');
    // Limites de la zone .5 : 500 à 1500 m dans le carré de 2 km (tracé IGN)
    const at = (dx: number, dy: number) => { const p = toLatLng(846000 + dx, 1816000 + dy); return locate(p.lat, p.lng)!; };
    expect(at(510, 510).code).toBe('KD40D8.5');
    expect(at(490, 510)).toMatchObject({ code: 'KD40D8.4', alsoIn: null });
    expect(at(1490, 1490).code).toBe('KD40D8.5');
    expect(at(1510, 1490).code).toBe('KD40D8.2');
    expect(at(100, 100)).toMatchObject({ code: 'KD40D8.4', alsoIn: null });
  });
});

function latLng(p: { lat: number; lng: number }): [number, number] {
  return [p.lat, p.lng];
}
