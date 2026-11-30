/**
 * Комплектация в таблице «По таблице» (v0.33).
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
}

/** «A + L1 + L2 @ 3000K» → { base: 'A', parts: ['L1', 'L2'], mode: '3000K' }. */
export function splitArticle(s: string): ArticleParts {
  const i = s.indexOf('@');
  const left = i < 0 ? s : s.slice(0, i);
  const mode = i < 0 ? '' : s.slice(i + 1).trim();
  const seg = left.split('+').map((x) => x.trim());
  return { base: seg[0] ?? '', parts: seg.slice(1).filter(Boolean), mode };
}

export function joinArticle(a: ArticleParts): string {
  const s = [a.base.trim(), ...a.parts.map((p) => p.trim()).filter(Boolean)].join(' + ');
  return a.mode.trim() ? `${s} @ ${a.mode.trim()}` : s;
}

/** Комплектация как текст: «L1 + L2»; обратно — список. */
export const partsText = (parts: string[]) => parts.join(' + ');
export const partsFromText = (s: string) => s.split('+').map((x) => x.trim()).filter(Boolean);

/** Имя исходного файла измерения ламповых светильников: «<артикул> ~ <угол>». */
export function parseMeasure(name: string): { base: string; angle: number } | null {
  const m = /^(.*?)\s*~\s*(\d+(?:[.,]\d+)?)\s*°?$/.exec(name.trim());
  if (!m || !m[1].trim()) return null;
  return { base: m[1].trim(), angle: Number(m[2].replace(',', '.')) };
}

export interface Measure {
  angle: number;
  /** Ключ исходного файла (имя без расширения, нижний регистр). */
  key: string;
}

/** Измерения по базовому артикулу (нижний регистр), по возрастанию угла. */
export function measureIndex(keys: Iterable<string>): Map<string, Measure[]> {
  const m = new Map<string, Measure[]>();
  for (const key of keys) {
    const p = parseMeasure(key);
    if (!p) continue;
    const b = p.base.toLowerCase();
    m.set(b, [...(m.get(b) ?? []), { angle: p.angle, key }]);
  }
  for (const v of m.values()) v.sort((a, b) => a.angle - b.angle);
  return m;
}

/** Измерение для угла лампы: тот же угол (±0,5°) или ближайший. */
export function pickMeasure(list: Measure[] | undefined, angle: number): { m: Measure; exact: boolean } | null {
  if (!list?.length || !Number.isFinite(angle)) return null;
  let best = list[0];
  for (const x of list) if (Math.abs(x.angle - angle) < Math.abs(best.angle - angle)) best = x;
  return { m: best, exact: Math.abs(best.angle - angle) <= 0.5 };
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
  'LOR',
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

export type RowKind = 'led' | 'lampHead' | 'lamp';

/** Вид строки: светильник под лампу (первая строка группы с цоколем, без комплектации), лампа, обычная. */
export function rowKind(t: ImportTable, r: number, heads = groupHeads(t)): RowKind {
  const socket = get(t, heads[r], 'LampSocket');
  if (!socket) return 'led';
  const a = articleOf(t, r);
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
    diverged: t.diverged ?? Array.from({ length: n }, () => [] as string[]),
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
    diverged: order.map((i) => p.diverged[i] ?? []),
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
    diverged: ins(p.diverged, rows.map(() => [] as string[])),
  };
}

/** Оставить строки, для которых keep(i) истинно. */
export function filterRows(t: ImportTable, keep: (i: number) => boolean): ImportTable {
  return reorderRows(t, t.rows.map((_, i) => i).filter(keep));
}

/**
 * Строки одной группы — подряд (на месте первой строки группы); первая строка группы — без комплектации
 * и режима, если такая есть. Порядок групп и строк внутри группы иначе сохраняется.
 */
export function sortGroups(t: ImportTable): ImportTable {
  const groups = new Map<string, number[]>();
  const order: string[] = [];
  t.rows.forEach((_, r) => {
    const k = groupKey(t, r) || `\u0000${r}`;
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
      return !a.parts.length && !a.mode;
    });
    idx.push(...(plain != null ? [plain, ...rs.filter((r) => r !== plain)] : rs));
  }
  return idx.every((v, i) => v === i) ? t : reorderRows(t, idx);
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

/**
 * Значения строки лампы из каталога и КПД измерения: тип, CCT, CRI, мощность, угол, поток светильника.
 * Ячейка КПД, если уже задана, остаётся (её правят руками) — от неё считается поток.
 */
export function lampCells(t: ImportTable, r: number, cat: CatalogLamp[] | null, measures: Map<string, Measure[]>, lorOf: LorOf): ImportTable {
  const a = articleOf(t, r);
  const lamp = findLamp(cat, a.parts[0] ?? '');
  if (!lamp) return t;
  const row = [...t.rows[r]];
  const put = (c: ImportColumn, v: string) => {
    const i = at(t, c);
    if (i >= 0) row[i] = v;
  };
  put('LampType', lamp.article);
  put('CCT', lamp.cct);
  put('CRI', lamp.cri);
  put('Power', lamp.watts != null ? fmt(lamp.watts, 2) : '');
  put('LampBeamAngle', lamp.angle != null ? fmt(lamp.angle, 1) : '');
  put('NumberOfLamps', '1');
  put('NumberOfLampSets', '1');
  let lor = numOf(get(t, r, 'LOR'));
  if (!(lor > 0)) {
    const pm = pickMeasure(measures.get(lc(a.base)), lamp.angle ?? NaN);
    const v = pm ? lorOf(pm.m.key) : null;
    lor = v ?? NaN;
    put('LOR', v != null ? fmt(v, 3) : '');
  }
  put('LuminousFlux', lor > 0 && lamp.flux > 0 ? fmt(lamp.flux * lor, 1) : '');
  return { ...t, rows: t.rows.map((x, i) => (i === r ? row : x)) };
}

/**
 * «Подставить лампы»: для каждого светильника под лампу — по строке на каждую лампу того же цоколя из каталога
 * (которой ещё нет в группе); существующие строки ламп обновляются из каталога.
 */
export function substituteLamps(t0: ImportTable, cat: CatalogLamp[], measures: Map<string, Measure[]>, lorOf: LorOf): { table: ImportTable; added: number } {
  let t = sortGroups(t0);
  let added = 0;
  for (let r = 0; r < t.rows.length; r++) {
    const heads = groupHeads(t);
    if (rowKind(t, r, heads) !== 'lampHead') continue;
    const socket = lc(get(t, r, 'LampSocket'));
    const end = groupEnd(t, r);
    const have = new Set<string>();
    for (let i = r + 1; i <= end; i++) {
      const p = articleOf(t, i).parts[0];
      if (p) have.add(lc(p));
    }
    const base = articleOf(t, r).base;
    const fresh = cat.filter((l) => lc(l.socket) === socket && !have.has(lc(l.article)));
    if (fresh.length) {
      const art = at(t, 'LuminaireNumber');
      const rows = fresh.map((l) => t.rows[r].map((v, j) => (j === art ? joinArticle({ base, parts: [l.article], mode: '' }) : v)));
      t = insertRows(t, end + 1, rows);
      added += rows.length;
    }
    const last = groupEnd(t, r);
    for (let i = r + 1; i <= last; i++) t = lampCells(t, i, cat, measures, lorOf);
    r = last;
  }
  return { table: renumber(syncGroups(t)), added };
}
