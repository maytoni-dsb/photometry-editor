/**
 * Вкладка «Обзор»: плашки — полярная и декартова КСС, 3D-тело (первая строка), изолюксы и световой конус (вторая).
 * Кнопка в углу плашки открывает подробный вид (настройки и экспорт), «← Обзор» возвращает к плашкам.
 */
import { Suspense, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { defaultPlanes } from '../../charts/series';
import type { ChartStyle } from '../../charts/style';
import type { LoadedFonts } from '../fonts';
import { SquareLinear, SquarePolar } from './SquareCharts';
import { housingBox, type View3D } from '../../charts/body3d';
import { compactSymmetry, type Lang } from '../../core/index';
import { contourSegments, isoluxGrid, isRoundish, lightCone, LUX_PER_FC, type IsoluxGrid } from '../../core/illum';
import type { ChartSettings } from '../App';
import type { OpenFile } from '../doc';
import { load, save } from '../storage';
import { Body3D, Body3DTab, Fallback, HousingToggle, useHousingPref, ViewButtons } from './Body3DTab';
import { ChartPanel } from './ChartPanel';
import { NumField, parseNum } from './NumField';

export type OverviewDetail = 'polar' | 'linear' | 'body' | null;

interface Props {
  file: OpenFile;
  settings: ChartSettings;
  onSettings: (s: ChartSettings) => void;
  style: ChartStyle;
  onStyle: (s: ChartStyle) => void;
  fonts: LoadedFonts | null;
  onFonts: (f: LoadedFonts) => void;
  detail: OverviewDetail;
  onDetail: (d: OverviewDetail) => void;
}

function Tile({ title, onOpen, extra, children, className = '' }: { title: string; onOpen?: () => void; extra?: ReactNode; children: ReactNode; className?: string }) {
  const { t } = useTranslation();
  return (
    <section className={`card ov-tile ${className}`}>
      <div className="h3row">
        <h3>{title}</h3>
        <span className="row">
          {extra}
          {onOpen && (
            <button className="iconbtn" title={t('overview.open')} aria-label={t('overview.open')} onClick={onOpen}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
              </svg>
            </button>
          )}
        </span>
      </div>
      {children}
    </section>
  );
}

const LEVELS = [0.5, 0.3, 0.1, 0.05, 0.03];
const LEVEL_COLORS = ['#c0392b', '#e0a800', '#4f9a3a', '#2f80c0', '#8e44ad'];

function niceStep(span: number): number {
  const raw = span / 5;
  const e = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * e >= raw - 1e-9) return m * e;
  return 10 * e;
}

/** Изолюксы: квадрат ±half м, линии уровней (доля максимума), лёгкая заливка зон. */
function IsoluxPlot({ g, lang }: { g: IsoluxGrid; lang: string }) {
  const { t } = useTranslation();
  const S = 300; // сторона поля, px
  const pad = { l: 34, b: 24, t: 6, r: 8 };
  const k = S / (2 * g.half);
  const px = (x: number) => pad.l + (x + g.half) * k;
  const py = (y: number) => pad.t + (g.half - y) * k;
  const step = niceStep(2 * g.half);
  const ticks: number[] = [];
  for (let v = Math.ceil(-g.half / step) * step; v <= g.half + 1e-9; v += step) ticks.push(Math.round(v * 1000) / 1000);
  const fmt = (v: number) => v.toLocaleString(lang, { maximumFractionDigits: 2 });
  // заливка: растр уровней (canvas → data URL)
  const fill = useMemo(() => {
    if (typeof document === 'undefined') return '';
    const c = document.createElement('canvas');
    c.width = g.n;
    c.height = g.n;
    const ctx = c.getContext('2d');
    if (!ctx) return '';
    const img = ctx.createImageData(g.n, g.n);
    const rgb = LEVEL_COLORS.map((h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]);
    for (let iy = 0; iy < g.n; iy++)
      for (let ix = 0; ix < g.n; ix++) {
        const e = g.values[iy][ix] / g.max;
        const li = LEVELS.findIndex((l) => e >= l);
        const o = ((g.n - 1 - iy) * g.n + ix) * 4;
        if (li < 0) continue;
        img.data[o] = rgb[li][0];
        img.data[o + 1] = rgb[li][1];
        img.data[o + 2] = rgb[li][2];
        img.data[o + 3] = 46;
      }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL();
  }, [g]);
  const lines = useMemo(() => LEVELS.map((l) => contourSegments(g, l * g.max)), [g]);
  return (
    <svg className="ov-iso" viewBox={`0 0 ${pad.l + S + pad.r} ${pad.t + S + pad.b}`} role="img" aria-label={t('overview.iso')}>
      {fill && <image href={fill} x={pad.l} y={pad.t} width={S} height={S} preserveAspectRatio="none" />}
      {ticks.map((v) => (
        <g key={v}>
          <line x1={px(v)} y1={pad.t} x2={px(v)} y2={pad.t + S} className="ov-grid" />
          <line x1={pad.l} y1={py(v)} x2={pad.l + S} y2={py(v)} className="ov-grid" />
          <text x={px(v)} y={pad.t + S + 15} textAnchor="middle" className="ov-tick">{fmt(v)}</text>
          <text x={pad.l - 5} y={py(v) + 4} textAnchor="end" className="ov-tick">{fmt(v)}</text>
        </g>
      ))}
      <rect x={pad.l} y={pad.t} width={S} height={S} className="ov-frame" />
      {lines.map((segs, i) => (
        <path key={i} d={segs.map(([a, b, c, d]) => `M${px(a).toFixed(1)} ${py(b).toFixed(1)}L${px(c).toFixed(1)} ${py(d).toFixed(1)}`).join('')} stroke={LEVEL_COLORS[i]} strokeWidth="1.3" fill="none" />
      ))}
      <text x={pad.l + S - 4} y={pad.t + 14} textAnchor="end" className="ov-tick">X — C0, Y — C90</text>
    </svg>
  );
}

