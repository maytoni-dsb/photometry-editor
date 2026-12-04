// Режимы пакета v0.43: светодиодные (строго файл на строку, несколько ЦТ) и ламповые (этап 1 → этап 2).
import { describe, expect, it } from 'vitest';
import { summarize } from '../src/core/index';
import { applyRow, cell, groupIndex, groupPhotometry, groupSources, planTable, tableFromCells, type SourceFile } from '../src/batch/import-table';
import {
  LAMP_COLUMNS,
  kindOfColumns,
  lampStage2,
  lampTableForSave,
  lampTableFromSources,
  ledTableFromSources,
  linkLampTable,
  planLamp,
  syncLamp,
} from '../src/batch/modes';
import { catalogFromCells } from '../src/batch/table-groups';
import { lambert, makeC } from './helpers';

/** Абсолютная фотометрия измерения с потоком светильника `flux`. */
function abs(flux: number) {
  const p = makeC(lambert, { cStep: 30, gStep: 5, flux });
  p.absolute = true;
  p.lamps = [{ count: 1, flux: null, type: 'LED', cct: '', cri: '', watts: null }];
  p.luminaire = { shape: 'circle', length: 63, width: 0, height: 83 };
  const k = flux / summarize(p).flux.total;
  p.candela = p.candela.map((r) => r.map((x) => x * k));
  return p;
}
const ldt = (name: string, flux: number): SourceFile => ({ name, fmt: 'ldt', photometry: abs(flux) });

const CAT = catalogFromCells([
  ['Артикул', 'Цоколь', 'Световой поток, Лм', 'Цветовая температура, K', 'Индекс цветопередачи, Ra', 'Мощность, W', 'Угол рассеивания, °'],
  ['3093', 'GU10', '700', '2700', '85', '8', '38'],
  ['3094', 'GU10', '750', '4000', '85', '8', '38'],
  ['3132', 'GU10', '1000', '3000', '85', '10', '100'],
  ['3001', 'GU10', '500', '3000', '80', '5', '60'],
  ['3233', 'GX53', '800', '4000', '82', '12', '120'],
]);

describe('светодиодные', () => {
  it('строка на файл (без измерений «~ угол»), файл — строго по LuminaireNumber', () => {
    const g = groupSources([ldt('DL058-12W3K-W.ldt', 850), ldt('DL058-12W3K-B.ldt', 840), ldt('DL042 ~ 38.ldt', 600)]);
    const t = ledTableFromSources(g);
    expect(t.rows.map((_, r) => cell(t, r, 'LuminaireNumber'))).toEqual(['DL058-12W3K-B', 'DL058-12W3K-W']);
    expect(cell(t, 0, 'NumberOfLampSets')).toBe('1');
    // артикул без файла — ошибка
    const t2 = { ...t, rows: t.rows.map((r, i) => (i === 1 ? r.map((x) => (x === 'DL058-12W3K-W' ? 'DL058-12W3K-TRS-W' : x)) : r)) };
    const plans = planTable(t2, groupIndex(g));
    expect(plans[0].status).not.toBe('error');
    expect(plans[1].messages.map((m) => m.code)).toContain('noSource');
  });

  it('несколько ЦТ через запятую, пробел или строку при NumberOfLampSets = 1 — по файлу на каждую', () => {
    const g = groupSources([ldt('DL065-12W3-6K-W.ldt', 520)]);
    const t = tableFromCells([
      ['ID', 'Company', 'LuminaireNumber', 'NumberOfLampSets', 'NumberOfLamps', 'LampType', 'LuminousFlux', 'CCT', 'CRI', 'Power'],
      ['1', 'MAYTONI GmbH', 'DL065-12W3-6K-W', '1', '-1', 'LED', '520, 580, 530', '3000\n4000 6000', '90', '12'],
    ]);
    const [p] = planTable(t, groupIndex(g));
    expect(p.status).toBe('ok');
    expect(p.outputs.map((o) => [o.base, o.flux])).toEqual([
      ['DL065-12W3-6K-W @ 3000K', 520],
      ['DL065-12W3-6K-W @ 4000K', 580],
      ['DL065-12W3-6K-W @ 6000K', 530],
    ]);
    const q = applyRow(groupPhotometry(g.get('dl065-12w3-6k-w'))!.photometry, t, 0, 1).photometry;
    expect(q.lamps[0]).toMatchObject({ cct: '4000', cri: '90', watts: 12 });
    expect(summarize(q).flux.total).toBeCloseTo(580, 3);
    expect(q.absolute).toBe(true);
    // разная длина списков — ошибка
    const bad = { ...t, rows: [t.rows[0].map((x, j) => (j === 6 ? '520, 580' : x))] };
    expect(planTable(bad, groupIndex(g))[0].messages.map((m) => m.code)).toContain('listLength');
  });

  it('режим по заголовкам таблицы', () => {
    expect(kindOfColumns(['ID', 'LuminaireNumber', 'CCT'])).toBe('led');
    expect(kindOfColumns(LAMP_COLUMNS)).toBe('lamps');
  });
});

