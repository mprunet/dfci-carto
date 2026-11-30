/**
 * Calque Leaflet dessinant le carroyage DFCI à l'échelle adaptée au zoom.
 * Les lignes Lambert ne sont pas droites en Web Mercator : chaque ligne est
 * échantillonnée en plusieurs points.
 */
import L from 'leaflet';
import { EXTENT, encode, toLambert, toLatLng, type CellSize } from './dfci';

export type GridMode = 'lines+labels' | 'lines' | 'labels' | 'off';
export const GRID_MODES: GridMode[] = ['lines+labels', 'lines', 'labels', 'off'];

/** Taille minimale d'un carré à l'écran (px) pour l'afficher / l'étiqueter. */
const MIN_CELL_PX = 30;
const MIN_LABEL_PX: Record<number, number> = { 100000: 30, 20000: 56, 2000: 60 };
/** Échelle (px pour 1 km) à partir de laquelle on trace les quarts et la zone .5, puis leurs codes. */
const QUARTER_LINES_PX = 90;
const QUARTER_LABELS_PX = 160;

/**
 * Position des codes dans un carré de 2 km : chaque quart est étiqueté dans
 * son coin extérieur (hors de la zone .5), la zone .5 au centre — comme sur
 * la couche DFCI de l'IGN.
 */
const QUARTER_LABELS: [string, number, number][] = [
  ['1', 250, 1750],
  ['2', 1750, 1750],
  ['3', 1750, 250],
  ['4', 250, 250],
  ['5', 1000, 1000],
];

export class DfciGrid extends L.Layer {
  private group = L.layerGroup();
  private renderer = L.canvas({ padding: 0.2 });
  private mode: GridMode = 'lines+labels';
  private light = false;
  /** Taille de carré courante, utilisée pour le pointage sur la carte. */
  cellSize: CellSize = 100000;

  onAdd(map: L.Map): this {
    this.group.addTo(map);
    map.on('moveend zoomend resize', this.redraw, this);
    this.redraw();
    return this;
  }

  onRemove(map: L.Map): this {
    map.off('moveend zoomend resize', this.redraw, this);
    this.group.remove();
    return this;
  }

  setMode(mode: GridMode): void {
    this.mode = mode;
    this.redraw();
  }

  /** Couleurs claires sur fond photo, foncées sur fond plan. */
  setLight(light: boolean): void {
    this.light = light;
    this.redraw();
  }

  private redraw(): void {
    const map = this._map;
    if (!map) return;
    this.group.clearLayers();

    const metersPerPx = this.metersPerPixel(map);
    this.cellSize = metersPerPx < 2000 / MIN_CELL_PX ? 2000 : metersPerPx < 20000 / MIN_CELL_PX ? 20000 : 100000;
    if (this.mode === 'off') return;

    const view = this.visibleExtent(map);
    if (!view) return;
    const pxPerKm = 1000 / metersPerPx;
    const color = this.light ? '#ffffff' : '#c62828';

    if (this.mode !== 'labels') {
      this.drawLines(view, this.cellSize, { color, weight: 2, opacity: 0.9 });
      if (this.cellSize === 2000 && pxPerKm >= QUARTER_LINES_PX) {
        const dashed = { color, weight: 1, opacity: 0.8, dashArray: '4 4' };
        this.drawQuarters(view, dashed);
      }
    }
    if (this.mode !== 'lines') {
      if (this.cellSize === 2000 && pxPerKm >= QUARTER_LABELS_PX) this.drawQuarterLabels(view);
      else if (this.cellSize / metersPerPx >= MIN_LABEL_PX[this.cellSize]) this.drawLabels(view, this.cellSize);
    }
  }

  private metersPerPixel(map: L.Map): number {
    const c = map.getCenter();
    return (40075016.686 * Math.cos((c.lat * Math.PI) / 180)) / (256 * 2 ** map.getZoom());
  }

