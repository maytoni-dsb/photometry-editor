/**
 * Вкладка «Расчёты» (этап 6): угол луча и поля (IES и CIE), классификация (CIE flux code, класс),
 * потоки по зонам, таблица UGR (CIE 190), яркость при γ 65…85°.
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  beamAngles,
  cieClass,
  cieFluxCode,
  compactSymmetry,
  directRatios,
  DR_DEFAULT_SPACING,
  ROOM_INDICES,
  type DrSpacing,
  luminanceTable,
  ugrTable,
  zonalFluxes,
  type Lang,
  type Photometry,
  type Symmetry,
} from '../../core/index';
import type { OpenFile } from '../doc';

function fmt(lang: string, x: number | null | undefined, d = 1): string {
  if (x == null || !Number.isFinite(x)) return '—';
  return x.toLocaleString(lang, { maximumFractionDigits: d, minimumFractionDigits: d });
}

/** Плоскости C для таблицы яркости с учётом симметрии (без повторов). */
function planesFor(sym: Symmetry): (c: number) => boolean {
  switch (sym) {
    case 'axial':
      return (c) => c === 0;
    case 'quadrant':
      return (c) => c <= 90;
    case 'c0c180':
      return (c) => c <= 180;
    case 'c90c270':
      return (c) => c >= 90 && c <= 270;
    default:
      return () => true;
  }
}

