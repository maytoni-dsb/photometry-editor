// Запись: фактическая симметрия полной сетки попадает в Isym LDT и в последний угол C IES; размеры LDT/IES.
import { describe, expect, it } from 'vitest';
import { parseLDT, parseIES, symmetrize, rotate } from '../src/core/index';
import { houseIES, houseLDT, ldtTypeIndicator } from '../src/batch/house';
import { asym as asymFn, makeC } from './helpers';

const asym = () => makeC((c, g) => asymFn(c, g) + 30 * Math.cos((2 * (c - 10) * Math.PI) / 180) * (g <= 90 ? 1 : 0), { cStep: 15, gStep: 5 });

const ctx = { user: 'T. Tester', version: '0.0.0', date: '17.11.2026' };
const ldtLines = (t: string) => t.split(/\r?\n/);

describe('запись симметрии и размеров', () => {
  it('XZ + YZ (четыре квадранта) → Isym 4, хранятся C0…C90', () => {
    const q = symmetrize(asym(), 'quadrant').photometry;
    const text = houseLDT(q, ctx, 'a.ldt');
    expect(ldtLines(text)[2].trim()).toBe('4');
    const back = parseLDT(text).photometry;
    expect(back.symmetry).toBe('quadrant');
    expect(back.hAngles[0]).toBe(0);
    expect(back.hAngles[back.hAngles.length - 1]).toBe(90);
  });

  it('полная сетка с симметрией по квадрантам (после операций) тоже даёт Isym 4', () => {
    const full = symmetrize(symmetrize(asym(), 'quadrant').photometry, 'none').photometry;
    expect(full.symmetry).toBe('none');
    const text = houseLDT(full, ctx, 'a.ldt');
    expect(ldtLines(text)[2].trim()).toBe('4');
    const ies = parseIES(houseIES(full, ctx)).photometry;
    expect(ies.hAngles[ies.hAngles.length - 1]).toBe(90);
  });

  it('несимметричный файл остаётся Isym 0', () => {
    const r = rotate(asym(), 'z', 17).photometry;
    expect(ldtLines(houseLDT(r, ctx, 'a.ldt'))[2].trim()).toBe('0');
  });

  it('LDT: длина (строка 13) — вдоль C90, ширина (строка 14) — вдоль C0; IES: width вдоль C90, length вдоль C0', () => {
    const p = asym();
    p.luminaire = { shape: 'rect', length: 1200, width: 60, height: 50 };
    p.luminous = { shape: 'rect', length: 1150, width: 40, height: 0 };
    const l = ldtLines(houseLDT(p, ctx, 'a.ldt'));
    expect(Number(l[12])).toBe(1200);
    expect(Number(l[13])).toBe(60);
    expect(Number(l[15])).toBe(1150);
    expect(Number(l[16])).toBe(40);
    const ies = houseIES(p, ctx);
    const geo = ies.split(/\r?\n/).find((s) => /^\s*\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+/.test(s) && !s.startsWith('['))!;
    const t = geo.trim().split(/\s+/).map(Number);
    // v0.32: в IES — размеры корпуса (по умолчанию); при чтении — и в корпус, и в отверстие
    expect(t[7]).toBeCloseTo(1.2, 6); // width (вдоль C90) = длина корпуса
    expect(t[8]).toBeCloseTo(0.06, 6); // length (вдоль C0) = ширина корпуса
    expect(t[9]).toBeCloseTo(0.05, 6);
    const back = parseIES(ies).photometry;
    expect(back.luminaire).toMatchObject({ length: 1200, width: 60, height: 50 });
    expect(back.luminous).toMatchObject({ length: 1200, width: 60 });
    // переключатель: световое отверстие, как в LM-63
    const lum = parseIES(houseIES(p, ctx, { dims: 'luminous' })).photometry;
    expect(lum.luminaire).toMatchObject({ length: 1150, width: 40 });
  });

  it('Ityp: 2 — длина ≥ 5 × ширины, 1 — осевая, 3 — прочие; таблица важнее; строка 11 — имя файла', () => {
    const lin = asym();
    lin.luminaire = { shape: 'rect', length: 1200, width: 60, height: 50 };
    let l = ldtLines(houseLDT(lin, ctx, 'ART-1.ldt'));
    expect(l[1].trim()).toBe('2');
    expect(l[10].trim()).toBe('ART-1.ldt');
    const sq = asym();
    sq.luminaire = { shape: 'rect', length: 200, width: 60, height: 50 };
    expect(ldtLines(houseLDT(sq, ctx, 'a.ldt'))[1].trim()).toBe('3');
    const ax = symmetrize(asym(), 'axial').photometry;
    ax.luminaire = { shape: 'circle', length: 100, width: 0, height: 50 };
    expect(ldtTypeIndicator(ax)).toBe(1);
    expect(ldtLines(houseLDT(ax, ctx, 'a.ldt'))[1].trim()).toBe('1');
    l = ldtLines(houseLDT(sq, ctx, 'a.ldt', 2));
    expect(l[1].trim()).toBe('2');
  });
});
