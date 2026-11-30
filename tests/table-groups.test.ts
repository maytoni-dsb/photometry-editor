// v0.33: комплектация в таблице «По таблице» — группы, наследование, лампы из каталога.
import { describe, expect, it } from 'vitest';
import { summarize } from '../src/core/index';
import {
  applyRow,
  cell,
  colIdx,
  groupIndex,
  groupSources,
  lorOfGroups,
  mergeTable,
  planTable,
  tableForSave,
  tableFromCells,
  tableFromSources,
  type ImportTable,
  type SourceFile,
} from '../src/batch/import-table';
import {
  catalogFromCells,
  joinArticle,
  lampCells,
  measureIndex,
  parseMeasure,
  splitArticle,
  substituteLamps,
  syncGroups,
} from '../src/batch/table-groups';
import { savePlan } from '../src/batch/sources';
import { readXlsx, writeXlsx } from '../src/batch/xlsx-read';
import { asym, lambert, makeC } from './helpers';

describe('артикул', () => {
  it('разбор и сборка', () => {
    expect(splitArticle('DL150 + Lens-M + Honey @ 3000K')).toEqual({ base: 'DL150', parts: ['Lens-M', 'Honey'], mode: '3000K' });
    expect(splitArticle('DL150')).toEqual({ base: 'DL150', parts: [], mode: '' });
    expect(joinArticle({ base: 'A', parts: ['L1', ''], mode: '' })).toBe('A + L1');
    expect(joinArticle({ base: 'A', parts: [], mode: '4000K' })).toBe('A @ 4000K');
    expect(parseMeasure('DL094-GU10-W ~ 36')).toEqual({ base: 'DL094-GU10-W', angle: 36 });
    expect(parseMeasure('DL094-GU10-W~24°')).toEqual({ base: 'DL094-GU10-W', angle: 24 });
    expect(parseMeasure('DL094-GU10-W')).toBeNull();
  });
});

function ledFiles(): SourceFile[] {
  const a = makeC(asym, { cStep: 15, gStep: 5 });
  a.luminaire = { shape: 'circle', length: 70, width: 0, height: 2 };
  a.meta.luminaireName = 'Sample';
  const b = structuredClone(a);
  b.luminaire = { shape: 'circle', length: 72, width: 0, height: 2 }; // расходится с первой строкой
  b.meta.luminaireName = 'Other';
  const c = structuredClone(a);
  return [
    { name: 'DL150 + Lens-S.ldt', fmt: 'ldt', photometry: b },
    { name: 'DL150.ldt', fmt: 'ldt', photometry: a },
    { name: 'DL150 + Lens-M.ldt', fmt: 'ldt', photometry: c },
  ];
}

describe('группы', () => {
  it('строки группы подряд, первая — без комплектации; общие поля из неё, расхождение — предупреждение', () => {
    const groups = groupSources(ledFiles());
    const t = tableFromSources(groups);
    expect(t.rows.map((_, r) => cell(t, r, 'LuminaireNumber'))).toEqual(['DL150', 'DL150 + Lens-S', 'DL150 + Lens-M']);
    expect(cell(t, 1, 'LuminaireLength')).toBe('0.07');
    expect(cell(t, 1, 'LuminaireName')).toBe('Sample');
    expect(t.rows.map((_, r) => cell(t, r, 'ID'))).toEqual(['1', '2', '3']);
    const plans = planTable(t, groupIndex(groups));
    expect(plans[1].status).toBe('warning');
    expect(plans[1].messages.map((m) => m.code)).toContain('groupDiff');
    expect(plans[2].status).toBe('ok');
  });

  it('правка первой строки расходится по группе, отвязанная ячейка — нет', () => {
    const t0 = tableFromSources(groupSources(ledFiles()));
    const L = colIdx(t0, 'LuminaireLength');
    const t1: ImportTable = { ...t0, unlinked: t0.rows.map((_, r) => (r === 2 ? ['luminairelength'] : [])) };
    t1.rows = t1.rows.map((row, r) => row.map((x, j) => (j === L ? (r === 0 ? '0.09' : r === 2 ? '0.05' : x) : x)));
    const t = syncGroups(t1);
    expect([0, 1, 2].map((r) => cell(t, r, 'LuminaireLength'))).toEqual(['0.09', '0.09', '0.05']);
  });

  it('xlsx: формулы на первую строку; загрузка — несовпадающие значения отвязаны', () => {
    const t = tableFromSources(groupSources(ledFiles()));
    const L = colIdx(t, 'LuminaireLength');
    const s = tableForSave(t);
    const col = String.fromCharCode(65 + L);
    expect(s.formulas.get(`${col}3`)).toBe(`IF(${col}$2="","",${col}$2)`);
    expect(s.grey.has(`${col}3`)).toBe(true);
    expect(s.formulas.has(`${col}2`)).toBe(false);
    expect(s.cells[1][colIdx(t, 'Company')]).toBe('MAYTONI GmbH');
    const loaded = tableFromCells([
      ['LuminaireNumber', 'LuminaireLength', 'LuminousFlux'],
      ['DL150', '0.07', ''],
      ['DL150 + Lens-M', '0.08', ''],
      ['DL150 + Lens-X', '0.07', '500'],
    ]);
    const m = mergeTable(t, loaded).table;
    const ri = m.rows.findIndex((_, r) => cell(m, r, 'LuminaireNumber') === 'DL150 + Lens-M');
    expect(m.unlinked?.[ri]).toContain('luminairelength');
    expect(cell(m, ri, 'LuminaireLength')).toBe('0.08');
    // новая строка — в своей группе, сразу после остальных
    expect(cell(m, 3, 'LuminaireNumber')).toBe('DL150 + Lens-X');
  });
});