  /** Emprise Lambert couvrant l'écran (les 4 coins : la grille est tournée par rapport au nord). */
  private visibleExtent(map: L.Map) {
    const b = map.getBounds().pad(0.1);
    const corners = [b.getSouthWest(), b.getNorthWest(), b.getNorthEast(), b.getSouthEast()].map((p) =>
      toLambert(p.lat, p.lng),
    );
    const minX = Math.max(EXTENT.minX, Math.min(...corners.map((p) => p.x)));
    const maxX = Math.min(EXTENT.maxX, Math.max(...corners.map((p) => p.x)));
    const minY = Math.max(EXTENT.minY, Math.min(...corners.map((p) => p.y)));
    const maxY = Math.min(EXTENT.maxY, Math.max(...corners.map((p) => p.y)));
    if (minX >= maxX || minY >= maxY) return null;
    return { minX, maxX, minY, maxY };
  }

  private drawLines(
    view: { minX: number; maxX: number; minY: number; maxY: number },
    step: number,
    style: L.PolylineOptions,
  ): void {
    const x0 = Math.floor(view.minX / step) * step;
    const x1 = Math.ceil(view.maxX / step) * step;
    const y0 = Math.floor(view.minY / step) * step;
    const y1 = Math.ceil(view.maxY / step) * step;
    const samples = 16;
    const lines: L.LatLngExpression[][] = [];
    for (let x = x0; x <= x1; x += step) {
      lines.push(Array.from({ length: samples + 1 }, (_, i) => toLatLng(x, y0 + ((y1 - y0) * i) / samples)));
    }
    for (let y = y0; y <= y1; y += step) {
      lines.push(Array.from({ length: samples + 1 }, (_, i) => toLatLng(x0 + ((x1 - x0) * i) / samples, y)));
    }
    L.polyline(lines, { ...style, renderer: this.renderer, interactive: false }).addTo(this.group);
  }

  /**
   * Quarts de 1 km et zone centrale .5 (de 500 à 1500 m) de chaque carré de 2 km.
   * Comme sur la couche IGN, les limites des quarts s'arrêtent au bord du .5 : la zone centrale n'est pas découpée.
   */
  private drawQuarters(view: { minX: number; maxX: number; minY: number; maxY: number }, style: L.PolylineOptions): void {
    const lines: L.LatLngExpression[][] = [];
    const seg = (pts: number[][]) => lines.push(pts.map(([px, py]) => toLatLng(px, py)));
    for (let x = Math.floor(view.minX / 2000) * 2000; x < view.maxX; x += 2000) {
      for (let y = Math.floor(view.minY / 2000) * 2000; y < view.maxY; y += 2000) {
        seg([[x + 500, y + 500], [x + 1500, y + 500], [x + 1500, y + 1500], [x + 500, y + 1500], [x + 500, y + 500]]);
        seg([[x + 1000, y], [x + 1000, y + 500]]);
        seg([[x + 1000, y + 1500], [x + 1000, y + 2000]]);
        seg([[x, y + 1000], [x + 500, y + 1000]]);
        seg([[x + 1500, y + 1000], [x + 2000, y + 1000]]);
      }
    }
    L.polyline(lines, { ...style, renderer: this.renderer, interactive: false }).addTo(this.group);
  }

  private drawQuarterLabels(view: { minX: number; maxX: number; minY: number; maxY: number }): void {
    for (let x = Math.floor(view.minX / 2000) * 2000; x < view.maxX; x += 2000) {
      for (let y = Math.floor(view.minY / 2000) * 2000; y < view.maxY; y += 2000) {
        const square = encode(x + 1000, y + 1000, 2000);
        if (!square) continue;
        for (const [n, dx, dy] of QUARTER_LABELS) this.label(x + dx, y + dy, `${square}.${n}`);
      }
    }
  }

  private drawLabels(view: { minX: number; maxX: number; minY: number; maxY: number }, size: CellSize): void {
    for (let x = Math.floor(view.minX / size) * size; x < view.maxX; x += size) {
      for (let y = Math.floor(view.minY / size) * size; y < view.maxY; y += size) {
        const code = encode(x + size / 2, y + size / 2, size);
        if (code) this.label(x + size / 2, y + size / 2, code);
      }
    }
  }

  private label(x: number, y: number, code: string): void {
    const className = 'dfci-label' + (this.light ? ' dfci-label--light' : '');
    L.marker(toLatLng(x, y), {
      icon: L.divIcon({ className, html: `<span>${code}</span>`, iconSize: [0, 0] }),
      interactive: false,
      keyboard: false,
    }).addTo(this.group);
  }
}
