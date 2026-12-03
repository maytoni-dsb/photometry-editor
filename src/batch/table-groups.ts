/**
 * Комплектация в таблице «По таблице» (v0.33, v0.34 — комплектующие у ламп, порядок по умолчанию).
 *
 * Артикул: `<артикул> + <комплектующее> + … @ <режим>`. «+» — отдельный покупной артикул (лампа, линза,
 * сотовая решётка); «@» — режим того же светильника (переключаемая CCT, угол рассеивания), всегда в конце.
 * Строки одного базового артикула — группа; первая строка группы задаёт общие поля (размеры, название,
 * TypeIndicator, цоколь), остальные их наследуют, если ячейка не отвязана.
 *
 * Ламповые светильники: у группы задан цоколь (LampSocket). Первая строка — светильник под лампу (файла не даёт),
 * строки ламп — `<артикул> + <лампа>` из каталога ламп. Измерение одно на угол лампы: исходный файл
 * `<артикул> ~ <угол>`; КПД — из него, поток светильника = поток лампы × КПД.
 */
import type { ImportColumn, ImportTable } from './import-table';
import { readXlsx } from './xlsx-read';

export interface ArticleParts {
  base: string;
  parts: string[];
  mode: string;
  /** Угол измерения лампового светильника: «A ~ 38 + Lens» → '38' (v0.41); иначе ''. */
  measure?: string;
}

/** «A + L1 + L2 @ 3000K» → { base: 'A', parts: ['L1', 'L2'], mode: '3000K' }; «A ~ 38 + Lens» → measure '38'. */
export function splitArticle(s: string): ArticleParts {
  const i = s.indexOf('@');
  const left = i < 0 ? s : s.slice(0, i);
  const mode = i < 0 ? '' : s.slice(i + 1).trim();
  const seg = left.split('+').map((x) => x.trim());
  const m = /^(.*?)\s*~\s*(\d+(?:[.,]\d+)?)\s*°?$/.exec(seg[0] ?? '');
  const base = m && m[1].trim() ? m[1].trim() : (seg[0] ?? '');
  return { base, parts: seg.slice(1).filter(Boolean), mode, measure: m && m[1].trim() ? m[2] : '' };
}

export function joinArticle(a: ArticleParts): string {
  const head = a.measure?.trim() ? `${a.base.trim()} ~ ${a.measure.trim()}` : a.base.trim();
  const s = [head, ...a.parts.map((p) => p.trim()).filter(Boolean)].join(' + ');
  return a.mode.trim() ? `${s} @ ${a.mode.trim()}` : s;
}

/** Комплектация как текст: «L1 + L2»; обратно — список. */
export const partsText = (parts: string[]) => parts.join(' + ');
export const partsFromText = (s: string) => s.split('+').map((x) => x.trim()).filter(Boolean);

/** Естественное сравнение строк: «Lens-9» раньше «Lens-10», без учёта регистра. */
export const natCmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** Ключ набора комплектующих: без учёта порядка и регистра. */
export const accKey = (acc: string[]) => acc.map((x) => x.trim().toLowerCase()).filter(Boolean).sort().join(' + ');

/**
 * Имя исходного файла измерения ламповых светильников: «<артикул> ~ <угол>» или
 * «<артикул> ~ <угол> + <комплектующее> + …» (v0.34).
 */
export function parseMeasure(name: string): { base: string; angle: number; acc: string[] } | null {
  const m = /^(.*?)\s*~\s*(\d+(?:[.,]\d+)?)\s*°?\s*(\+.*)?$/.exec(name.trim());
  if (!m || !m[1].trim()) return null;
  return { base: m[1].trim(), angle: Number(m[2].replace(',', '.')), acc: partsFromText(m[3] ?? '') };
}

export interface Measure {
  angle: number;
  /** Ключ исходного файла (имя без расширения, нижний регистр). */
  key: string;
  /** Комплектующие измерения (как в имени файла) и их ключ. */
  acc: string[];
  accKey: string;
}

/**
 * Измерения по базовому артикулу (нижний регистр), по возрастанию угла. Имена — как у файлов (регистр комплектующих
 * сохраняется для имён строк); ключ — имя в нижнем регистре.
 */
