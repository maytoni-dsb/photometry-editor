/**
 * Основные светотехнические расчёты (этап 6): потоки по зонам, CIE flux code, класс по CIE,
 * яркость светящей части. Только фотометрия типа C (тип B — после typeBToC).
 *
 * Потоки по зонам считаются тем же способом, что и полный поток (flux.ts): каждой точке сетки
 * приписан телесный угол её зоны; зона, пересекающая границу, делится по границе. Поэтому сумма
 * зон точно равна полному потоку в паспорте.
 */

import { fullPlanes, intensityC } from './angles';
import type { Photometry } from './model';

const RAD = Math.PI / 180;

/** Веса плоскостей по C (радианы), сумма 2π. */
function cWeights(planes: Array<{ c: number }>): number[] {
  const n = planes.length;
  return planes.map((pl, i) => {
    if (n === 1) return 2 * Math.PI;
    const prev = i === 0 ? planes[n - 1].c - 360 : planes[i - 1].c;
    const next = i === n - 1 ? planes[0].c + 360 : planes[i + 1].c;
    return ((next - prev) / 2) * RAD;
  });
}

/**
 * Готовит фотометрию к быстрым запросам потока: средняя по C «плоскость» с весами.
 * avg[j] = Σ_i I_ij · w_i — сила света, проинтегрированная по C (кд·рад).
 */
function cIntegrated(p: Photometry): number[] {
  if (p.photometryType !== 'C') throw new Error('calc: нужна фотометрия типа C');
  const planes = fullPlanes(p);
  const w = cWeights(planes);
  return p.vAngles.map((_, j) => planes.reduce((s, pl, i) => s + pl.values[j] * w[i], 0));
}

function fluxIn(g: number[], ci: number[], g1: number, g2: number): number {
  const n = g.length;
  let s = 0;
  for (let j = 0; j < n; j++) {
    const lo = Math.max(j === 0 ? g[0] : (g[j - 1] + g[j]) / 2, g1);
    const hi = Math.min(j === n - 1 ? g[n - 1] : (g[j] + g[j + 1]) / 2, g2);
    if (hi > lo) s += ci[j] * (Math.cos(lo * RAD) - Math.cos(hi * RAD));
  }
  return s;
}

/** Поток в конусе γ1…γ2 (лм). */
export function fluxBetween(p: Photometry, g1: number, g2: number): number {
  return fluxIn(p.vAngles, cIntegrated(p), g1, g2);
}

export interface Zone {
  from: number;
  to: number;
  /** Поток, лм. */
  flux: number;
  /** Доля от потока светильника, %. */
  share: number;
}

export interface ZonalResult {
  /** Полный поток светильника, лм. */
  total: number;
  /** Поток ламп (относительная фотометрия), лм; для абсолютной — null. */
  lampFlux: number | null;
  /** Зоны по 10°: 0–10, 10–20 … 170–180. */
  zones: Zone[];
  /** Сводные зоны как в Photometric Toolbox: 0–30, 0–40, 0–60, 0–90, 90–120, 90–130, 90–150, 90–180, 0–180. */
  summary: Zone[];
}

export const SUMMARY_ZONES: Array<[number, number]> = [
  [0, 30],
  [0, 40],
  [0, 60],
  [0, 90],
  [90, 120],
  [90, 130],
  [90, 150],
  [90, 180],
  [0, 180],
];

export function zonalFluxes(p: Photometry, step = 10): ZonalResult {
  const ci = cIntegrated(p);
  const g = p.vAngles;
  const total = fluxIn(g, ci, 0, 180);
  const z = (a: number, b: number): Zone => {
    const flux = fluxIn(g, ci, a, b);
    return { from: a, to: b, flux, share: total > 0 ? (flux / total) * 100 : 0 };
  };
  const zones: Zone[] = [];
  for (let a = 0; a < 180 - 1e-9; a += step) zones.push(z(a, Math.min(180, a + step)));
  const lf = !p.absolute ? p.lamps[0]?.flux ?? null : null;
  return { total, lampFlux: lf != null && lf > 0 ? lf : null, zones, summary: SUMMARY_ZONES.map(([a, b]) => z(a, b)) };
}

/**
 * CIE flux code (CIE 52): N1 N2 N3 N4 N5.
 *  N1…N3 — доли потока нижней полусферы в конусах π/2, π, 3π/2 ср (γ 41,4°, 60°, 75,5°), %;
 *  N4 — поток вниз / поток ламп, %; N5 — поток светильника / поток ламп (КПД), %.
 * Для абсолютной фотометрии поток ламп = потоку светильника (N5 = 100).
 */
export interface CieFluxCode {
  n: [number, number, number, number, number];
  /** Как пишут в каталогах: «95 99 100 100 77». */
  text: string;
}