describe('ламповые', () => {
  const files = [ldt('C001CL-GU10-W ~ 38.ldt', 660.8), ldt('C001CL-GU10-W ~ 100.ldt', 805.9), ldt('DL002-GU10-02-W ~ 120.ldt', 1641.85), ldt('DL002-GU10-02-W ~ 38.ldt', 1404.5)];
  const g = groupSources(files);

  it('этап 1 по файлам: светильник и измерения с тем же артикулом, угол из имени, поток — из файла', () => {
    const t = lampTableFromSources(g);
    expect(t.rows.map((_, r) => [cell(t, r, 'LuminaireNumber'), cell(t, r, 'LampBeamAngle'), cell(t, r, 'LuminaireFlux')])).toEqual([
      ['C001CL-GU10-W', '', ''],
      ['C001CL-GU10-W', '38', '660.8'],
      ['C001CL-GU10-W', '100', '805.9'],
      ['DL002-GU10-02-W', '', ''],
      ['DL002-GU10-02-W', '38', '1404.5'],
      ['DL002-GU10-02-W', '120', '1641.85'],
    ]);
    expect(cell(t, 0, 'LampSocket')).toBe('GU10');
    const plans = planLamp(t, g);
    expect(plans.map((p) => p.kind)).toEqual(['lampHead', 'measure', 'measure', 'lampHead', 'measure', 'measure']);
    expect(plans[1].messages.filter((m) => m.level === 'error').map((m) => m.code)).toEqual(['noLampFlux']);
  });

  it('загрузка своей таблицы: связь по углу, исправленный угол — ⚠; КПД = поток / (N × поток ламп)', () => {
    const cells = [
      [...LAMP_COLUMNS],
      ['1', 'MAYTONI GmbH', 'DL002-GU10-02-W', 'Conik', '1', '', '0.063', '0', '0.083', '0.05', '0', 'GU10', '', '', '', '', ''],
      ['2', '', 'DL002-GU10-02-W', '', '', '1', '', '', '', '', '', '', '2', '38', '1404.5', '714.4', ''],
      ['3', '', 'DL002-GU10-02-W', '', '', '1', '', '', '', '', '', '', '2', '100', '1641.85', '936.5', ''],
    ];
    const t = linkLampTable(tableFromCells(cells), g);
    expect(t.files).toEqual(['', 'dl002-gu10-02-w ~ 38', 'dl002-gu10-02-w ~ 120']);
    expect(cell(t, 2, 'LuminaireName')).toBe('Conik'); // поле светильника — в строку измерения
    expect(Number(cell(t, 1, 'LightOutputRatio'))).toBeCloseTo(1404.5 / (2 * 714.4), 4);
    const plans = planLamp(t, g);
    expect(plans[1].status).toBe('ok');
    expect(plans[2].messages.map((m) => m.code)).toContain('angleVsFile');
    expect(plans[2].status).toBe('warning');
    // xlsx: поля светильника и КПД — формулами
    const sv = lampTableForSave(t);
    expect(sv.formulas.get('D3')).toBe('IF(D$2="","",D$2)');
    expect(sv.formulas.get('Q3')).toBe('IF(OR(M3="",O3="",P3=""),"",O3/(M3*P3))');
  });

  it('этап 2: лампы каталога того же цоколя и угла; поток = поток лампы × КПД × N; файл — относительный с КПД', () => {
    const cells = [
      [...LAMP_COLUMNS],
      ['1', 'MAYTONI GmbH', 'C001CL-GU10-W', 'Conik gyps', '1', '', '0.063', '0', '0.083', '0.05', '0', 'GU10', '', '', '', '', ''],
      ['2', '', 'C001CL-GU10-W', '', '', '1', '', '', '', '', '', '', '1', '38', '660.8', '714.4', ''],
      ['3', '', 'C001CL-GU10-W', '', '', '1', '', '', '', '', '', '', '1', '100', '805.9', '936.5', ''],
      ['4', '', 'DL002-GU10-02-W', 'Gyps', '1', '', '0.07', '0', '0.1', '0.05', '0', 'GU10', '', '', '', '', ''],
      ['5', '', 'DL002-GU10-02-W', '', '', '1', '', '', '', '', '', '', '2', '38', '1404.5', '714.4', ''],
    ];
    const t1 = syncLamp(linkLampTable(tableFromCells(cells), g));
    const p1 = planLamp(t1, g);
    const { table: t2, skipped } = lampStage2(t1, p1, CAT);
    expect(t2.rows.map((_, r) => cell(t2, r, 'LuminaireNumber'))).toEqual([
      'C001CL-GU10-W + 3093',
      'C001CL-GU10-W + 3094',
      'C001CL-GU10-W + 3132',
      'DL002-GU10-02-W + 3093',
      'DL002-GU10-02-W + 3094',
    ]);
    // лампы 60° — без измерения своего угла, не подставляются
    expect(skipped.map((s) => [s.article, s.angles.map((a) => `${a.angle}:${a.n}`).join()])).toEqual([
      ['C001CL-GU10-W', '60:1'],
      ['DL002-GU10-02-W', '60:1,100:1'],
    ]);
    const lor38 = 660.8 / 714.4;
    expect(Number(cell(t2, 0, 'LuminousFlux'))).toBeCloseTo(700 * lor38, 1);
    expect([cell(t2, 0, 'LampType'), cell(t2, 0, 'CCT'), cell(t2, 0, 'CRI'), cell(t2, 0, 'Power'), cell(t2, 0, 'NumberOfLampSets')]).toEqual(['LED / 3093', '2700', '85', '8', '1']);
    expect([cell(t2, 0, 'LuminaireName'), cell(t2, 0, 'SymmetryIndicator'), cell(t2, 0, 'LuminaireLength')]).toEqual(['Conik gyps', '1', '0.063']);
    // две лампы: поток и мощность × 2
    const lor2 = 1404.5 / (2 * 714.4);
    expect(Number(cell(t2, 3, 'LuminousFlux'))).toBeCloseTo(700 * lor2 * 2, 1);
    expect([cell(t2, 3, 'NumberOfLamps'), cell(t2, 3, 'Power')]).toEqual(['2', '16']);
    // запуск тем же движком: файл измерения, относительная фотометрия, поток ламп / КПД
    const p2 = planTable(t2, groupIndex(g));
    expect(p2.map((p) => p.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(p2[3].sourceKey).toBe('dl002-gu10-02-w ~ 38');
    const q = applyRow(groupPhotometry(g.get(p2[3].sourceKey!))!.photometry, t2, 3, 0).photometry;
    expect(q.absolute).toBe(false);
    expect(q.lamps[0]).toMatchObject({ count: 2, type: 'LED / 3093', cct: '2700' });
    expect(q.lamps[0].flux).toBeCloseTo(1400, 3);
    expect(summarize(q).flux.total).toBeCloseTo(700 * lor2 * 2, 0);
    expect(summarize(q).lor).toBeCloseTo(lor2 * 100, 1);
  });
});

describe('оформление v0.44: числа LDT и IES совпадают', () => {
  const rawOf = (text: string, n: number) => text.trim().split(/\s+/).slice(-n).map(Number);
  it.each([
    ['относительная (лампы)', false],
    ['абсолютная (LED)', true],
  ])('%s', async (_, absolute) => {
    const { houseIES, houseLDT } = await import('../src/batch/house');
    const { parseFile } = await import('../src/core/index');
    const p = makeC(lambert, { cStep: 30, gStep: 5, flux: 1000 });
    p.symmetry = 'axial';
    if (absolute) {
      p.absolute = true;
      p.lamps = [{ count: 1, flux: null, type: 'LED', cct: '3000', cri: '90', watts: 10 }];
    } else {
      // КПД 0,8: силы света даны для ламп 2 × 600 лм
      const k = (0.8 * 1200) / summarize(p).flux.total;
      p.candela = p.candela.map((r) => r.map((x) => x * k));
      p.lamps = [{ count: 2, flux: 1200, type: 'LED / 3007', cct: '3000', cri: '90', watts: 16 }];
    }
    const ctx = { user: '', version: 'test' };
    const ldt = houseLDT(p, ctx, 'x.ldt');
    const ies = houseIES(p, ctx);
    const n = p.vAngles.length;
    expect(rawOf(ldt, n)).toEqual(rawOf(ies, n));
    const l24 = ldt.split(/\r?\n/)[23];
    expect(l24).toBe(absolute ? '1.000' : '0.8000');
    expect(ldt.split(/\r?\n/)[22]).toBe(absolute ? '100.0' : '80.00');
    const a = parseFile(new TextEncoder().encode(ldt), 'x.ldt').photometry;
    const b = parseFile(new TextEncoder().encode(ies), 'x.ies').photometry;
    const total = absolute ? summarize(p).flux.total : 960;
    expect(summarize(a).flux.total).toBeCloseTo(total, 0);
    expect(summarize(b).flux.total).toBeCloseTo(total, 0);
  });
});