/** Световой конус: освещённость по оси пучка и диаметр пятна по углу луча на 1…5 м. */
function ConePlot({ cone, lang }: { cone: ReturnType<typeof lightCone>; lang: string }) {
  const { t } = useTranslation();
  const W = 520;
  const H = 300;
  const x0 = 62; // вершина конуса
  const xs = cone.rows.map((r) => x0 + (r.d / cone.rows.length) * (W - x0 - 30));
  const cy = 150;
  const maxW = Math.max(...cone.rows.map((r) => Math.max(r.width0 ?? 0, r.width90 ?? 0)), 1e-9);
  const halfAt = (r: (typeof cone.rows)[number]) => (Math.max(r.width0 ?? 0, r.width90 ?? 0) / maxW) * 90;
  const last = cone.rows[cone.rows.length - 1];
  const hasBeam = cone.beam0 != null;
  const n0 = (v: number) => v.toLocaleString(lang, { maximumFractionDigits: v >= 100 ? 0 : v >= 10 ? 1 : 2 });
  const n1 = (v: number) => v.toLocaleString(lang, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const width = (r: (typeof cone.rows)[number]) =>
    r.width0 == null ? '—' : r.width90 != null && Math.abs(r.width90 - r.width0) > 0.05 ? `${n1(r.width0)} × ${n1(r.width90)}` : n1(r.width0);
  const beamText = !hasBeam ? '' : cone.beam90 != null && Math.abs(cone.beam90 - cone.beam0!) > 0.5 ? `${n1(cone.beam0!)}° × ${n1(cone.beam90)}°` : `${n1(cone.beam0!)}°`;
  return (
    <svg className="ov-cone" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('overview.cone')}>
      {hasBeam && <path d={`M${x0} ${cy}L${xs[xs.length - 1]} ${cy - halfAt(last)}L${xs[xs.length - 1]} ${cy + halfAt(last)}Z`} className="ov-conefill" />}
      <line x1={x0} y1={cy} x2={W - 20} y2={cy} className="ov-grid" />
      <circle cx={x0 - 16} cy={cy} r={12} className="ov-lamp" />
      {hasBeam && <text x={x0 - 16} y={cy - 20} textAnchor="middle" className="ov-small b">{beamText}</text>}
      {cone.rows.map((r, i) => {
        const h = hasBeam ? halfAt(r) : 40;
        return (
          <g key={r.d}>
            <line x1={xs[i]} y1={34} x2={xs[i]} y2={H - 40} className="ov-grid" />
            {hasBeam && <ellipse cx={xs[i]} cy={cy} rx={Math.max(3, h * 0.16)} ry={h} className="ov-ell" />}
            <text x={xs[i]} y={18} textAnchor="middle" className="ov-small">{`${r.d} ${t('unit.m')}`}</text>
            <text x={xs[i]} y={cy - h - 8} textAnchor="middle" className="ov-val">{`${n0(r.e)} ${t('unit.lx')}`}</text>
            <text x={xs[i]} y={cy + h + 18} textAnchor="middle" className="ov-small">{`${n0(r.e / LUX_PER_FC)} fc`}</text>
            <text x={xs[i]} y={H - 20} textAnchor="middle" className="ov-small">{`⌀ ${width(r)} ${t('unit.m')}`}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function OverviewTab(props: Props) {
  const { file, settings, style, fonts, detail, onDetail } = props;
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Lang;
  const p = file.parse.photometry;
  const s = file.summary;
  const planes = settings.planes ?? defaultPlanes(p);
  const [view, setView] = useState<View3D>('iso');
  const [nonce, setNonce] = useState(0);
  const [custom, setCustom] = useState(false);
  const [showHousing, setShowHousing] = useHousingPref();
  const housing = useMemo(() => housingBox(p), [p]);
  const [hText, setHText] = useState(() => String(load('ov-height', 3)));
  const h = Math.max(0.1, parseNum(hText) || 3);

  const iso = useMemo(() => isoluxGrid(s.asC, h), [s.asC, h]);
  const round = useMemo(() => isRoundish(s.asC), [s.asC]);
  const cone = useMemo(() => lightCone(compactSymmetry(s.asC)), [s.asC]);
  const n = (x: number, d = 0) => x.toLocaleString(lang, { maximumFractionDigits: d });

  if (detail === 'polar' || detail === 'linear' || detail === 'body') {
    return (
      <div className="ov-detail">
        <button className="link ov-back" onClick={() => onDetail(null)}>
          ← {t('tabs.overview')}
        </button>
        {detail === 'body' ? (
          <Body3DTab file={file} settings={settings} />
        ) : (
          <ChartPanel kind={detail} file={file} settings={settings} onSettings={props.onSettings} style={style} onStyle={props.onStyle} fonts={fonts} onFonts={props.onFonts} />
        )}
      </div>
    );
  }

  return (
    <div className="overview">
      <div className="ov-row3">
        <Tile title={t('overview.polar')} onOpen={() => onDetail('polar')}>
          <SquarePolar p={p} s={s} settings={settings} planes={planes} style={style} />
        </Tile>
        <Tile title={t('overview.linear')} onOpen={() => onDetail('linear')}>
          <SquareLinear p={p} s={s} settings={settings} planes={planes} style={style} />
        </Tile>
        <Tile title={t('overview.body')} onOpen={() => onDetail('body')}>
          <div className="b3d-wrap ov-3d">
            <ViewButtons view={view} custom={custom} onView={(v) => { setView(v); setCustom(false); setNonce(nonce + 1); }} />
            <HousingToggle on={showHousing} available={!!housing} onToggle={setShowHousing} />
            <Suspense fallback={<Fallback height={340} />}>
              <Body3D photometry={s.asC} planes={planes} housing={showHousing ? housing : null} view={view} viewNonce={nonce} height={340} onUserMove={() => setCustom(true)} />
            </Suspense>
          </div>
        </Tile>
      </div>
      <div className="ov-row2">
        <Tile
          title={t('overview.iso')}
          extra={
            <label className="row small">
              <span className="muted">{t('overview.height')}</span>
              <NumField value={hText} def={3} onChange={(v) => { setHText(v); const x = parseNum(v); if (x > 0) save('ov-height', x); }} unit={t('unit.m')} step={0.5} min={0.1} width={96} />
            </label>
          }
        >
          <div className="ov-iso-wrap">
            <IsoluxPlot g={iso} lang={lang} />
            <div className="ov-legend">
              {LEVELS.map((l, i) => (
                <div key={l} className="ov-leg">
                  <span className="sw" style={{ background: LEVEL_COLORS[i] }} />
                  <span>{`${n(l * 100)} %`}</span>
                  <span className="muted">{`${n(l * iso.max, l * iso.max < 10 ? 2 : 1)} ${t('unit.lx')}`}</span>
                </div>
              ))}
              <dl className="kv small ov-kv">
                <div><dt>{t('overview.peakE')}</dt><dd>{`${n(iso.max, 1)} ${t('unit.lx')}`}</dd></div>
                <div><dt>{t('overview.height')}</dt><dd>{`${n(h, 2)} ${t('unit.m')}`}</dd></div>
                <div><dt>{t('overview.flux')}</dt><dd>{`${n(s.flux.total)} ${t('unit.lm')}`}</dd></div>
              </dl>
            </div>
          </div>
        </Tile>
        <Tile title={t('overview.cone')}>
          {round ? (
            <>
              <ConePlot cone={cone} lang={lang} />
              <p className="muted small">{t('overview.coneNote')}</p>
            </>
          ) : (
            <p className="muted ov-empty">{t('overview.coneNotRound')}</p>
          )}
        </Tile>
      </div>
    </div>
  );
}