export const CIE_CONES = [Math.acos(0.75) / RAD, 60, Math.acos(0.25) / RAD, 90] as const;

export function cieFluxCode(p: Photometry): CieFluxCode | null {
  const ci = cIntegrated(p);
  const g = p.vAngles;
  const total = fluxIn(g, ci, 0, 180);
  const down = fluxIn(g, ci, 0, 90);
  if (!(total > 0)) return null;
  const lf = !p.absolute && p.lamps[0]?.flux ? p.lamps[0].flux : total;
  const cone = CIE_CONES.slice(0, 3).map((a) => fluxIn(g, ci, 0, a));
  const r = (x: number) => Math.round(x);
  const n: CieFluxCode['n'] = [
    down > 0 ? r((cone[0] / down) * 100) : 0,
    down > 0 ? r((cone[1] / down) * 100) : 0,
    down > 0 ? r((cone[2] / down) * 100) : 0,
    r((down / lf) * 100),
    r((total / lf) * 100),
  ];
  return { n, text: n.join(' ') };
}

/** Класс светильника по CIE (доля потока в нижнюю полусферу). */
export type CieClass = 'direct' | 'semiDirect' | 'generalDiffuse' | 'semiIndirect' | 'indirect';

export function cieClass(downShare: number): CieClass {
  if (downShare >= 90) return 'direct';
  if (downShare >= 60) return 'semiDirect';
  if (downShare >= 40) return 'generalDiffuse';
  if (downShare >= 10) return 'semiIndirect';
  return 'indirect';
}

/**
 * Светящая часть для расчёта яркости, м: дно (прямоугольник или круг) и боковые грани высотой
 * HC0 / HC90 / HC180 / HC270 (LDT; для IES — одна высота на все стороны).
 * Длина — вдоль C90–C270, ширина — вдоль C0–C180 (как в EULUMDAT).
 */
export interface LuminousArea {
  circular: boolean;
  length: number;
  width: number;
  heights: [number, number, number, number];
  bottom: number;
}

export function luminousArea(p: Photometry): LuminousArea | null {
  const d = p.luminous;
  const length = d.length / 1000;
  const width = d.width / 1000;
  const circular = d.shape === 'circle' || (width === 0 && length > 0);
  const hs = (p.ldt?.luminousHeights ?? [d.height, d.height, d.height, d.height]).map((h) => Math.max(0, h) / 1000) as [
    number,
    number,
    number,
    number,
  ];
  const bottom = circular ? Math.PI * (length / 2) ** 2 : length * width;
  if (!(bottom > 0) && !hs.some((h) => h > 0)) return null;
  return { circular, length, width, heights: hs, bottom };
}

/** Видимая площадь светящей части из направления (C, γ), м². */
export function projectedArea(a: LuminousArea, c: number, g: number): number {
  const cg = Math.cos(g * RAD);
  const sg = Math.sin(g * RAD);
  let s = cg > 0 ? a.bottom * cg : 0;
  if (sg <= 0) return s;
  const cc = ((c % 360) + 360) % 360;
  if (a.circular) return s + a.length * a.heights[0] * sg;
  // грань, обращённая к C0 (или C180), имеет протяжённость «длина» (вдоль C90)
  const hL = cc < 90 || cc >= 270 ? a.heights[0] : a.heights[2];
  const hW = cc < 180 ? a.heights[1] : a.heights[3];
  s += (a.length * Math.abs(Math.cos(cc * RAD)) * hL + a.width * Math.abs(Math.sin(cc * RAD)) * hW) * sg;
  return s;
}

/** Средняя яркость светящей части в направлении (C, γ), кд/м². */
export function luminance(p: Photometry, a: LuminousArea, c: number, g: number): number {
  const ap = projectedArea(a, c, g);
  return ap > 0 ? intensityC(p, c, g) / ap : 0;
}

export interface LuminanceTable {
  planes: number[];
  gammas: number[];
  /** values[iC][iγ], кд/м². */
  values: number[][];
  max: number;
  maxAt: { c: number; g: number };
}

/** Таблица яркости для оценки блёскости (EN 12464-1): C 0…345° через 15°, γ 65…85° через 5°. */
export function luminanceTable(p: Photometry): LuminanceTable | null {
  const a = luminousArea(p);
  if (!a) return null;
  const planes = Array.from({ length: 24 }, (_, i) => i * 15);
  const gammas = [65, 70, 75, 80, 85];
  let max = 0;
  let maxAt = { c: 0, g: 65 };
  const values = planes.map((c) =>
    gammas.map((g) => {
      const v = luminance(p, a, c, g);
      if (v > max) {
        max = v;
        maxAt = { c, g };
      }
      return v;
    }),
  );
  return { planes, gammas, values, max, maxAt };
}