export function measureIndex(names: Iterable<string>): Map<string, Measure[]> {
  const m = new Map<string, Measure[]>();
  for (const name of names) {
    const key = name.toLowerCase();
    const p = parseMeasure(name);
    if (!p) continue;
    const b = p.base.toLowerCase();
    m.set(b, [...(m.get(b) ?? []), { angle: p.angle, key, acc: p.acc, accKey: accKey(p.acc) }]);
  }
  for (const v of m.values()) v.sort((a, b) => a.angle - b.angle);
  return m;
}

export type MeasurePick =
  | { m: Measure; exact: boolean }
  | { m: null; reason: 'noSet' | 'noAngle' | 'blocked'; near?: number };

/**
 * Измерение для лампы с углом `angle` и набором комплектующих `acc`: только того же набора; тот же угол (±0,5°)
 * или ближайший — если в каталоге (и среди ламп таблицы) нет лампы того же цоколя с углом строго между ними.
 */
export function pickMeasure(list: Measure[] | undefined, angle: number, acc = '', lampAngles: number[] = []): MeasurePick {
  const same = (list ?? []).filter((x) => x.accKey === acc);
  if (!same.length) return { m: null, reason: 'noSet' };
  if (!Number.isFinite(angle)) return { m: null, reason: 'noAngle' };
  let best = same[0];
  for (const x of same) if (Math.abs(x.angle - angle) < Math.abs(best.angle - angle)) best = x;
  if (Math.abs(best.angle - angle) <= 0.5) return { m: best, exact: true };
  const lo = Math.min(best.angle, angle) + 0.5;
  const hi = Math.max(best.angle, angle) - 0.5;
  if (lampAngles.some((c) => c > lo && c < hi)) return { m: null, reason: 'blocked', near: best.angle };
  return { m: best, exact: false };
}

/** Общие поля группы (наследуются от первой строки). */
export const COMMON_COLUMNS: ImportColumn[] = [
  'LuminaireName',
  'LuminaireLength',
  'LuminaireWidth',
  'LuminaireHeight',
  'LEOlength',
  'LEOwidth',
  'TypeIndicator',
  'LampSocket',
  'MaxDirection',
];
/** Поля, которые не имеют смысла у светильника под лампу (первая строка ламповой группы): пустые. */
export const LIGHT_COLUMNS: ImportColumn[] = [
  'SymmetryIndicator',
  'NumberOfLampSets',
  'NumberOfLamps',
  'LampType',
  'LuminousFlux',
  'CCT',
  'CRI',
  'Power',
  'LampBeamAngle',
  'LightOutputRatio',
];
/** Поля строки лампы, которые берутся из каталога ламп. */
export const CATALOG_COLUMNS: ImportColumn[] = ['LampType', 'CCT', 'CRI', 'Power', 'LampBeamAngle', 'NumberOfLamps', 'NumberOfLampSets'];

const lc = (s: string) => s.trim().toLowerCase();
const at = (t: ImportTable, c: string) => t.columns.findIndex((x) => lc(x) === lc(c));
const get = (t: ImportTable, r: number, c: string) => {
  const i = at(t, c);
  return i < 0 ? '' : (t.rows[r]?.[i] ?? '').trim();
};

export const articleOf = (t: ImportTable, r: number) => splitArticle(get(t, r, 'LuminaireNumber'));
export const groupKey = (t: ImportTable, r: number) => lc(articleOf(t, r).base);

/** Первая строка группы для каждой строки (по порядку таблицы). */
export function groupHeads(t: ImportTable): number[] {
  const first = new Map<string, number>();
  return t.rows.map((_, r) => {
    const k = groupKey(t, r);
    if (!k) return r;
    if (!first.has(k)) first.set(k, r);
    return first.get(k)!;
  });
}

export type RowKind = 'led' | 'lampHead' | 'lamp' | 'measure';

/**
 * Вид строки: измерение «<артикул> ~ <угол>» (v0.41: исходник КПД ламп, в результат не пишется), светильник под
 * лампу (первая строка группы с цоколем, без комплектации), лампа, обычная.
 */
