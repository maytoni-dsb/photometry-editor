/**
 * КСС в квадратной рамке (для плашек «Обзора»), как в каталогах:
 *  - полярная: область вокруг кривых, начало координат не обязательно в центре; лучи через 15° до рамки,
 *    подписи углов — там, где луч пересекает рамку; значения колец — вдоль луча 0°;
 *  - декартова: квадратная область построения, γ по горизонтали.
 * Основная плоскость пары — справа (C0, C90), противоположная — слева (C180, C270).
 */
import { useTranslation } from 'react-i18next';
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
 * Полярная КСС в квадрате (по образцу ERCO): всё — кривые, сетка, подписи, легенда — внутри квадрата.
 *  - сетка — тонкие сплошные линии, ограничена прямоугольником над нижней полосой (две строки);
 *  - лучи через 15° начинаются от круга радиусом 5 % стороны вокруг начала координат;
 *  - у нижнего края сетки: на луче 0° — значение дуги «<круглое число> кд/клм» (масштаб подобран так, что дуга
 *    проходит через середину надписи), на лучах 30° — «30°» (все в одну строку);
 *  - нижняя полоса — всегда две строки: легенда (одна плоскость — в нижней строке), в строке каждой плоскости
 *    справа — её угол рассеивания «α = …°» (50 % от максимума, IES);
 *  - подписаны только лучи 0° и 30° — внутри сетки, у её края, на белой подложке;
 *  - значения колец на графике не подписываются.
 * Линии кривых, штрихи и заливка — из стиля графиков (каталог MAYTONI), размеры в мм.
 */
