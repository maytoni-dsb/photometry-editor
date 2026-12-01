// «По таблице» с v0.32: таблица строится по файлам, своя таблица — поверх по артикулу, CSV.
import { describe, expect, it } from 'vitest';
import { summarize, luminaireWatts } from '../src/core/index';
import {
  applyRow,
  cell,
  cellsFromCsv,
  groupIndex,
  groupSources,
  mergeTable,
  planTable,
  tableFromCells,
  tableFromSources,
  tableToCells,
  tableToCsv,
  IMPORT_COLUMNS,
  type SourceFile,
} from '../src/batch/import-table';
import { asym, makeC } from './helpers';

function lamp(flux: number, cct: string, watts: number) {
  return { count: 1, flux, type: 'LED', cct, cri: '90', watts };
}

function sample(): SourceFile[] {
  const a = makeC(asym, { cStep: 15, gStep: 5 });
  a.luminaire = { shape: 'rect', length: 1200, width: 60, height: 50 };
  a.luminous = { shape: 'rect', length: 1150, width: 40, height: 0 };
  a.lamps = [lamp(1000, '3000', 10)];
  a.meta.luminaireName = 'Alpha';
  const b = makeC(asym, { cStep: 15, gStep: 5 });
  b.luminaire = { shape: 'circle', length: 90, width: 0, height: 60 };
  b.lamps = [lamp(500, '3000', 6), lamp(600, '4000', 7)];
  return [
    { name: 'TEST-A.ldt', fmt: 'ldt', photometry: a },
    { name: 'TEST-A.ies', fmt: 'ies', photometry: structuredClone(a) },
    { name: 'TEST-B.ldt', fmt: 'ldt', photometry: b },
  ];
}

describe('таблица по файлам', () => {
  it('пара IES + LDT — одна строка (LDT), размеры в метрах, комплекты списками', () => {
    const groups = groupSources(sample());
    const t = tableFromSources(groups);
    expect(t.rows.length).toBe(2);
    expect(t.files).toEqual(['test-a', 'test-b']);
    expect(cell(t, 0, 'LuminaireNumber')).toBe('TEST-A');
    expect(cell(t, 0, 'Company')).toBe('MAYTONI GmbH');
    expect(cell(t, 0, 'LuminaireLength')).toBe('1.2');
    expect(cell(t, 0, 'LuminaireWidth')).toBe('0.06');
    expect(cell(t, 0, 'SymmetryIndicator')).toBe('0');
    expect(cell(t, 1, 'LuminaireWidth')).toBe('0');
    expect(cell(t, 1, 'NumberOfLampSets')).toBe('2');
    expect(cell(t, 1, 'CCT')).toBe('3000, 4000');
    expect(cell(t, 1, 'Power')).toBe('6, 7');
    const plans = planTable(t, groupIndex(groups));
    expect(plans[0].status).toBe('ok');
    expect(plans[0].sourceFormats).toEqual(['LDT', 'IES']);
    expect(plans[1].outputs.map((o) => o.base)).toEqual(['TEST-B @ 3000K', 'TEST-B @ 4000K']);
  });

  it('строка из файла → тот же поток и размеры (обработка без правок ничего не меняет)', () => {
    const groups = groupSources(sample());
    const t = tableFromSources(groups);
    const a = sample()[0].photometry;
    const q = applyRow(a, t, 0, 0).photometry;
    expect(summarize(q).flux.total).toBeCloseTo(summarize(a).flux.total, 0);
    expect(q.luminaire).toMatchObject({ length: 1200, width: 60, height: 50 });
    expect(q.luminous).toMatchObject({ length: 1150, width: 40 });
    expect(q.meta.luminaireName).toBe('Alpha');
    expect(luminaireWatts(q)).toBe(10);
  });

  it('своя таблица: по артикулу, непустые ячейки заменяют, лишние строки — без файла', () => {
    const groups = groupSources(sample());
    const t = tableFromSources(groups);
    const H = ['LuminaireNumber', 'LuminousFlux', 'LuminaireName', 'Extra'];
    const loaded = tableFromCells([H, ['test-a', '2000', '', 'x'], ['TEST-NEW', '100', 'New', '']]);
    const m = mergeTable(t, loaded);
    expect(m.matched).toBe(1);
    expect(m.added).toBe(1);
    expect(cell(m.table, 0, 'LuminousFlux')).toBe('2000');
    expect(cell(m.table, 0, 'LuminaireName')).toBe('Alpha'); // пустая ячейка не затирает
    expect(m.table.columns).toContain('Extra');
    const plans = planTable(m.table, groupIndex(groups));
    // порядок — как в загруженной таблице, строки только из файлов — после
    expect(m.table.rows.map((_, r) => cell(m.table, r, 'LuminaireNumber'))).toEqual(['test-a', 'TEST-NEW', 'TEST-B']);
    expect(plans[1].messages.some((x) => x.code === 'noSource')).toBe(true);
  });

  it('CSV: «;», кавычки, BOM — туда и обратно', () => {
    const t = tableFromCells([[...IMPORT_COLUMNS], IMPORT_COLUMNS.map((c, i) => (c === 'LuminaireName' ? 'A; "b"' : c === 'CCT' ? '3000, 4000' : c === 'ID' ? '1' : c === 'Company' ? 'MAYTONI GmbH' : String(i)))]);
    const back = tableFromCells(cellsFromCsv(tableToCsv(t)));
    expect(tableToCells(back)).toEqual(tableToCells(t));
    expect(cellsFromCsv('a,b\n1,2\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
});