export function rowKind(t: ImportTable, r: number, heads = groupHeads(t)): RowKind {
  const a = articleOf(t, r);
  if (a.measure) return 'measure';
  const socket = get(t, heads[r], 'LampSocket');
  if (!socket) return 'led';
  return heads[r] === r && !a.parts.length && !a.mode ? 'lampHead' : 'lamp';
}

export const isUnlinked = (t: ImportTable, r: number, col: string) => (t.unlinked?.[r] ?? []).includes(lc(col));

/** Общие поля → из первой строки группы (кроме отвязанных); у светильника под лампу световые поля пустые. */
export function syncGroups(t: ImportTable): ImportTable {
  const heads = groupHeads(t);
  const commons = COMMON_COLUMNS.map((c) => at(t, c)).filter((i) => i >= 0);
  const lights = LIGHT_COLUMNS.map((c) => at(t, c)).filter((i) => i >= 0);
  let changed = false;
  const rows = t.rows.map((row, r) => {
    const h = heads[r];
    let out = row;
    const set = (i: number, v: string) => {
      if ((out[i] ?? '') === v) return;
      if (out === row) out = [...row];
      out[i] = v;
      changed = true;
    };
    if (h !== r) for (const i of commons) if (!isUnlinked(t, r, t.columns[i])) set(i, t.rows[h][i] ?? '');
    if (rowKind(t, r, heads) === 'lampHead') for (const i of lights) set(i, '');
    return out;
  });
  return changed ? { ...t, rows } : t;
}

/** Отвязанные ячейки: значение общего поля не совпадает с первой строкой группы (таблица загружена из файла). */
export function inferLinks(t: ImportTable): ImportTable {
  const heads = groupHeads(t);
  const unlinked = t.rows.map((_, r) => {
    const h = heads[r];
    const prev = t.unlinked?.[r] ?? [];
    if (h === r) return prev;
    const extra = COMMON_COLUMNS.filter((c) => at(t, c) >= 0 && get(t, r, c) !== '' && get(t, r, c) !== get(t, h, c)).map(lc);
    return [...new Set([...prev, ...extra])];
  });
  return { ...t, unlinked };
}

/** Параллельные строкам массивы таблицы. */
function parallel(t: ImportTable) {
  const n = t.rows.length;
  return {
    files: t.files ?? Array(n).fill(''),
    unlinked: t.unlinked ?? Array.from({ length: n }, () => [] as string[]),
    diverged: t.diverged ?? Array.from({ length: n }, () => ({}) as Record<string, string>),
  };
}

/** Новый порядок строк (индексы старых). */
export function reorderRows(t: ImportTable, order: number[]): ImportTable {
  const p = parallel(t);
  return {
    ...t,
    rows: order.map((i) => t.rows[i]),
    files: order.map((i) => p.files[i] ?? ''),
    unlinked: order.map((i) => p.unlinked[i] ?? []),
    diverged: order.map((i) => p.diverged[i] ?? {}),
  };
}

/** Вставить строки в позицию at. */
export function insertRows(t: ImportTable, atRow: number, rows: string[][], files: string[] = rows.map(() => '')): ImportTable {
  const p = parallel(t);
  const ins = <T,>(xs: T[], ys: T[]) => [...xs.slice(0, atRow), ...ys, ...xs.slice(atRow)];
  return {
    ...t,
    rows: ins(t.rows, rows),
    files: ins(p.files, files),
    unlinked: ins(p.unlinked, rows.map(() => [] as string[])),
    diverged: ins(p.diverged, rows.map(() => ({}) as Record<string, string>)),
  };
}

/** Оставить строки, для которых keep(i) истинно. */
export function filterRows(t: ImportTable, keep: (i: number) => boolean): ImportTable {
  return reorderRows(t, t.rows.map((_, i) => i).filter(keep));
}

/**
 * Порядок строк внутри группы по умолчанию: без комплектации и режима, измерения «~ угол» (по углу), только режим,
 * затем по комплектации и режиму.
 */
export function rowOrderCmp(x: ArticleParts, y: ArticleParts): number {
  const rank = (a: ArticleParts) => (a.measure ? 1 : a.parts.length ? 3 : a.mode ? 2 : 0);
  const ang = (a: ArticleParts) => Number((a.measure ?? '').replace(',', '.')) || 0;
  return rank(x) - rank(y) || ang(x) - ang(y) || natCmp(partsText(x.parts), partsText(y.parts)) || natCmp(x.mode, y.mode);
}