export function SquarePolar({ p, s, settings, planes, style }: { p: Photometry; s: PhotometrySummary; settings: ChartSettings; planes: number[]; style: ChartStyle }) {
  const { i18n } = useTranslation();
  const d = useData(p, s, settings, planes, 'auto');
  const SIDE = 40; // мм
  const fs = style.font.tick * PT_MM; // кегль, мм
  const nLeg = d.series.length;
  const inset = fs * 0.3;
  // нижняя полоса — всегда две строки, чтобы сетка не менялась от числа плоскостей
  const band = fs * 1.15 * 2 + fs * 0.35;
  const GB = SIDE - band; // нижняя граница сетки
  const up = d.gLimit > 90;
  const hub = 0.05 * SIDE;
  const curves = d.series.map((sr) => {
    const right = sr.main.map(([g, v]) => [v * Math.sin(g * RAD), v * Math.cos(g * RAD)] as [number, number]);
    const left = sr.opposite.map(([g, v]) => [-v * Math.sin(g * RAD), v * Math.cos(g * RAD)] as [number, number]);
    return [...left.reverse(), ...right];
  });
  let x0 = 0, x1 = 0, y0 = 0, y1 = 0;
  for (const c of curves) for (const [x, y] of c) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  // по вертикали: сверху поле, над началом координат — место для круга; снизу — место для подписи 0°
  const topPad = fs * 0.3;
  const room = hub * 1.2; // мм над началом координат (если кривые выше него не поднимаются)
  // масштаб: подписанная дуга (круглое значение) проходит через середину строки подписей у низа сетки
  const labelMid = GB - inset - fs * 0.35;
  // начало координат — всегда по центру квадрата по горизонтали
  const maxAbsX = Math.max(-x0, x1, 1e-9);
  const kx = (SIDE * 0.47) / maxAbsX;
  const nice = (x: number) => {
    const e = 10 ** Math.floor(Math.log10(x));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * e >= x * (1 - 1e-9)) return m * e;
    return 10 * e;
  };
  const kFor = (rv: number) => {
    // верх: либо запас room над началом координат, либо кривые, идущие вверх (y0 < 0)
    const kA = (labelMid - topPad - room) / rv;
    return -y0 * kA <= room ? kA : (labelMid - topPad) / (rv - y0);
  };
  let ringVal = nice(Math.max(y1, 1e-9) * 1.02);
  let k = kFor(ringVal);
  // кривые не должны заходить под подпись дуги (прямоугольник текста с полем)
  const labelTop = labelMid - fs * 0.55;
  const hitsLabel = (kk: number, rv: number) => {
    const oyy = labelMid - rv * kk;
    const hw = (String(rv).length + d.unitLabel.length + 1) * fs * 0.3 + fs * 0.3;
    return curves.some((c) => c.some(([x, y]) => Math.abs(x * kk) <= hw && oyy + y * kk > labelTop));
  };
  // не помещается по ширине или задевает подпись — следующее круглое значение (кривая станет меньше)
  for (let i = 0; i < 16 && (k > kx || hitsLabel(k, ringVal)); i++) {
    ringVal = nice(ringVal * 1.001);
    k = kFor(ringVal);
  }
  const oy0 = labelMid - ringVal * k;
  const X = (x: number) => SIDE / 2 + x * k;
  const Y = (y: number) => oy0 + y * k;
  const ox = X(0);
  const oy = Y(0);
  // кольца: шаг — пятая (или четвёртая) часть подписанного значения, тоже круглый
  const m0 = ringVal / 10 ** Math.floor(Math.log10(ringVal));
  // шаг колец — тоже круглый: делим на 5, 4 или 3
  const ringStep = ringVal / ({ 1: 5, 1.2: 4, 1.5: 5, 2: 4, 2.5: 5, 3: 3, 4: 4, 5: 5, 6: 4, 8: 4 } as Record<number, number>)[Math.round(m0 * 10) / 10] || ringVal / 5;
  const far = Math.max(Math.hypot(ox, oy), Math.hypot(SIDE - ox, oy), Math.hypot(ox, GB - oy), Math.hypot(SIDE - ox, GB - oy)) / k;
  const rings: number[] = [];
  for (let v = ringStep; v <= far + ringStep; v += ringStep) if (v * k > hub * 1.3) rings.push(Math.round(v / ringStep) * ringStep);
  const fmt = (v: number) => v.toLocaleString(i18n.language, { maximumFractionDigits: 3, useGrouping: false });
  const edge = (dx: number, dy: number): [number, number] | null => {
    let t = Infinity;
    if (dx > 1e-9) t = Math.min(t, (SIDE - ox) / dx);
    if (dx < -1e-9) t = Math.min(t, -ox / dx);
    if (dy > 1e-9) t = Math.min(t, (GB - oy) / dy);
    if (dy < -1e-9) t = Math.min(t, -oy / dy);
    return t > 0 && Number.isFinite(t) ? [ox + dx * t, oy + dy * t] : null;
  };
  const rays: Array<{ g: number; sgn: number; dx: number; dy: number; end: [number, number] | null }> = [];
  for (let g = 0; g <= 180; g += 15)
    for (const sgn of g === 0 || g === 180 ? [1] : [1, -1]) {
      const dx = sgn * Math.sin(g * RAD);
      const dy = Math.cos(g * RAD);
      rays.push({ g, sgn, dx, dy, end: edge(dx, dy) });
    }
  const path = (c: Array<[number, number]>) => c.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x).toFixed(3)} ${Y(y).toFixed(3)}`).join('') + 'Z';
  const col = (cc: { rgb: number[] } | null) => (cc ? `rgb(${cc.rgb.join(',')})` : 'none');
  const grid = { stroke: col(style.colors.grid), strokeWidth: style.widths.grid, fill: 'none' };
  // подписи у нижнего края сетки, все в одну строку: «30°» на лучах ±30°, Iмакс — на луче 0°
  const rowY = GB - inset;
  const labels: Array<{ key: string; x: number; y: number; anchor: 'start' | 'end' | 'middle'; text: string }> = [];
  const atRow = (dx: number, dy: number) => (dy > 1e-9 ? ox + (dx * (rowY - fs * 0.35 - oy)) / dy : ox);
  const half30 = fs * 0.9;
  for (const sg of [-1, 1]) {
    const x = Math.min(SIDE - inset - half30, Math.max(inset + half30, atRow(sg * Math.sin(30 * RAD), Math.cos(30 * RAD))));
    labels.push({ key: `30${sg}`, x, y: rowY, anchor: 'middle', text: '30°' });
  }
  labels.push({ key: 'ring', x: ox, y: rowY, anchor: 'middle', text: `${fmt(ringVal)} ${d.unitLabel}` });
  const curveStyle = (i: number) => ({
    stroke: col(style.colors.series[i % style.colors.series.length]),
    strokeWidth: style.widths.curve * 2.5,
    strokeDasharray: style.dashes[i]?.length ? style.dashes[i].join(' ') : undefined,
    fill: 'none',
    strokeLinejoin: 'round' as const,
  });
  const yLast = SIDE - inset - fs * 0.1;
  // одна плоскость — в нижней строке; две — в двух строках; больше — столбцами по две
  const legY = (i: number) => (nLeg === 1 ? yLast : yLast - fs * 1.15 * (1 - (i % 2)));
  const legX = (i: number) => inset + Math.floor(i / 2) * fs * 6.6;
  // угол рассеивания (IES, 50 % от максимума) — для каждой плоскости легенды, в её строке справа: «α = 56°»;
  // больше 180° (свет во все стороны) не пишем
  const cs = compactSymmetry(s.asC);
  const n1 = (v: number) => String(Math.round(v)); // угол рассеивания — до целого
  const beamOf = (c: number) => {
    const b = planeAngles(cs, c % 180).beam;
    return b != null && b <= 180 ? `α = ${n1(b)}°` : '';
  };
  return (
    <svg className="sq-chart" viewBox={`0 0 ${SIDE} ${SIDE}`} role="img">
      <defs>
        <clipPath id="sqp-grid"><rect x={0} y={0} width={SIDE} height={GB} /></clipPath>
        {curves[0] && <clipPath id="sqp-c0"><path d={path(curves[0])} /></clipPath>}
      </defs>
      <g clipPath="url(#sqp-grid)">
        {style.colors.fill && curves.map((c, i) => <path key={`f${i}`} d={path(c)} fill={col(style.colors.fill)} />)}
        {style.colors.fillOverlap && curves.slice(1).map((c, i) => <path key={`o${i}`} d={path(c)} fill={col(style.colors.fillOverlap)} clipPath="url(#sqp-c0)" />)}
        <circle cx={ox} cy={oy} r={hub} {...grid} />
        {rings.map((r) => <circle key={r} cx={ox} cy={oy} r={r * k} {...grid} />)}
        {rays.map(({ g, sgn, dx, dy, end }) => end && <line key={`${g}${sgn}`} x1={ox + dx * hub} y1={oy + dy * hub} x2={end[0]} y2={end[1]} {...grid} />)}
        {curves.map((c, i) => <path key={`c${i}`} d={path(c)} {...curveStyle(i)} />)}
      </g>
      <g className="sqp-text" fontSize={fs}>
        {labels.map((l) => (
          <text key={l.key} x={l.x} y={l.y} textAnchor={l.anchor} className="halo">{l.text}</text>
        ))}
      </g>
      <g className="sqp-text" fontSize={fs * 0.85}>
        {d.series.map((sr, i) => (
          <g key={sr.c}>
            <line x1={legX(i)} y1={legY(i) - fs * 0.28} x2={legX(i) + fs * 2.2} y2={legY(i) - fs * 0.28} {...curveStyle(i)} />
            <text x={legX(i) + fs * 2.7} y={legY(i)}>{sr.label}</text>
          </g>
        ))}
      </g>
      <g className="sqp-text" fontSize={fs * 0.85}>
        {d.series.map((sr, i) => (
          <text key={sr.c} x={SIDE - inset} y={legY(i)} textAnchor="end">{beamOf(sr.c)}</text>
        ))}
      </g>
    </svg>
  );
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
