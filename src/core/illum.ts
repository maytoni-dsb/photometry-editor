/**
 * Освещённость от одного светильника (точечный источник, закон обратных квадратов) — для вкладки «Обзор»:
 * изолюксы на плоскости под светильником и световой конус (освещённость по оси пучка на расстояниях 1…5 м).
 * Оси плоскости как в DIALux: X — вдоль C0, Y — вдоль C90. Только тип C.
 */

import { intensityC } from './angles';
import { beamAngles } from './beam';
import type { Photometry } from './model';

const RAD = Math.PI / 180;

/** Освещённость в точке (x, y) плоскости на h м ниже светильника, лк. */
export function illuminanceAt(p: Photometry, h: number, x: number, y: number): number {
  const r = Math.hypot(x, y);
  const g = Math.atan2(r, h) / RAD;
  const c = r > 0 ? ((Math.atan2(y, x) / RAD) + 360) % 360 : 0;
  const cosg = h / Math.hypot(r, h);
  return (intensityC(p, c, g) * cosg ** 3) / (h * h);
}

export interface IsoluxGrid {
  /** Половина стороны квадрата, м (сетка от −half до +half). */
  half: number;
  n: number;
  /** values[iy][ix], лк; x = −half + ix·step. */
  values: number[][];
  step: number;
  max: number;
  maxAt: { x: number; y: number };
}

/** «Красивая» граница: 1, 2, 2,5, 5 × 10ⁿ, не меньше x. */
function niceCeil(x: number): number {
  const e = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * e >= x - 1e-9) return m * e;
  return 10 * e;
}

/**
 * Сетка освещённости. Размер поля — по умолчанию так, чтобы изолюкса minShare (доля максимума) целиком
 * помещалась, с запасом 15 %, округлённый до «красивого» числа.
 */
export function isoluxGrid(p: Photometry, h: number, opts: { half?: number; n?: number; minShare?: number } = {}): IsoluxGrid {
  const n = opts.n ?? 121;
  let half = opts.half;
  // максимум — по лучам из центра
  let max = 0;
  let maxAt = { x: 0, y: 0 };
  const probe = (x: number, y: number) => {
    const e = illuminanceAt(p, h, x, y);
    if (e > max) {
      max = e;
      maxAt = { x, y };
    }
    return e;
  };
  if (half == null) {
    const share = opts.minShare ?? 0.03;
    // радиус, где по любому азимуту E ≥ share · max: идём лучами наружу до 20·h
    const rMax = 20 * h;
    const steps = 400;
    const az = 36;
    const prof: number[][] = [];
    for (let a = 0; a < az; a++) {
      const row: number[] = [];
      for (let k = 0; k <= steps; k++) {
        const r = (k / steps) * rMax;
        row.push(probe(r * Math.cos((a * 2 * Math.PI) / az), r * Math.sin((a * 2 * Math.PI) / az)));
      }
      prof.push(row);
    }
    let reach = 0;
    prof.forEach((row) => {
      for (let k = steps; k >= 0; k--)
        if (row[k] >= share * max) {
          reach = Math.max(reach, (k / steps) * rMax);
          break;
        }
    });
    half = niceCeil(Math.max(0.5, reach * 1.15));
  }
  const step = (2 * half) / (n - 1);
  const values: number[][] = [];
  for (let iy = 0; iy < n; iy++) {
    const row: number[] = [];
    for (let ix = 0; ix < n; ix++) row.push(probe(-half + ix * step, -half + iy * step));
    values.push(row);
  }
  return { half, n, values, step, max, maxAt };
}

/** Отрезки изолинии уровня level (marching squares), в метрах. */
export function contourSegments(g: IsoluxGrid, level: number): Array<[number, number, number, number]> {
  const out: Array<[number, number, number, number]> = [];
  const v = g.values;
  const X = (ix: number) => -g.half + ix * g.step;
  const lerp = (a: number, b: number) => (level - a) / (b - a);
  for (let iy = 0; iy < g.n - 1; iy++) {
    for (let ix = 0; ix < g.n - 1; ix++) {
      const a = v[iy][ix];
      const b = v[iy][ix + 1];
      const c = v[iy + 1][ix + 1];
      const d = v[iy + 1][ix];
      const pts: Array<[number, number]> = [];
      const x0 = X(ix);
      const y0 = X(iy);
      const s = g.step;
      if (a >= level !== b >= level) pts.push([x0 + lerp(a, b) * s, y0]);
      if (b >= level !== c >= level) pts.push([x0 + s, y0 + lerp(b, c) * s]);
      if (d >= level !== c >= level) pts.push([x0 + lerp(d, c) * s, y0 + s]);
      if (a >= level !== d >= level) pts.push([x0, y0 + lerp(a, d) * s]);
      if (pts.length === 2) out.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]]);
      else if (pts.length === 4) {
        out.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]]);
        out.push([pts[2][0], pts[2][1], pts[3][0], pts[3][1]]);
      }
    }
  }
  return out;
}

export interface ConeRow {
  /** Расстояние по оси пучка, м. */
  d: number;
  /** Освещённость в центре пятна, лк. */
  e: number;
  /** Диаметр пятна по углу луча, м: по C0–C180 и C90–C270 (у осевой — одинаковые); null — угла нет. */
  width0: number | null;
  width90: number | null;
}

export interface LightCone {
  /** Угол луча (IES, 50 %), °: по плоскостям. */
  beam0: number | null;
  beam90: number | null;
  /** Сила света по оси, кд. */
  axis: number;
  rows: ConeRow[];
}

/**
 * Практически круглосимметричный: во всех плоскостях C (через 15°) сила света отличается от плоскости C0
 * не больше чем на tol · Iмакс (по умолчанию 5 %). Для остальных световой конус не строится.
 */
export function isRoundish(p: Photometry, tol = 0.05): boolean {
  if (p.symmetry === 'axial' || p.hAngles.length === 1) return true;
  let max = 0;
  for (const row of p.candela) for (const v of row) max = Math.max(max, v);
  if (!(max > 0)) return false;
  for (let c = 15; c < 360; c += 15)
    for (let g = 0; g <= 180; g += 1) if (Math.abs(intensityC(p, c, g) - intensityC(p, 0, g)) > tol * max) return false;
  return true;
}

/** Световой конус: ось пучка — надир (γ 0°), расстояния 1…maxD м. */
export function lightCone(p: Photometry, maxD = 5): LightCone {
  const ba = beamAngles(p);
  const b0 = ba[0]?.beam ?? null;
  const b90 = ba.length > 1 ? ba[1].beam : b0;
  const axis = intensityC(p, 0, 0);
  const w = (b: number | null, d: number) => (b == null ? null : 2 * d * Math.tan((b / 2) * RAD));
  const rows: ConeRow[] = [];
  for (let d = 1; d <= maxD; d++) rows.push({ d, e: axis / (d * d), width0: w(b0, d), width90: w(b90, d) });
  return { beam0: b0, beam90: b90, axis, rows };
}

export const LUX_PER_FC = 10.7639;