/** Измерение лампового светильника: относительная фотометрия, КПД = lor. */
function measure(lor: number, lampFlux: number) {
  const p = makeC(lambert, { cStep: 30, gStep: 5, flux: lampFlux });
  const k = (lampFlux * lor) / summarize(p).flux.total;
  p.candela = p.candela.map((r) => r.map((x) => x * k));
  p.luminaire = { shape: 'circle', length: 94, width: 0, height: 100 };
  p.lamps[0].type = 'GU10';
  return p;
}

const CATALOG = catalogFromCells([
  ['Артикул', 'Цоколь', 'Поток, лм', 'ЦТ', 'CRI', 'Мощность, Вт', 'Угол'],
  ['GU10-5W-3K-36', 'GU10', '400', '3000', '80', '5', '36'],
  ['GU10-7W-4K-60', 'GU10', '600', '4000K', '90', '7', '60°'],
  ['GU10-5W-3K-24', 'GU10', '380', '3000', '80', '5', '24'],
  ['E27-10W', 'E27', '1000', '3000', '80', '10', ''],
]);

describe('xlsx туда и обратно', () => {
  it('формулы читаются значениями, отвязанная ячейка остаётся отвязанной', async () => {
    const t0 = tableFromSources(groupSources(ledFiles()));
    const W = colIdx(t0, 'LuminaireWidth');
    const t: ImportTable = { ...t0, unlinked: t0.rows.map((_, r) => (r === 2 ? ['luminairewidth'] : [])) };
    t.rows = t.rows.map((row, r) => (r === 2 ? row.map((x, j) => (j === W ? '0.05' : x)) : row));
    const s = tableForSave(t);
    const bytes = await writeXlsx(s.cells, { sheetName: 'ImportData', formulas: s.formulas, grey: s.grey });
    const { sheets } = await readXlsx(bytes);
    const back = tableFromCells(sheets[0].rows);
    expect(cell(back, 1, 'LuminaireLength')).toBe('0.07');
    expect(cell(back, 1, 'TypeIndicator')).toBe('');
    const m = mergeTable(tableFromSources(groupSources(ledFiles())), back).table;
    expect(m.unlinked?.[2]).toEqual(['luminairewidth']);
    expect(m.unlinked?.[1]).toEqual([]);
  });
});