/**
 * Порядок по умолчанию (v0.34): группы — по базовому артикулу (естественное сравнение), строки одной группы —
 * подряд: первая без комплектации и режима, затем только с режимом, затем по комплектации, при равной — по режиму.
 * `keepGroups` — порядок групп не менять (только строки внутри групп).
 */
export function sortGroups(t: ImportTable, keepGroups = false): ImportTable {
  const groups = new Map<string, number[]>();
  const order: string[] = [];
  t.rows.forEach((_, r) => {
    const k = groupKey(t, r) || `\uffff${r}`;
    if (!groups.has(k)) {
      groups.set(k, []);
      order.push(k);
    }
    groups.get(k)!.push(r);
  });
  if (!keepGroups) order.sort((a, b) => (a.startsWith('\uffff') || b.startsWith('\uffff') ? 0 : natCmp(a, b)));
  const idx: number[] = [];
  for (const k of order) {
    const rs = [...groups.get(k)!];
    rs.sort((x, y) => rowOrderCmp(articleOf(t, x), articleOf(t, y)) || x - y);
    idx.push(...rs);
  }
  return idx.every((v, i) => v === i) ? t : reorderRows(t, idx);
}

/**
 * Только собрать группы: строки группы — подряд на месте её первой строки, в прежнем порядке; строка без
 * комплектации и режима — первой. Порядок групп и строк иначе сохраняется (загруженная таблица).
 */
export function gatherGroups(t: ImportTable): ImportTable {
  const groups = new Map<string, number[]>();
  const order: string[] = [];
  t.rows.forEach((_, r) => {
    const k = groupKey(t, r) || `\uffff${r}`;
    if (!groups.has(k)) {
      groups.set(k, []);
      order.push(k);
    }
    groups.get(k)!.push(r);
  });
  const idx: number[] = [];
  for (const k of order) {
    const rs = groups.get(k)!;
    const plain = rs.find((r) => {
      const a = articleOf(t, r);
      return !a.parts.length && !a.mode && !a.measure;
    });
    idx.push(...(plain != null ? [plain, ...rs.filter((r) => r !== plain)] : rs));
  }
  return idx.every((v, i) => v === i) ? t : reorderRows(t, idx);
}

/** Строки одной группы (где бы они ни стояли) — по порядку по умолчанию, на местах строк этой группы. */
export function sortOneGroup(t: ImportTable, key: string): ImportTable {
  const pos = t.rows.map((_, r) => r).filter((r) => groupKey(t, r) === key);
  const sorted = [...pos].sort((x, y) => rowOrderCmp(articleOf(t, x), articleOf(t, y)) || x - y);
  if (sorted.every((v, i) => v === pos[i])) return t;
  const order = t.rows.map((_, r) => r);
  pos.forEach((p, i) => (order[p] = sorted[i]));
  return reorderRows(t, order);
}

/** Последняя строка группы строки r. */
export function groupEnd(t: ImportTable, r: number): number {
  const k = groupKey(t, r);
  let e = r;
  for (let i = r + 1; i < t.rows.length && groupKey(t, i) === k; i++) e = i;
  return e;
}

/** Номера строк в колонке ID (если она есть). */
export function renumber(t: ImportTable): ImportTable {
  const i = at(t, 'ID');
  if (i < 0) return t;
  return { ...t, rows: t.rows.map((row, r) => (row[i] === String(r + 1) ? row : row.map((x, j) => (j === i ? String(r + 1) : x)))) };
}

/** Цоколь из артикула («DL094-GU10-W» → GU10) или из типа лампы. */
const SOCKETS = ['GU10', 'GU5.3', 'GX53', 'GX5.3', 'GX70', 'E27', 'E14', 'E40', 'G9', 'G4', 'MR16', 'R7s', 'AR111', 'GU4'];
export function guessSocket(...texts: string[]): string {
  for (const s of texts) {
    for (const k of SOCKETS) {
      const re = new RegExp(`(^|[^a-z0-9.])${k.replace('.', '\\.')}($|[^a-z0-9.])`, 'i');
      if (re.test(s)) return k;
    }
  }
  return '';
}

