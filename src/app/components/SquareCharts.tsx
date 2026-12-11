/**
 * КСС в квадратной рамке (для плашек «Обзора»), как в каталогах:
 *  - полярная: область вокруг кривых, начало координат не обязательно в центре; лучи через 15° до рамки,
 *    подписи углов — там, где луч пересекает рамку; значения колец — вдоль луча 0°;
 *  - декартова: квадратная область построения, γ по горизонтали.
 * Основная плоскость пары — справа (C0, C90), противоположная — слева (C180, C270).
 */
import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { renderPolarSvg } from '@maytoni/polar-chart';
import { compactSymmetry, planeAngles, type PhotometrySummary } from '../../core/index';
import { catalogScale, chartData, niceScale, type ChartData } from '../../charts/series';
import type { ChartStyle } from '../../charts/style';
import type { ChartSettings } from '../App';
import type { Photometry } from '../../core/index';

const RAD = Math.PI / 180;
const PT_MM = 25.4 / 72;
const S = 300; // сторона квадрата, px
const PAD = 26; // поля под подписи

function useData(p: Photometry, s: PhotometrySummary, settings: ChartSettings, planes: number[], range: 'auto' | 'full'): ChartData {
  return chartData(p, s, { ...settings, planes, range });
}

function Legend({ d, y }: { d: ChartData; y: number }) {
  return (
    <g>
      {d.series.map((sr, i) => (
        <g key={sr.c} transform={`translate(${PAD + i * 120} ${y})`}>
          <line x1={0} y1={0} x2={22} y2={0} className={`sq-curve s${i}`} />
          <text x={28} y={4} className="sq-leg">{sr.label}</text>
        </g>
      ))}
    </g>
  );
}

/**
 * Полярная КСС в квадрате 40 × 40 мм — пакет @maytoni/polar-chart (v0.48): один код с другими проектами MAYTONI,
 * чтобы график везде был одинаковым. Оформление — всегда каталог MAYTONI (стиль графиков на него не влияет).
 * Правила оформления — docs/decisions.md и спецификация «Полярная КСС в квадрате».
 */
