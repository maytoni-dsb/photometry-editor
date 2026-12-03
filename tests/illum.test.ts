/** «Обзор»: освещённость от светильника, изолюксы, световой конус. */
import { describe, expect, it } from 'vitest';
import { contourSegments, illuminanceAt, isoluxGrid, isRoundish, lightCone } from '../src/core/illum';
import { makeC } from './helpers';

const RAD = Math.PI / 180;
const lambert = (_c: number, g: number) => (g < 90 ? 1000 * Math.cos(g * RAD) : 0);

describe('освещённость и изолюксы', () => {
  const p = makeC(lambert, { symmetry: 'axial', gStep: 1 });
  it('E = I·cos³γ / h² (ламберт: E = I0·cos⁴γ / h²)', () => {
    expect(illuminanceAt(p, 2, 0, 0)).toBeCloseTo(250, 6);
    const e = illuminanceAt(p, 2, 2, 0); // γ = 45°
    expect(e).toBeCloseTo((1000 * Math.cos(45 * RAD) ** 4) / 4, 1);
  });
  it('сетка: максимум под светильником, поле вмещает изолюксу 3 %', () => {
    const g = isoluxGrid(p, 3);
    expect(g.max).toBeCloseTo(1000 / 9, 1);
    expect(g.values[0][0] / g.max).toBeLessThan(0.03);
    expect(contourSegments(g, 0.5 * g.max).length).toBeGreaterThan(8);
  });
});

describe('световой конус', () => {
  it('E по оси = I0 / d²; диаметр по углу луча', () => {
    const p = makeC((_c, g) => (g < 90 ? 1000 * Math.cos(g * RAD) ** 4 : 0), { symmetry: 'axial', gStep: 0.5 });
    const c = lightCone(p);
    expect(c.rows[1].e).toBeCloseTo(250, 6);
    const beam = 2 * Math.acos(0.5 ** 0.25) / RAD;
    expect(Math.abs(c.rows[0].width0! - 2 * Math.tan((beam / 2) * RAD))).toBeLessThan(0.02);
  });
  it('круглосимметричный — да; асимметричный — нет', () => {
    expect(isRoundish(makeC(lambert, { symmetry: 'axial' }))).toBe(true);
    const asym = makeC((c, g) => (g < 90 ? 1000 * Math.cos(g * RAD) * (1 + 0.3 * Math.cos(c * RAD)) : 0), { symmetry: 'none', cStep: 15 });
    expect(isRoundish(asym)).toBe(false);
    const almost = makeC((c, g) => (g < 90 ? 1000 * Math.cos(g * RAD) * (1 + 0.01 * Math.cos(c * RAD)) : 0), { symmetry: 'none', cStep: 15 });
    expect(isRoundish(almost)).toBe(true);
  });
});