function CopyBtn({ text }: { text: () => string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn small"
      onClick={() => {
        void navigator.clipboard.writeText(text()).then(() => {
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? t('calc.copied') : t('calc.copy')}
    </button>
  );
}

export function CalcTab({ file }: { file: OpenFile }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Lang;
  const n = (x: number | null | undefined, d = 1) => fmt(lang, x, d);
  const p: Photometry = file.summary.asC;
  const [shr, setShr] = useState<0.25 | 1>(0.25);
  const [drShr, setDrShr] = useState<DrSpacing>(DR_DEFAULT_SPACING);
  const dr = useMemo(() => directRatios(p, drShr), [p, drShr]);

  const data = useMemo(() => {
    const c = compactSymmetry(p);
    return {
      ies: beamAngles(c, 'ies'),
      cie: beamAngles(c, 'cie'),
      zonal: zonalFluxes(p),
      code: cieFluxCode(p),
      lum: luminanceTable(p),
    };
  }, [p]);
  const ugr = useMemo(() => ugrTable(p, { shr }), [p, shr]);

  const z = data.zonal;
  const down = z.summary.find((x) => x.from === 0 && x.to === 90)!;
  const downShare = down.share;
  const lampShare = (flux: number) => (z.lampFlux ? (flux / z.lampFlux) * 100 : null);
  const planeName = (c: number) => (data.ies.length > 1 ? (c === 0 ? 'C0–C180' : 'C90–C270') : t('calc.allPlanes'));
  const tsv = (rows: Array<Array<string | number | null>>) =>
    rows.map((r) => r.map((v) => (typeof v === 'number' ? fmt(lang, v, 1) : v ?? '')).join('\t')).join('\n');

  let cum = 0;
  const lumPlanes = data.lum ? data.lum.planes.map((c, i) => ({ c, i })).filter(({ c }) => planesFor(compactSymmetry(p).symmetry)(c)) : [];

  return (
    <div className="calc">
      <div className="calc-grid">
        <section className="card">
          <h3>{t('calc.beamTitle')}</h3>
          <div className="table-scroll">
            <table className="grid">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>{t('calc.plane')}</th>
                  <th>{t('calc.beamIes')}</th>
                  <th>{t('calc.fieldIes')}</th>
                  <th>{t('calc.beamCie')}</th>
                  <th>{t('calc.fieldCie')}</th>
                </tr>
              </thead>
              <tbody>
                {data.ies.map((a, i) => (
                  <tr key={a.plane}>
                    <td style={{ textAlign: 'left' }}>{planeName(a.plane)}</td>
                    <td>{a.beam == null ? '—' : `${n(a.beam)}°`}</td>
                    <td>{a.field == null ? '—' : `${n(a.field)}°`}</td>
                    <td>{data.cie[i].beam == null ? '—' : `${n(data.cie[i].beam)}°`}</td>
                    <td>{data.cie[i].field == null ? '—' : `${n(data.cie[i].field)}°`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">{t('calc.beamNote')}</p>
        </section>

        <section className="card">
          <h3>{t('calc.classTitle')}</h3>
          <dl className="kv grid2">
            <div>
              <dt>{t('calc.luminaireFlux')}</dt>
              <dd>{`${n(z.total, 0)} ${t('unit.lm')}`}</dd>
            </div>
            {z.lampFlux != null && (
              <div>
                <dt>{t('calc.lor')}</dt>
                <dd>{`${n((z.total / z.lampFlux) * 100)} %`}</dd>
              </div>
            )}
            <div>
              <dt>{t('calc.downUp')}</dt>
              <dd>{`${n(downShare)} % / ${n(100 - downShare)} %`}</dd>
            </div>
            <div>
              <dt>{t('calc.cieClass')}</dt>
              <dd>{t(`calc.class.${cieClass(downShare)}`)}</dd>
            </div>
            <div>
              <dt title={t('calc.fluxCodeHint')}>{t('calc.fluxCode')}</dt>
              <dd title={t('calc.fluxCodeHint')}>{data.code?.text ?? '—'}</dd>
            </div>
            <div>
              <dt>{t('calc.ugrRef')}</dt>
              <dd>{typeof ugr === 'string' ? '—' : `${n(ugr.ref.crosswise)} / ${n(ugr.ref.endwise)}`}</dd>
            </div>
          </dl>
          <p className="muted small">{t('calc.classNote')}</p>
        </section>
      </div>

      <section className="card">
        <div className="h3row">
          <h3>{t('calc.drTitle')}</h3>
          <span className="row">
            <span className="seg small" role="radiogroup" aria-label={t('calc.spacing')}>
              {([1, 1.25, 1.5] as const).map((v) => (
                <button key={v} role="radio" aria-checked={drShr === v} className={drShr === v ? 'on' : ''} onClick={() => setDrShr(v)}>
                  {`SHR ${n(v, 2)}`}
                </button>
              ))}
            </span>
            <CopyBtn text={() => tsv([['k', ...ROOM_INDICES.map((k) => fmt(lang, k, 2))], ['DR', ...dr.map((v) => fmt(lang, v, 3))]])} />
          </span>
        </div>
        <div className="table-scroll">
          <table className="grid dr">
            <tbody>
              <tr>
                <th>k</th>
                {ROOM_INDICES.map((k) => (
                  <td key={k}>{n(k, 2)}</td>
                ))}
              </tr>
              <tr>
                <th>DR</th>
                {dr.map((v, i) => (
                  <td key={i}>{n(v, 3)}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
        <p className="muted small">{t('calc.drNote', { shr: n(DR_DEFAULT_SPACING, 2) })}</p>
      </section>

      <section className="card">
        <div className="h3row">
          <h3>{t('calc.zonesTitle')}</h3>
          <CopyBtn
            text={() =>
              tsv([
                [t('calc.zone'), t('unit.lm'), t('calc.shareLum'), ...(z.lampFlux ? [t('calc.shareLamp')] : [])],
                ...[...z.zones, ...z.summary].map((x) => [`${x.from}–${x.to}°`, x.flux, x.share, ...(z.lampFlux ? [lampShare(x.flux)] : [])]),
              ])
            }
          />
        </div>
        <div className="calc-zones">
          <div className="table-scroll">
            <table className="grid">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>{t('calc.zone')}</th>
                  <th>{t('unit.lm')}</th>
                  <th>{t('calc.shareLum')}</th>
                  {z.lampFlux != null && <th>{t('calc.shareLamp')}</th>}
                  <th>{t('calc.cumulative')}</th>
                </tr>
              </thead>
              <tbody>
                {z.zones.map((x) => {
                  cum += x.share;
                  return (
                    <tr key={x.from} className={x.flux <= 0 ? 'zero' : ''}>
                      <td style={{ textAlign: 'left' }}>{`${x.from}–${x.to}°`}</td>
                      <td>{n(x.flux, 1)}</td>
                      <td>{n(x.share)}</td>
                      {z.lampFlux != null && <td>{n(lampShare(x.flux))}</td>}
                      <td>{n(cum)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="table-scroll">
            <table className="grid">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>{t('calc.zone')}</th>
                  <th>{t('unit.lm')}</th>
                  <th>{t('calc.shareLum')}</th>
                  {z.lampFlux != null && <th>{t('calc.shareLamp')}</th>}
                </tr>
              </thead>
              <tbody>
                {z.summary.map((x) => (
                  <tr key={`${x.from}-${x.to}`}>
                    <td style={{ textAlign: 'left' }}>{`${x.from}–${x.to}°`}</td>
                    <td>{n(x.flux, 1)}</td>
                    <td>{n(x.share)}</td>
                    {z.lampFlux != null && <td>{n(lampShare(x.flux))}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="h3row">
          <h3>{t('calc.ugrTitle')}</h3>
          <span className="row">
            <span className="seg small" role="radiogroup" aria-label={t('calc.spacing')} title={t('calc.spacingHint')}>
              {([0.25, 1] as const).map((v) => (
                <button key={v} role="radio" aria-checked={shr === v} className={shr === v ? 'on' : ''} onClick={() => setShr(v)}>
                  {`S = ${n(v, 2)}H`}
                </button>
              ))}
            </span>
            {typeof ugr !== 'string' && (
              <CopyBtn
                text={() =>
                  tsv([
                    ['X', 'Y', ...['', '', '', '', ''].map((_, i) => `${t('calc.crosswise')} ${ugr.reflectances[i].join('/')}`), ...['', '', '', '', ''].map((_, i) => `${t('calc.endwise')} ${ugr.reflectances[i].join('/')}`)],
                    ...ugr.values.map((row, i) => [`${ugr.rooms[i][0]}H`, `${ugr.rooms[i][1]}H`, ...row]),
                  ])
                }
              />
            )}
          </span>
        </div>
        {typeof ugr === 'string' ? (
          <p className="warn small">{t(`calc.ugrError.${ugr}`)}</p>
        ) : (
          <>
            <div className="table-scroll">
              <table className="grid ugr">
                <colgroup>
                  <col className="ugr-room" />
                  <col className="ugr-room" />
                </colgroup>
                <thead>
                  <tr>
                    <th colSpan={2} rowSpan={2} className="ugr-corner" title={t('calc.reflectances')}>
                      {t('calc.room')}
                    </th>
                    <th colSpan={5}>{t('calc.crosswise')}</th>
                    <th colSpan={5} className="ugr-sep">{t('calc.endwise')}</th>
                  </tr>
                  <tr title={t('calc.reflectances')}>
                    {[0, 1].flatMap((o) =>
                      ugr.reflectances.map((r, i) => (
                        <th key={`${o}-${i}`} className={o === 1 && i === 0 ? 'ugr-sep' : ''}>
                          {r.join('/')}
                        </th>
                      )),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {ugr.values.map((row, i) => (
                    <tr key={i} className={i === 10 ? 'ugr-ref' : ''}>
                      <th>{`${ugr.rooms[i][0]}H`}</th>
                      <th>{`${ugr.rooms[i][1]}H`}</th>
                      {row.map((v, j) => (
                        <td key={j} className={j === 5 ? 'ugr-sep' : ''}>
                          {n(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">
              {t('calc.ugrSummary', { cross: n(ugr.ref.crosswise), end: n(ugr.ref.endwise), max: n(ugr.max) })} {t('calc.ugrNote')}
            </p>
          </>
        )}
      </section>

      <section className="card">
        <div className="h3row">
          <h3>{t('calc.lumTitle')}</h3>
          {data.lum && (
            <CopyBtn text={() => tsv([['C \\ γ', ...data.lum!.gammas.map((g) => `${g}°`)], ...lumPlanes.map(({ c, i }) => [`C${c}`, ...data.lum!.values[i].map((v) => Math.round(v))])])} />
          )}
        </div>
        {!data.lum ? (
          <p className="warn small">{t('calc.ugrError.noLuminousArea')}</p>
        ) : (
          <>
            <div className="table-scroll calc-lum">
              <table className="grid numbers">
                <thead>
                  <tr>
                    <th className="corner">C \ γ</th>
                    {data.lum.gammas.map((g) => (
                      <th key={g}>{`${g}°`}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {lumPlanes.map(({ c, i }) => (
                    <tr key={c}>
                      <th>{`C${c}`}</th>
                      {data.lum!.values[i].map((v, j) => (
                        <td key={j} className={c === data.lum!.maxAt.c && data.lum!.gammas[j] === data.lum!.maxAt.g ? 'peak' : ''}>
                          {n(v, 0)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">{t('calc.lumNote', { max: n(data.lum.max, 0), c: data.lum.maxAt.c, g: data.lum.maxAt.g })}</p>
          </>
        )}
      </section>
    </div>
  );
}
