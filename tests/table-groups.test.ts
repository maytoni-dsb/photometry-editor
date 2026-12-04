// v0.33: комплектация в таблице «По таблице» — группы, наследование, лампы из каталога.
import { describe, expect, it } from 'vitest';
import { summarize } from '../src/core/index';
import {
  applyRow,
  cell,
  colIdx,
  groupIndex,
  groupSources,
  fluxOfGroups,
  lorOfGroups,
  maxPlane,
  maxRotation,
  measuresOf,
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
  refreshLamps,
  refreshMeasures,
  measureIndex,
  parseMeasure,
  cctFromCatalog,
  pickMeasure,
  sortGroups,
  splitArticle,
  substituteLamps,
  syncGroups,
} from '../src/batch/table-groups';
import { savePlan } from '../src/batch/sources';
import { readXlsx, writeXlsx } from '../src/batch/xlsx-read';
import { asym, lambert, makeC } from './helpers';

describe('артикул', () => {
  it('разбор и сборка', () => {
    expect(splitArticle('DL150 + Lens-M + Honey @ 3000K')).toEqual({ base: 'DL150', parts: ['Lens-M', 'Honey'], mode: '3000K', measure: '' });
    expect(splitArticle('DL150')).toEqual({ base: 'DL150', parts: [], mode: '', measure: '' });
    // v0.41: измерение «~ угол» — строка группы своего артикула
    expect(splitArticle('DL002-GU10-02-W ~ 120 + Honeycomb')).toEqual({ base: 'DL002-GU10-02-W', parts: ['Honeycomb'], mode: '', measure: '120' });
    expect(splitArticle('DL094-GU10-W~24°')).toMatchObject({ base: 'DL094-GU10-W', measure: '24' });
    expect(joinArticle({ base: 'A', parts: ['Lens'], mode: '', measure: '38' })).toBe('A ~ 38 + Lens');
    expect(joinArticle({ base: 'A', parts: ['L1', ''], mode: '' })).toBe('A + L1');
    expect(joinArticle({ base: 'A', parts: [], mode: '4000K' })).toBe('A @ 4000K');
    expect(parseMeasure('DL094-GU10-W ~ 36')).toEqual({ base: 'DL094-GU10-W', angle: 36, acc: [] });
    expect(parseMeasure('DL094-GU10-W~24°')).toEqual({ base: 'DL094-GU10-W', angle: 24, acc: [] });
    expect(parseMeasure('DL094-GU10-W')).toBeNull();
    expect(parseMeasure('DL002-GU10-02-W ~ 120 + Honeycomb')).toEqual({ base: 'DL002-GU10-02-W', angle: 120, acc: ['Honeycomb'] });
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
    expect(t.rows.map((_, r) => cell(t, r, 'LuminaireNumber'))).toEqual(['DL150', 'DL150 + Lens-M', 'DL150 + Lens-S']);
    expect(cell(t, 2, 'LuminaireLength')).toBe('0.07');
    expect(cell(t, 2, 'LuminaireName')).toBe('Sample');
    expect(t.diverged?.[2]).toMatchObject({ luminairelength: '0.072' });
    expect(t.rows.map((_, r) => cell(t, r, 'ID'))).toEqual(['1', '2', '3']);
    const plans = planTable(t, groupIndex(groups));
    expect(plans[2].status).toBe('warning');
    expect(plans[2].messages.map((m) => m.code)).toContain('groupDiff');
    expect(plans[1].status).toBe('ok');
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
    // порядок — как в загруженной таблице; строки только из файлов — после, в своей группе
    expect(m.rows.map((_, r) => cell(m, r, 'LuminaireNumber'))).toEqual(['DL150', 'DL150 + Lens-M', 'DL150 + Lens-X', 'DL150 + Lens-S']);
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

describe('v0.34', () => {
  it('порядок по умолчанию: группы по артикулу, внутри — без комплектации, режимы, комплектация', () => {
    const t = tableFromCells([
      ['LuminaireNumber'],
      ['B + Lens-10'],
      ['A @ 4000K'],
      ['B'],
      ['B + Lens-9'],
      ['A @ 3000K'],
      ['B @ 3000K'],
    ]);
    const s = sortGroups(t);
    expect(s.rows.map((r) => r[0])).toEqual(['A @ 3000K', 'A @ 4000K', 'B', 'B @ 3000K', 'B + Lens-9', 'B + Lens-10']);
  });

  it('колонка LOR из таблицы v0.33 читается как LightOutputRatio', () => {
    const t = tableFromCells([['LuminaireNumber', 'LOR'], ['A', '0.8']]);
    expect(cell(t, 0, 'LightOutputRatio')).toBe('0.8');
  });

  it('CCT из каталога: RGB / MIX — пусто', () => {
    expect(cctFromCatalog('RGB')).toBe('');
    expect(cctFromCatalog('GRB MIX')).toBe('');
    expect(cctFromCatalog('4000K')).toBe('4000');
    expect(cctFromCatalog('2700 K')).toBe('2700');
  });

  it('v0.42: измерение — только того же угла (±0,5°) и набора комплектующих', () => {
    const ms = measureIndex(['l ~ 36', 'l ~ 60', 'l ~ 120 + honeycomb']).get('l')!;
    expect(ms.map((m) => m.accKey)).toEqual(['', '', 'honeycomb']);
    expect(pickMeasure(ms, 36, '')).toMatchObject({ exact: true, m: { angle: 36 } });
    expect(pickMeasure(ms, 36.4, '')).toMatchObject({ m: { angle: 36 } });
    expect(pickMeasure(ms, 38, '')).toMatchObject({ m: null, reason: 'noAngle' });
    expect(pickMeasure(ms, 120, 'honeycomb')).toMatchObject({ m: { angle: 120 } });
    expect(pickMeasure(ms, 36, 'honeycomb')).toMatchObject({ m: null, reason: 'noAngle' });
    expect(pickMeasure(ms, 36, 'lens')).toMatchObject({ m: null, reason: 'noSet' });
  });

  it('светильник под лампу с комплектующими: строки «лампа × набор», измерение своего набора', () => {
    const files: SourceFile[] = [
      { name: 'DL002-GU10-02-W ~ 36.ldt', fmt: 'ldt', photometry: measure(0.8, 500) },
      { name: 'DL002-GU10-02-W ~ 36 + Honeycomb.ldt', fmt: 'ldt', photometry: measure(0.6, 500) },
    ];
    const groups = groupSources(files);
    const cat = catalogFromCells([
      ['Артикул', 'Цоколь', 'Поток', 'ЦТ', 'Угол'],
      ['GU10-A', 'GU10', '400', '3000', '36'],
      ['GU10-RGB', 'GU10', '300', 'RGB', '36'],
    ]);
    const t = tableFromSources(groups, cat);
    expect(t.rows.map((_, r) => cell(t, r, 'LuminaireNumber'))).toEqual([
      'DL002-GU10-02-W',
      'DL002-GU10-02-W ~ 36',
      'DL002-GU10-02-W ~ 36 + Honeycomb',
      'DL002-GU10-02-W + GU10-A',
      'DL002-GU10-02-W + GU10-A + Honeycomb',
      'DL002-GU10-02-W + GU10-RGB',
      'DL002-GU10-02-W + GU10-RGB + Honeycomb',
    ]);
    const plans = planTable(t, groupIndex(groups), cat);
    expect(plans.map((p) => p.status)).toEqual(['base', 'base', 'base', 'ok', 'ok', 'ok', 'ok']);
    expect(plans[4].sourceKey).toBe('dl002-gu10-02-w ~ 36 + honeycomb');
    expect(cell(t, 4, 'LightOutputRatio')).toBe('0.6');
    expect(cell(t, 4, 'LuminousFlux')).toBe('240');
    expect(cell(t, 5, 'CCT')).toBe('');
  });
});

describe('v0.35: направление максимума', () => {
  // волвошер: максимум в плоскости C180 (наклон 40°), длинный корпус вдоль X
  const ww = (c: number, g: number) => (g <= 90 ? (100 + 80 * Math.cos(((c - 180) * Math.PI) / 180)) * Math.exp(-(((g - 40) / 25) ** 2)) : 0);
  it('плоскость максимума и поворот кратно 90°', () => {
    const p = makeC(ww, { cStep: 15, gStep: 5 });
    expect(maxPlane(p)).toMatchObject({ c: 180, q: 180, off: 0 });
    expect(maxRotation(p, '0')).toBe(180);
    expect(maxRotation(p, '90')).toBe(270);
    expect(maxRotation(p, '')).toBe(0);
    const ax = makeC((_c, g) => Math.cos((g * Math.PI) / 180), { symmetry: 'axial' });
    expect(maxRotation(ax, '0')).toBe(0);
  });

  it('applyRow: поворот до симметрирования, корпус — вместе со светом', () => {
    const p = makeC(ww, { cStep: 15, gStep: 5 });
    p.luminaire = { shape: 'rect', length: 1000, width: 100, height: 50 };
    const t = tableFromCells([
      ['LuminaireNumber', 'LuminousFlux', 'MaxDirection', 'SymmetryIndicator', 'LuminaireLength', 'LuminaireWidth'],
      ['WW', '1000', '90', '3', '1', '0.1'],
    ]);
    const q = applyRow(p, t, 0, 0).photometry;
    expect(maxPlane(q)?.q).toBe(90);
    expect(q.luminaire.length).toBeCloseTo(100, 6);
    expect(q.luminaire.width).toBeCloseTo(1000, 6);
    const plans = planTable(t, new Map([['ww', { ldt: 'WW.ldt' }]]), null, () => makeC((c, g) => ww(c - 20, g), { cStep: 5, gStep: 5 }));
    expect(plans[0].messages.map((m) => m.code)).toContain('maxOffQuadrant');
    const bad = tableFromCells([['LuminaireNumber', 'LuminousFlux', 'MaxDirection'], ['WW', '1000', '45']]);
    expect(planTable(bad, new Map([['ww', { ldt: 'WW.ldt' }]]))[0].messages.map((m) => m.code)).toContain('badMaxDir');
  });
});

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
    // v0.41: светильник под лампу + строка на каждое измерение (угол из имени, КПД файла; в результат не пишутся)
    expect(t0.rows.map((_, r) => cell(t0, r, 'LuminaireNumber'))).toEqual(['DL094-GU10-W', 'DL094-GU10-W ~ 36', 'DL094-GU10-W ~ 60']);
    expect(cell(t0, 0, 'LampSocket')).toBe('GU10');
    expect(cell(t0, 0, 'LuminousFlux')).toBe('');
    expect(cell(t0, 2, 'LampBeamAngle')).toBe('60');
    expect(cell(t0, 2, 'LightOutputRatio')).toBe('0.76');
    const p0 = planTable(t0, groupIndex(groups));
    expect(p0.map((p) => p.status)).toEqual(['base', 'base', 'base']);
    expect(p0.map((p) => p.kind)).toEqual(['lampHead', 'measure', 'measure']);
    expect(p0[2].source).toBe('DL094-GU10-W ~ 60.ldt');
    expect(p0[2].outputs).toHaveLength(0);

    const t = tableFromSources(groups, CATALOG);
    const arts = t.rows.map((_, r) => cell(t, r, 'LuminaireNumber'));
    // порядок по умолчанию: светильник, измерения, лампы по артикулу; лампа 24° без измерения не подставляется (v0.42)
    expect(arts).toEqual(['DL094-GU10-W', 'DL094-GU10-W ~ 36', 'DL094-GU10-W ~ 60', 'DL094-GU10-W + GU10-5W-3K-36', 'DL094-GU10-W + GU10-7W-4K-60']);
    expect(cell(t, 3, 'LightOutputRatio')).toBe('0.83');
    expect(cell(t, 3, 'LuminousFlux')).toBe('332');
    expect(cell(t, 4, 'LuminousFlux')).toBe('456');
    expect(cell(t, 3, 'LuminaireLength')).toBe('0.094'); // общее поле от светильника
    const plans = planTable(t, groupIndex(groups), CATALOG);
    expect(plans.map((p) => p.status)).toEqual(['base', 'base', 'base', 'ok', 'ok']);
    expect(plans[3].sourceKey).toBe('dl094-gu10-w ~ 36');

    // файл лампы: поток лампы из каталога, КПД измерения
    const src = groups.get('dl094-gu10-w ~ 60')!.ldt!.photometry;
    const q = applyRow(src, t, 4, 0).photometry;
    expect(q.absolute).toBe(false);
    expect(q.lamps[0].flux).toBeCloseTo(600, 3);
    expect(summarize(q).lor).toBeCloseTo(76, 1);
    expect(q.lamps[0].type).toBe('GU10-7W-4K-60');
  });

  it('v0.41: абсолютные измерения без цоколя в имени — строки измерений, ✕ «нет цоколя», у ламп ✕ «нет КПД»', () => {
    const abs = (a: number) => {
      const p = measure(0.8, 500);
      p.absolute = true;
      p.lamps = [{ count: 1, flux: null, type: 'LED', cct: '', cri: '', watts: null }];
      p.meta.luminaireName = `Name ${a}`;
      return p;
    };
    const files: SourceFile[] = [
      { name: 'DL042-01-RD-W ~ 100.ldt', fmt: 'ldt', photometry: abs(100) },
      { name: 'DL042-01-RD-W ~ 38.ldt', fmt: 'ldt', photometry: abs(38) },
    ];
    const groups = groupSources(files);
    let t = tableFromSources(groups, CATALOG);
    expect(t.rows.map((_, r) => cell(t, r, 'LuminaireNumber'))).toEqual(['DL042-01-RD-W', 'DL042-01-RD-W ~ 38', 'DL042-01-RD-W ~ 100']);
    expect(t.rows.map((_, r) => cell(t, r, 'LampBeamAngle'))).toEqual(['', '38', '100']);
    let plans = planTable(t, groupIndex(groups), CATALOG);
    expect(plans[0].messages.filter((m) => m.level === 'error').map((m) => m.code)).toEqual(['needSocket']);
    // измерения в результат не пишутся: расхождение названия в файлах — не предупреждение (только «нет потока лампы»)
    expect(plans.slice(1).map((p) => p.messages.filter((m) => m.level !== 'info').map((m) => m.code))).toEqual([['noLampFlux'], ['noLampFlux']]);
    // цоколь вписан → лампы подставляются, КПД нет (абсолютная фотометрия) — понятная ошибка, без ошибки потока
    t = { ...t, rows: t.rows.map((r, i) => (i === 0 ? r.map((x, j) => (j === colIdx(t, 'LampSocket') ? 'GU10' : x)) : r)) };
    const cat = catalogFromCells([
      ['Article', 'Socket', 'Flux', 'Angle', 'CCT'],
      ['G38-3K', 'GU10', '600', '38', '3000'],
      ['G38-4K', 'GU10', '650', '38', '4000'],
      ['G24', 'GU10', '500', '24', '3000'],
      ['G100', 'GU10', '700', '100', '3000'],
    ]);
    const r = substituteLamps(syncGroups(t), cat, measuresOf(groups));
    t = r.table;
    // лампы без измерения своего угла (24°) не подставляются
    expect(r.skipped).toBe(1);
    expect(t.rows.map((_, i) => cell(t, i, 'LuminaireNumber')).filter((a) => a.includes(' + '))).toEqual([
      'DL042-01-RD-W + G38-3K',
      'DL042-01-RD-W + G38-4K',
      'DL042-01-RD-W + G100',
    ]);
    plans = planTable(t, groupIndex(groups), cat);
    expect(plans[0].messages.find((m) => m.code === 'lampsSkipped')?.params).toMatchObject({ list: '24° (1)' });
    const lamp = plans.find((p) => p.article === 'DL042-01-RD-W + G38-3K')!;
    expect(lamp.sourceKey).toBe('dl042-01-rd-w ~ 38');
    expect(lamp.messages.filter((m) => m.level === 'error').map((m) => m.code)).toEqual(['noLor']);
    // поток лампы измерения из протокола → КПД измерения → КПД и поток строк ламп того же угла
    const fluxOf = fluxOfGroups(groups);
    const lab = (fluxOf('dl042-01-rd-w ~ 38') ?? 0) / 0.8;
    const r38 = t.rows.findIndex((_, i) => cell(t, i, 'LuminaireNumber') === 'DL042-01-RD-W ~ 38');
    t = { ...t, rows: t.rows.map((row, i) => (i === r38 ? row.map((x, j) => (j === colIdx(t, 'MeasuredLampFlux') ? String(lab) : x)) : row)) };
    t = refreshLamps(refreshMeasures(t, lorOfGroups(groups), fluxOf), cat, measuresOf(groups));
    expect(cell(t, r38, 'LightOutputRatio')).toBe('0.8');
    const i3 = t.rows.findIndex((_, i) => cell(t, i, 'LuminaireNumber') === 'DL042-01-RD-W + G38-4K');
    expect(cell(t, i3, 'LightOutputRatio')).toBe('0.8');
    expect(cell(t, i3, 'LuminousFlux')).toBe('520');
    expect(cell(t, i3, 'CCT')).toBe('4000');
    plans = planTable(t, groupIndex(groups), cat);
    expect(plans[r38].status).toBe('base');
    expect(plans[i3].status).toBe('ok');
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