export function SquarePolar({ p, settings, planes }: { p: Photometry; s?: PhotometrySummary; settings: ChartSettings; planes: number[]; style?: ChartStyle }) {
  const id = 'pc' + useId().replace(/[^a-zA-Z0-9]/g, '');
  const svg = useMemo(
    () =>
      renderPolarSvg(
        { photometryType: p.photometryType, symmetry: p.symmetry, hAngles: p.hAngles, vAngles: p.vAngles, candela: p.candela, flux: p.lamps[0]?.flux ?? null },
        { planes, unit: settings.unit, lang: settings.lang, idPrefix: id, size: '100%', className: 'sq-chart' },
      ),
    [p, planes, settings.unit, settings.lang, id],
  );
  return <div className="sq-polar" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/**
 * Декартова КСС в квадрате — в том же оформлении, что и полярная:
 *  - сетка — тонкие сплошные линии на всю ширину квадрата, над нижней полосой (две строки);
 *  - γ по горизонтали от −γмакс до +γмакс (основная плоскость — справа), вертикали через 15°;
 *  - вертикали доходят до оси v = 0; под ней строка подписей углов через γмакс/3 (без крайних ±γмакс);
 *  - у верхнего края слева — значение верхней горизонтали «<круглое число> кд/клм»; масштаб подобран так,
 *    что линия проходит через середину надписи; горизонтали — круглым шагом;
 *  - нижняя полоса — как у полярной: легенда и «α = …°» в строке каждой плоскости.
 */
export function SquareLinear({ p, s, settings, planes, style }: { p: Photometry; s: PhotometrySummary; settings: ChartSettings; planes: number[]; style: ChartStyle }) {
  const { i18n } = useTranslation();
  const d = useData(p, s, settings, planes, 'auto');
  const SIDE = 40;
  const fs = style.font.tick * PT_MM;
  const nLeg = d.series.length;
  const inset = fs * 0.3;
  const band = fs * 1.15 * 2 + fs * 0.35;
  const GB = SIDE - band;
  const g = d.gLimit;
  const rowY = GB - inset; // строка подписей углов
  const zeroY = rowY - fs * 1.15; // ось v = 0 — над строкой подписей
  const topMid = inset + fs * 0.6; // середина надписи значения у верхнего края
  const X = (a: number) => ((a + g) / (2 * g)) * SIDE;
  const curves = d.series.map((sr) => [
    ...sr.opposite.map(([a, v]) => [-a, v] as [number, number]).reverse(),
    ...sr.main.map(([a, v]) => [a, v] as [number, number]),
  ]);
  const nice = (x: number) => {
    const e = 10 ** Math.floor(Math.log10(x));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * e >= x * (1 - 1e-9)) return m * e;
    return 10 * e;
  };
  const fmt = (v: number) => v.toLocaleString(i18n.language, { maximumFractionDigits: 3, useGrouping: false });
  // верхнее значение: круглое, не меньше максимума; кривые не должны заходить под надпись
  let top = nice(Math.max(d.maxValue, 1e-9) * 1.02);
  const kOf = (tv: number) => (zeroY - topMid) / tv;
  const hits = (tv: number) => {
    const kk = kOf(tv);
    const w = (fmt(tv).length + d.unitLabel.length + 1) * fs * 0.52 + fs * 0.6;
    return curves.some((c) => c.some(([a, v]) => X(a) <= inset + w && zeroY - v * kk < topMid + fs * 0.55));
  };
  for (let i = 0; i < 16 && hits(top); i++) top = nice(top * 1.001);
  const k = kOf(top);
  const Y = (v: number) => zeroY - v * k;
  const m0 = Math.round((top / 10 ** Math.floor(Math.log10(top))) * 10) / 10;
  const step = top / (({ 1: 5, 1.2: 4, 1.5: 5, 2: 4, 2.5: 5, 3: 3, 4: 4, 5: 5, 6: 4, 8: 4 } as Record<number, number>)[m0] || 5);
  const hLines: number[] = [];
  for (let v = 0; Y(v) >= -1e-6; v += step) hLines.push(v);
  const vLines: number[] = [];
  const vStep = g > 90 ? 30 : 15;
  for (let a = -g; a <= g + 1e-9; a += vStep) vLines.push(a);
  const col = (cc: { rgb: number[] } | null) => (cc ? `rgb(${cc.rgb.join(',')})` : 'none');
  const grid = { stroke: col(style.colors.grid), strokeWidth: style.widths.grid, fill: 'none' };
  const curveStyle = (i: number) => ({
    stroke: col(style.colors.series[i % style.colors.series.length]),
    strokeWidth: style.widths.curve * 2.5,
    strokeDasharray: style.dashes[i]?.length ? style.dashes[i].join(' ') : undefined,
    fill: 'none',
    strokeLinejoin: 'round' as const,
  });
  const line = (c: Array<[number, number]>) => c.map(([a, v], i) => `${i ? 'L' : 'M'}${X(a).toFixed(3)} ${Y(v).toFixed(3)}`).join('');
  const area = (c: Array<[number, number]>) => `${line(c)}L${X(c[c.length - 1][0]).toFixed(3)} ${Y(0).toFixed(3)}L${X(c[0][0]).toFixed(3)} ${Y(0).toFixed(3)}Z`;
  // подписи углов через γмакс/3 (30° или 60°), без крайних ±γмакс — края квадрата и так ими являются
  const aLabels: Array<{ a: number; x: number; anchor: 'start' | 'end' | 'middle' }> = [];
  const aStep = g / 3;
  for (let a = -g + aStep; a <= g - aStep + 1e-9; a += aStep) aLabels.push({ a, x: X(a), anchor: 'middle' });
  const yLast = SIDE - inset - fs * 0.1;
  const legY = (i: number) => (nLeg === 1 ? yLast : yLast - fs * 1.15 * (1 - (i % 2)));
  const legX = (i: number) => inset + Math.floor(i / 2) * fs * 6.6;
  const cs = compactSymmetry(s.asC);
  const n1 = (v: number) => String(Math.round(v)); // угол рассеивания — до целого
  const beamOf = (c: number) => {
    const b = planeAngles(cs, c % 180).beam;
    return b != null && b <= 180 ? `α = ${n1(b)}°` : '';
  };
  return (
    <svg className="sq-chart" viewBox={`0 0 ${SIDE} ${SIDE}`} role="img">
      <defs>
        <clipPath id="sql-grid"><rect x={0} y={0} width={SIDE} height={GB} /></clipPath>
        {curves[0] && <clipPath id="sql-c0"><path d={area(curves[0])} /></clipPath>}
      </defs>
      <g clipPath="url(#sql-grid)">
        {style.colors.fill && curves.map((c, i) => <path key={`f${i}`} d={area(c)} fill={col(style.colors.fill)} />)}
        {style.colors.fillOverlap && curves.slice(1).map((c, i) => <path key={`o${i}`} d={area(c)} fill={col(style.colors.fillOverlap)} clipPath="url(#sql-c0)" />)}
        {vLines.map((a) => <line key={`v${a}`} x1={X(a)} y1={0} x2={X(a)} y2={zeroY} {...grid} />)}
        {hLines.map((v) => <line key={`h${v}`} x1={0} y1={Y(v)} x2={SIDE} y2={Y(v)} {...grid} />)}
        {curves.map((c, i) => <path key={`c${i}`} d={line(c)} {...curveStyle(i)} />)}
      </g>
      <g className="sqp-text" fontSize={fs}>
        {aLabels.map((l) => (
          <text key={l.a} x={l.x} y={rowY} textAnchor={l.anchor} className="halo">{`${Math.abs(Math.round(l.a))}°`}</text>
        ))}
        <text x={inset} y={topMid + fs * 0.35} className="halo">{`${fmt(top)} ${d.unitLabel}`}</text>
      </g>
      <g className="sqp-text" fontSize={fs * 0.85}>
        {d.series.map((sr, i) => (
          <g key={sr.c}>
            <line x1={legX(i)} y1={legY(i) - fs * 0.28} x2={legX(i) + fs * 2.2} y2={legY(i) - fs * 0.28} {...curveStyle(i)} />
            <text x={legX(i) + fs * 2.7} y={legY(i)}>{sr.label}</text>
            <text x={SIDE - inset} y={legY(i)} textAnchor="end">{beamOf(sr.c)}</text>
          </g>
        ))}
      </g>
    </svg>
  );
}
