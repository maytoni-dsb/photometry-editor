/**
 * Этап 6 — расчёты: сверка с аналитикой (ламберт, cosⁿ) и с эталонными таблицами UGR
 * (CIE 190:2010, Relux, DIALux; образцы и таблицы — eulumdat-ugr, MIT, tests/fixtures/ugr).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  beamAngles,
  cieClass,
  cieFluxCode,
  directRatios,
  parseLDT,
  writeLDT,
  computeFlux,
  fluxBetween,
  guthIndex,
  luminanceTable,
  parseFile,
  summarize,
  ugrTable,
  zonalFluxes,
  type UgrTable,
} from '../src/core/index';
import { makeC } from './helpers';

const RAD = Math.PI / 180;
const lambert = (_c: number, g: number) => (g < 90 ? 1000 * Math.cos(g * RAD) : 0);
const cosN = (n: number) => (_c: number, g: number) => (g < 90 ? 1000 * Math.cos(g * RAD) ** n : 0);

describe('потоки по зонам', () => {
  const p = makeC(lambert, { symmetry: 'axial', gStep: 1 });
  it('сумма зон = полный поток (как в паспорте)', () => {
    const z = zonalFluxes(p);
    expect(z.zones).toHaveLength(18);
    const sum = z.zones.reduce((s, x) => s + x.flux, 0);
    expect(sum).toBeCloseTo(computeFlux(p).total, 6);
    expect(z.summary.at(-1)!.share).toBeCloseTo(100, 6);
  });
  it('ламберт: Φ(0…γ) = π·I0·sin²γ (±1 %)', () => {
    for (const g of [30, 40, 60, 90]) {
      const exact = Math.PI * 1000 * Math.sin(g * RAD) ** 2;
      expect(Math.abs(fluxBetween(p, 0, g) / exact - 1)).toBeLessThan(0.01);
    }
  });
  it('CIE flux code ламберта — 44 75 94 100 100', () => {
    expect(cieFluxCode(p)!.text).toBe('44 75 94 100 100');
  });
  it('CIE flux code с потоком ламп: N4, N5 — от потока ламп', () => {
    const q = makeC(lambert, { symmetry: 'axial', gStep: 1, flux: (Math.PI * 1000) / 0.8 });
    const code = cieFluxCode(q)!;
    expect(code.n[3]).toBe(80);
    expect(code.n[4]).toBe(80);
  });
  it('класс по CIE', () => {
    expect(cieClass(100)).toBe('direct');
    expect(cieClass(75)).toBe('semiDirect');
    expect(cieClass(50)).toBe('generalDiffuse');
    expect(cieClass(20)).toBe('semiIndirect');
    expect(cieClass(5)).toBe('indirect');
  });
});

describe('коэффициенты DR (строка LDT, геометрия CIE 52)', () => {
  it('узкий пучок — DR = 1 для всех k', () => {
    const p = makeC(cosN(200), { symmetry: 'axial', gStep: 0.5 });
    directRatios(p).forEach((v) => expect(v).toBeGreaterThanOrEqual(0.999));
  });
  it('ламберт — численное интегрирование по плоскости (±0,003)', () => {
    // независимый расчёт: сетка 600 × 600 по рабочей плоскости, E = I·cos³γ / H²
    const exp = [0.2847, 0.3627, 0.4368, 0.5081, 0.5657, 0.6519, 0.7115, 0.7551, 0.8087, 0.8431];
    const p = makeC(lambert, { symmetry: 'axial', gStep: 0.5 });
    directRatios(p).forEach((v, i) => expect(Math.abs(v - exp[i])).toBeLessThanOrEqual(0.003));
  });
  it('растут с индексом помещения; не зависят от потока', () => {
    const p = makeC(cosN(2), { symmetry: 'axial', gStep: 1 });
    const a = directRatios(p);
    for (let i = 1; i < 10; i++) expect(a[i]).toBeGreaterThan(a[i - 1]);
    const q = { ...p, candela: p.candela.map((r) => r.map((v) => v * 7)) };
    expect(directRatios(q)).toEqual(a);
  });
  it('несимметричный: одинаково для осевой и полной сетки того же тела', () => {
    const f = cosN(3);
    const ax = directRatios(makeC(f, { symmetry: 'axial', gStep: 1 }));
    const full = directRatios(makeC(f, { symmetry: 'none', cStep: 15, gStep: 1 }));
    full.forEach((v, i) => expect(Math.abs(v - ax[i])).toBeLessThanOrEqual(0.002));
  });
  it('запись LDT: строка DR по данным, даже если в исходнике нули', () => {
    const src = readFileSync('tests/fixtures/ugr/sample_01.ldt');
    const p = parseFile(new Uint8Array(src), 'sample_01.ldt').photometry;
    expect(p.ldt!.directRatios.every((x) => x === 0)).toBe(true);
    const back = parseLDT(writeLDT(p).text).photometry;
    const exp = directRatios(summarize(p).asC);
    expect(back.ldt!.directRatios).toEqual(exp);
    expect(exp[0]).toBeGreaterThan(0.3);
  });
});

describe('угол луча и поля', () => {
  it('cosⁿ: луч = 2·arccos(0,5^(1/n)), поле — от 10 % (±0,5°)', () => {
    for (const n of [1, 4, 20]) {
      const p = makeC(cosN(n), { symmetry: 'axial', gStep: 0.5 });
      const [a] = beamAngles(p);
      expect(Math.abs(a.beam! - 2 * Math.acos(0.5 ** (1 / n)) / RAD)).toBeLessThan(0.5);
      expect(Math.abs(a.field! - 2 * Math.acos(0.1 ** (1 / n)) / RAD)).toBeLessThan(0.5);
      // одиночный максимум по оси: CIE = IES
      expect(beamAngles(p, 'cie')[0]).toEqual(a);
    }
  });
  it('«крыло летучей мыши»: по CIE шире, чем по IES', () => {
    // максимум при γ ≈ 35°, по оси — 60 % максимума
    const bat = (_c: number, g: number) => (g < 90 ? 600 + 400 * Math.sin(2 * g * RAD) ** 2 - 1000 * Math.max(0, (g - 45) / 45) ** 2 * 1 : 0);
    const p = makeC((c, g) => Math.max(0, bat(c, g)), { symmetry: 'axial', gStep: 1 });
    const ies = beamAngles(p, 'ies')[0];
    const cie = beamAngles(p, 'cie')[0];
    expect(cie.beam!).toBeGreaterThan(ies.beam!);
  });
});

const dir = 'tests/fixtures/ugr/';
const load = (id: string) => summarize(parseFile(new Uint8Array(readFileSync(`${dir}sample_${id}.ldt`)), `sample_${id}.ldt`).photometry).asC;
const ref = (name: string) =>
  readFileSync(dir + name, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(',').map((x) => (x.startsWith('<') ? NaN : Number(x))));
function dev(t: UgrTable, r: number[][]): { max: number; mean: number } {
  let max = 0;
  let s = 0;
  let n = 0;
  r.forEach((row, i) =>
    row.forEach((v, j) => {
      const c = t.values[i][j];
      if (!Number.isFinite(v) || c == null) return;
      const d = Math.abs(c - v);
      max = Math.max(max, d);
      s += d;
      n++;
    }),
  );
  return { max, mean: s / n };
}

describe('UGR (CIE 117 / CIE 190)', () => {
  it('индекс Гута: узлы таблицы и пустые клетки', () => {
    expect(guthIndex(0, 0)).toBeCloseTo(1, 9);
    expect(guthIndex(1, 1)).toBeCloseTo(7, 9);
    expect(guthIndex(0.05, 0)).toBeCloseTo(1.13, 9);
    expect(guthIndex(1.85, 0)).toBeNaN();
  });
  it('пример CIE 190 (SHR 1): расхождение ≤ 0,2, в среднем ≤ 0,1', () => {
    const t = ugrTable(load('11'), { shr: 1 }) as UgrTable;
    const d = dev(t, ref('ugr_table_11_cie190.csv'));
    expect(d.max).toBeLessThanOrEqual(0.2);
    expect(d.mean).toBeLessThanOrEqual(0.1);
  });
  const ids = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11'];
  it.each(ids)('образец %s против Relux (SHR 0,25): ≤ 0,4, в среднем ≤ 0,25', (id) => {
    const t = ugrTable(load(id)) as UgrTable;
    const d = dev(t, ref(`ugr_table_${id}_Relux.csv`));
    expect(d.max).toBeLessThanOrEqual(0.4);
    expect(d.mean).toBeLessThanOrEqual(0.25);
  });
  it.each(ids)('образец %s против DIALux: ≤ 1,1 (DIALux занижает малые помещения)', (id) => {
    const t = ugrTable(load(id)) as UgrTable;
    expect(dev(t, ref(`ugr_table_${id}_Dialux.csv`)).max).toBeLessThanOrEqual(1.1);
  });
  it('нет светящей части — ошибка, а не число', () => {
    const p = makeC(lambert, { symmetry: 'axial' });
    p.luminous = { shape: 'point', length: 0, width: 0, height: 0 };
    expect(ugrTable(p)).toBe('noLuminousArea');
    expect(luminanceTable(p)).toBeNull();
  });
  it('UGR растёт на 8·lg2 ≈ 2,4 при удвоении потока', () => {
    const p = load('03');
    const q = { ...p, candela: p.candela.map((r) => r.map((v) => v * 2)) };
    const a = ugrTable(p) as UgrTable;
    const b = ugrTable(q) as UgrTable;
    expect(b.ref.crosswise! - a.ref.crosswise!).toBeCloseTo(8 * Math.log10(2), 6);
  });
  it('таблица яркости 65…85°: ламберт — одинаковая яркость дна', () => {
    const p = makeC(lambert, { symmetry: 'axial', gStep: 1 });
    p.luminous = { shape: 'rect', length: 1000, width: 100, height: 0 };
    const t = luminanceTable(p)!;
    expect(t.values[0][0]).toBeCloseTo(1000 / 0.1, 3);
    expect(t.values[5][4]).toBeCloseTo(1000 / 0.1, 3);
  });
});