describe('лампы', () => {
  it('каталог: русские заголовки', () => {
    expect(CATALOG).toHaveLength(4);
    expect(CATALOG[1]).toMatchObject({ article: 'GU10-7W-4K-60', socket: 'GU10', flux: 600, cct: '4000', angle: 60, watts: 7 });
  });

  it('измерения «~ угол» → светильник под лампу, лампы из каталога, поток = поток лампы × КПД', () => {
    const files: SourceFile[] = [
      { name: 'DL094-GU10-W ~ 36.ldt', fmt: 'ldt', photometry: measure(0.83, 500) },
      { name: 'DL094-GU10-W ~ 60.ldt', fmt: 'ldt', photometry: measure(0.76, 500) },
    ];
    const groups = groupSources(files);
    const t0 = tableFromSources(groups);
    expect(t0.rows).toHaveLength(1);
    expect(cell(t0, 0, 'LampSocket')).toBe('GU10');
    expect(cell(t0, 0, 'LuminousFlux')).toBe('');
    expect(planTable(t0, groupIndex(groups))[0].status).toBe('base');

    const t = tableFromSources(groups, CATALOG);
    const arts = t.rows.map((_, r) => cell(t, r, 'LuminaireNumber'));
    expect(arts).toEqual(['DL094-GU10-W', 'DL094-GU10-W + GU10-5W-3K-36', 'DL094-GU10-W + GU10-7W-4K-60', 'DL094-GU10-W + GU10-5W-3K-24']);
    expect(cell(t, 1, 'LOR')).toBe('0.83');
    expect(cell(t, 1, 'LuminousFlux')).toBe('332');
    expect(cell(t, 2, 'LuminousFlux')).toBe('456');
    expect(cell(t, 1, 'LuminaireLength')).toBe('0.094'); // общее поле от светильника
    const plans = planTable(t, groupIndex(groups));
    expect(plans.map((p) => p.status)).toEqual(['base', 'ok', 'ok', 'warning']);
    expect(plans[3].messages.map((m) => m.code)).toContain('nearestAngle');
    expect(plans[3].sourceKey).toBe('dl094-gu10-w ~ 36');

    // файл лампы: поток лампы из каталога, КПД измерения
    const src = groups.get('dl094-gu10-w ~ 60')!.ldt!.photometry;
    const q = applyRow(src, t, 2, 0).photometry;
    expect(q.absolute).toBe(false);
    expect(q.lamps[0].flux).toBeCloseTo(600, 3);
    expect(summarize(q).lor).toBeCloseTo(76, 1);
    expect(q.lamps[0].type).toBe('GU10-7W-4K-60');
  });

  it('КПД по углу: разные значения у ламп одного угла — ошибка', () => {
    const files: SourceFile[] = [{ name: 'L ~ 36.ldt', fmt: 'ldt', photometry: measure(0.8, 500) }];
    const groups = groupSources(files);
    let t = tableFromSources(groups);
    t = { ...t, rows: t.rows.map((r) => r.map((x, j) => (j === colIdx(t, 'LampSocket') ? 'GU10' : x))) };
    const cat = catalogFromCells([
      ['Article', 'Socket', 'Flux', 'Angle'],
      ['A36', 'GU10', '400', '36'],
      ['B36', 'GU10', '500', '36'],
    ]);
    t = substituteLamps(t, cat, measureIndex(groups.keys()), lorOfGroups(groups)).table;
    expect(planTable(t, groupIndex(groups)).filter((p) => p.status === 'error')).toHaveLength(0);
    const lor = colIdx(t, 'LOR');
    t = { ...t, rows: t.rows.map((r, i) => (i === 2 ? r.map((x, j) => (j === lor ? '0.7' : x)) : r)) };
    t = lampCells(t, 2, cat, measureIndex(groups.keys()), lorOfGroups(groups));
    expect(cell(t, 2, 'LuminousFlux')).toBe('350');
    const plans = planTable(t, groupIndex(groups));
    expect(plans[1].messages.map((m) => m.code)).toContain('lorMismatch');
    expect(plans[2].status).toBe('error');
  });

  it('«Сохранить как»: лампа через « + », режим через « @ »', () => {
    const p = makeC(lambert, { cStep: 30, gStep: 10, flux: 1000 });
    p.lamps = [
      { count: 1, flux: 1000, type: 'LED / L1', cct: '3000', cri: '', watts: 5 },
      { count: 1, flux: 500, type: 'LED / L2', cct: '3000', cri: '', watts: 5 },
    ];
    const plan = savePlan(p, 'ART', { ies: true, ldt: false, iesMode: 'each', ldtMode: 'one', source: 0 });
    expect(plan.map((x) => x.base)).toEqual(['ART + L1', 'ART + L2']);
  });
});