// ——— каталог ламп

export interface CatalogLamp {
  article: string;
  socket: string;
  flux: number;
  cct: string;
  cri: string;
  watts: number | null;
  angle: number | null;
}

const HEAD: Record<keyof CatalogLamp, string[]> = {
  article: ['артикул', 'артикул лампы', 'лампа', 'lampnumber', 'lamp', 'article', 'lamptype', 'тип', 'тип лампы'],
  socket: ['цоколь', 'socket', 'base', 'lampsocket', 'lampbase', 'цоколь лампы'],
  flux: ['поток', 'световой поток', 'luminousflux', 'flux', 'лм', 'lm'],
  cct: ['цт', 'цветовая температура', 'cct', 'colortemp'],
  cri: ['cri', 'ra', 'индекс цветопередачи'],
  watts: ['мощность', 'power', 'watts', 'w', 'вт'],
  angle: ['угол', 'угол луча', 'угол рассеивания', 'beamangle', 'beam', 'angle', 'lampbeamangle'],
};
const normHead = (s: string) => s.trim().toLowerCase().replace(/[,(].*$/, '').trim();
const numOf = (s: string) => Number(s.trim().replace(/\s/g, '').replace(/°|k$/gi, '').replace(',', '.'));

/** Каталог из ячеек: первая строка — заголовки (ru / en); нужны артикул, цоколь и поток. */
export function catalogFromCells(cells: string[][]): CatalogLamp[] {
  const head = (cells[0] ?? []).map(normHead);
  const idx = Object.fromEntries((Object.keys(HEAD) as Array<keyof CatalogLamp>).map((k) => [k, head.findIndex((h) => HEAD[k].includes(h))])) as Record<keyof CatalogLamp, number>;
  if (idx.article < 0 || idx.socket < 0 || idx.flux < 0) return [];
  const out: CatalogLamp[] = [];
  for (const r of cells.slice(1)) {
    const g = (i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
    if (!g(idx.article)) continue;
    const w = numOf(g(idx.watts));
    const a = numOf(g(idx.angle));
    out.push({
      article: g(idx.article),
      socket: g(idx.socket),
      flux: numOf(g(idx.flux)),
      cct: g(idx.cct).replace(/\s*k$/i, ''),
      cri: g(idx.cri),
      watts: g(idx.watts) && Number.isFinite(w) ? w : null,
      angle: g(idx.angle) && Number.isFinite(a) ? a : null,
    });
  }
  return out;
}

/** Каталог из книги: первый лист, где нашлись нужные колонки. */
export async function catalogFromXlsx(bytes: Uint8Array): Promise<CatalogLamp[]> {
  const { sheets } = await readXlsx(bytes);
  for (const s of sheets) {
    const c = catalogFromCells(s.rows);
    if (c.length) return c;
  }
  return [];
}

export const findLamp = (cat: CatalogLamp[] | null | undefined, article: string) =>
  cat?.find((l) => lc(l.article) === lc(article));

const fmt = (v: number, d: number) => (Number.isFinite(v) ? String(Number(v.toFixed(d))) : '');

/** КПД измерения (доля, 0…1) — по ключу файла; нет — null. */
export type LorOf = (key: string) => number | null;

/** Цветовая температура из каталога: число (с «K» или без); RGB, MIX и т. п. — пусто. */
export function cctFromCatalog(s: string): string {
  const v = s.trim().replace(/\s*k$/i, '').replace(',', '.');
  return /^\d+(\.\d+)?$/.test(v) ? v : '';
}

/** Лампа строки — часть комплектации, равная LampType (или первая часть); остальное — комплектующие. */
export function lampOf(t: ImportTable, r: number): { lamp: string; acc: string[] } {
  const a = articleOf(t, r);
  const lt = lc(get(t, r, 'LampType'));
  let i = a.parts.findIndex((p) => lc(p) === lt);
  if (i < 0) i = 0;
  return { lamp: a.parts[i] ?? '', acc: a.parts.filter((_, j) => j !== i) };
}

/** То же, но лампа — часть, которая есть в каталоге (если каталог есть). */
function lampOfCat(t: ImportTable, r: number, cat: CatalogLamp[] | null | undefined): { lamp: string; acc: string[] } {
  const a = articleOf(t, r);
  const i = cat ? a.parts.findIndex((p) => findLamp(cat, p)) : -1;
  return i < 0 ? lampOf(t, r) : { lamp: a.parts[i], acc: a.parts.filter((_, j) => j !== i) };
}

/** Углы ламп цоколя: из каталога и из строк ламп таблицы — для проверки «между углами нет другой лампы». */
export function lampAngles(t: ImportTable, cat: CatalogLamp[] | null | undefined): Map<string, number[]> {
  const m = new Map<string, Set<number>>();
  const add = (socket: string, a: number) => {
    if (!socket || !Number.isFinite(a)) return;
    const k = lc(socket);
    if (!m.has(k)) m.set(k, new Set());
    m.get(k)!.add(a);
  };
  for (const l of cat ?? []) if (l.angle != null) add(l.socket, l.angle);
  const heads = groupHeads(t);
  t.rows.forEach((_, r) => {
    if (rowKind(t, r, heads) === 'lamp') add(get(t, r, 'LampSocket'), numOf(get(t, r, 'LampBeamAngle')));
  });
  return new Map([...m].map(([k, v]) => [k, [...v].sort((a, b) => a - b)]));
}

/** Измерение для строки лампы. */
export function measureFor(t: ImportTable, r: number, measures: Map<string, Measure[]>, angles: Map<string, number[]>, angle?: number): MeasurePick {
  const a = articleOf(t, r);
  const { acc } = lampOf(t, r);
  const ang = angle ?? numOf(get(t, r, 'LampBeamAngle'));
  return pickMeasure(measures.get(lc(a.base)), ang, accKey(acc), angles.get(lc(get(t, r, 'LampSocket'))) ?? []);
}

/**
 * Значения строки лампы: из каталога — тип, CCT (число, иначе пусто), CRI, мощность, угол; КПД — из измерения,
 * если ячейка пуста (её правят руками); поток светильника = поток лампы × КПД (только при лампе из каталога).
 */
export function lampCells(t: ImportTable, r: number, cat: CatalogLamp[] | null, measures: Map<string, Measure[]>, lorOf: LorOf, angles = lampAngles(t, cat)): ImportTable {
  const { lamp: lampArt } = lampOfCat(t, r, cat);
  const lamp = findLamp(cat, lampArt);
  const row = [...t.rows[r]];
  const put = (c: ImportColumn, v: string) => {
    const i = at(t, c);
    if (i >= 0) row[i] = v;
  };
  if (lamp) {
    put('LampType', lamp.article);
    put('CCT', cctFromCatalog(lamp.cct));
    put('CRI', lamp.cri);
    put('Power', lamp.watts != null ? fmt(lamp.watts, 2) : '');
    put('LampBeamAngle', lamp.angle != null ? fmt(lamp.angle, 1) : '');
    put('NumberOfLamps', '1');
    put('NumberOfLampSets', '1');
  }
  let lor = numOf(get(t, r, 'LightOutputRatio'));
  if (!(lor > 0)) {
    const tt = { ...t, rows: t.rows.map((x, i) => (i === r ? row : x)) };
    const pm = measureFor(tt, r, measures, angles);
    const v = pm.m ? lorOf(pm.m.key) : null;
    lor = v ?? NaN;
    put('LightOutputRatio', v != null ? fmt(v, 3) : '');
  }
  if (lamp) put('LuminousFlux', lor > 0 && lamp.flux > 0 ? fmt(lamp.flux * lor, 1) : '');
  if (row.every((v, i) => v === t.rows[r][i])) return t;
  return { ...t, rows: t.rows.map((x, i) => (i === r ? row : x)) };
}

/** Строки ламп всех групп — из каталога и измерений (см. lampCells). */
export function refreshLamps(t0: ImportTable, cat: CatalogLamp[] | null, measures: Map<string, Measure[]>, lorOf: LorOf): ImportTable {
  let t = t0;
  const heads = groupHeads(t);
  const angles = lampAngles(t, cat);
  t.rows.forEach((_, r) => {
    if (rowKind(t, r, heads) === 'lamp') t = lampCells(t, r, cat, measures, lorOf, angles);
  });
  return t;
}

/**
 * «Подставить лампы»: для каждого светильника под лампу — строка на каждую пару «лампа того же цоколя из каталога ×
 * набор комплектующих, для которого есть измерения» (которой ещё нет в группе): «<артикул> + <лампа> + <комплектующие>».
 * Строки ламп обновляются из каталога; порядок строк — по умолчанию.
 */
export function substituteLamps(t0: ImportTable, cat: CatalogLamp[], measures: Map<string, Measure[]>, lorOf: LorOf): { table: ImportTable; added: number } {
  let t = t0;
  let added = 0;
  const heads = groupHeads(t);
  const art = at(t, 'LuminaireNumber');
  const newRows: string[][] = [];
  t.rows.forEach((_, r) => {
    if (rowKind(t, r, heads) !== 'lampHead') return;
    const socket = lc(get(t, r, 'LampSocket'));
    const base = articleOf(t, r).base;
    const have = new Set<string>();
    t.rows.forEach((_, i) => {
      if (i === r || heads[i] !== r || rowKind(t, i, heads) === 'measure') return;
      const l = lampOfCat(t, i, cat);
      have.add(`${lc(l.lamp)}|${accKey(l.acc)}`);
    });
    // наборы комплектующих — по измерениям светильника (без комплектующих — тоже набор)
    const sets = new Map<string, string[]>();
    for (const m of measures.get(lc(base)) ?? []) if (!sets.has(m.accKey)) sets.set(m.accKey, m.acc);
    if (!sets.size) sets.set('', []);
    for (const l of cat) {
      if (lc(l.socket) !== socket) continue;
      for (const [k, acc] of sets) {
        if (have.has(`${lc(l.article)}|${k}`)) continue;
        have.add(`${lc(l.article)}|${k}`);
        const row = t.rows[r].map((v, j) => (j === art ? joinArticle({ base, parts: [l.article, ...acc], mode: '' }) : v));
        const lt = at(t, 'LampType');
        if (lt >= 0) row[lt] = l.article;
        newRows.push(row);
        added++;
      }
    }
  });
  if (newRows.length) t = insertRows(t, t.rows.length, newRows);
  t = sortGroups(t, true);
  t = refreshLamps(syncGroups(t), cat, measures, lorOf);
  return { table: renumber(t), added };
}

// ——— общие исправления из списка проблем (v0.34)

/** «Отвязать»: общие поля, расходившиеся в файлах, — значения файлов, ячейки отвязаны от первой строки. */
export function unlinkDiverged(t: ImportTable, rows: number[]): ImportTable {
  const set = new Set(rows);
  const unlinked = t.rows.map((_, r) => [...(t.unlinked?.[r] ?? [])]);
  const diverged = t.rows.map((_, r) => ({ ...(t.diverged?.[r] ?? {}) }));
  const out = t.rows.map((row, r) => {
    if (!set.has(r)) return row;
    const d = diverged[r];
    const next = [...row];
    for (const [c, v] of Object.entries(d)) {
      const i = at(t, c);
      if (i >= 0) next[i] = v;
      if (!unlinked[r].includes(c)) unlinked[r].push(c);
    }
    diverged[r] = {};
    return next;
  });
  return { ...t, rows: out, unlinked, diverged };
}

/** «Принять первую строку»: убрать предупреждение о расхождении. */
export function acceptDiverged(t: ImportTable, rows: number[]): ImportTable {
  const set = new Set(rows);
  return { ...t, diverged: t.rows.map((_, r) => (set.has(r) ? {} : { ...(t.diverged?.[r] ?? {}) })) };
}

/** Записать значение колонки в строки (напр. пустой КПД — снова из измерения). */
export function setColumn(t: ImportTable, rows: number[], col: ImportColumn, v: string): ImportTable {
  const i = at(t, col);
  if (i < 0) return t;
  const set = new Set(rows);
  return { ...t, rows: t.rows.map((row, r) => (set.has(r) ? row.map((x, j) => (j === i ? v : x)) : row)) };
}
