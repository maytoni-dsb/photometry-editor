/**
 * Два режима пакетной обработки (v0.43, решение заказчика 04.12.2026).
 *
 * Светодиодные — таблица ImportData (как скрипт MATLAB): строго один файл на строку (по LuminaireNumber),
 * несколько ЦТ через разделитель — по файлу «<артикул> @ <ЦТ>K».
 *
 * Ламповые — два этапа:
 *  1) таблица светильников и измерений: строка светильника (метаданные, цоколь) и под ней строки измерений
 *     с тем же LuminaireNumber (угол, поток светильника из файла, поток ламп измерения, КПД);
 *  2) лампы каталога того же цоколя и угла → таблица в формате светодиодной ImportData
 *     («<артикул> + <лампа>», поток = поток лампы × КПД × число ламп), запуск тем же движком.
 */
import { summarize } from '../core/index';
import {
  cell,
  colIdx,
  groupPhotometry,
  rowFromPhotometry,
  type ImportColumn,
  type ImportTable,
  type RowMessage,
  type RowPlan,
  type SourceGroup,
} from './import-table';
import { guessSocket, joinArticle, parseMeasure, type CatalogLamp } from './table-groups';

export type BatchKind = 'led' | 'lamps';

/** Колонки светодиодной таблицы — как в ImportData.xlsx заказчика. */
export const LED_COLUMNS: ImportColumn[] = [
  'ID',
  'Company',
  'LuminaireNumber',
  'LuminaireName',
  'TypeIndicator',
  'SymmetryIndicator',
  'LuminaireLength',
  'LuminaireWidth',
  'LuminaireHeight',
  'LEOlength',
  'LEOwidth',
  'NumberOfLampSets',
  'NumberOfLamps',
  'LampType',
  'LuminousFlux',
  'CCT',
  'CRI',
  'Power',
];

/** Колонки таблицы ламповых светильников (этап 1) — как в «ImportData — Lamps.xlsx». */
export const LAMP_COLUMNS: ImportColumn[] = [
  'ID',
  'Company',
  'LuminaireNumber',
  'LuminaireName',
  'TypeIndicator',
  'SymmetryIndicator',
  'LuminaireLength',
  'LuminaireWidth',
  'LuminaireHeight',
  'LEOlength',
  'LEOwidth',
  'LampSocket',
  'NumberOfLamps',
  'LampBeamAngle',
  'LuminaireFlux',
  'LampFlux',
  'LightOutputRatio',
];

/** Поля светильника: у строк измерений — из строки светильника (серые, не правятся). */
export const LAMP_COMMON: ImportColumn[] = [
  'Company',
  'LuminaireNumber',
  'LuminaireName',
  'TypeIndicator',
  'LuminaireLength',
  'LuminaireWidth',
  'LuminaireHeight',
  'LEOlength',
  'LEOwidth',
  'LampSocket',
];
/** Поля измерения: у строки светильника не применяются. */
export const LAMP_OWN: ImportColumn[] = ['SymmetryIndicator', 'NumberOfLamps', 'LampBeamAngle', 'LuminaireFlux', 'LampFlux', 'LightOutputRatio'];

const lc = (s: string) => s.toLowerCase();
const num = (s: string) => (s.trim() === '' ? NaN : Number(s.trim().replace(',', '.')));
const fmt = (v: number, d: number) => String(Number(v.toFixed(d)));
const at = (t: ImportTable, c: ImportColumn) => colIdx(t, c);

/** Таблица в нужных колонках: недостающие добавляются (пустые), лишние остаются в конце. */
export function ensureColumns(t: ImportTable, cols: ImportColumn[]): ImportTable {
  const missing = cols.filter((c) => colIdx(t, c) < 0);
  if (!missing.length) return t;
  return { ...t, columns: [...t.columns, ...missing], rows: t.rows.map((r) => [...r, ...missing.map(() => '')]) };
}

/** Режим по заголовкам загруженной таблицы: есть колонки ламп — ламповый. */
export function kindOfColumns(columns: string[]): BatchKind {
  const s = new Set(columns.map(lc));
  return s.has('lampbeamangle') || s.has('lampflux') || s.has('luminaireflux') || s.has('lampsocket') ? 'lamps' : 'led';
}

const set = (row: string[], t: ImportTable, c: ImportColumn, v: string) => {
  const i = at(t, c);
  if (i >= 0) row[i] = v;
};

// ——— светодиодные

/** Светодиодная таблица по файлам: строка на файл (кроме измерений «~ угол»), значения — из файла. */
export function ledTableFromSources(groups: Map<string, SourceGroup>): ImportTable {
  const t: ImportTable = { columns: [...LED_COLUMNS], rows: [], files: [] };
  const list = [...groups.values()].filter((g) => !parseMeasure(g.base)).sort((a, b) => a.base.localeCompare(b.base, undefined, { numeric: true }));
  for (const g of list) {
    const f = groupPhotometry(g);
    if (!f) continue;
    const row = rowFromPhotometry(f.photometry, g.base, t.columns);
    set(row, t, 'NumberOfLampSets', '1');
    t.rows.push(row);
    // строго по артикулу: файл строки — LuminaireNumber (v0.43)
    t.files!.push('');
  }
  return renumberT(t);
}

const renumberT = (t: ImportTable): ImportTable => {
  const i = at(t, 'ID');
  return i < 0 ? t : { ...t, rows: t.rows.map((r, k) => (r[i] === String(k + 1) ? r : r.map((x, j) => (j === i ? String(k + 1) : x)))) };
};
export { renumberT as renumberRows };

// ——— ламповые: этап 1

/** Строка измерения: угол заполнен или к строке привязан файл измерения. */
const isMeasureRow = (t: ImportTable, r: number) => cell(t, r, 'LampBeamAngle') !== '' || !!t.files?.[r];

/** Строка светильника для каждой строки: сам светильник или ближайший светильник выше (строки идут группами). */
export function lampHeads(t: ImportTable): number[] {
  let h = -1;
  return t.rows.map((_, r) => {
    if (!isMeasureRow(t, r) || h < 0) h = r;
    return h;
  });
}

/** Поток светильника из файла, лм. */
export const fileFlux = (g: SourceGroup | undefined): number | null => {
  const f = groupPhotometry(g);
  const v = f ? summarize(f.photometry).flux.total : null;
  return v != null && v > 0 ? v : null;
};

/**
 * Таблица ламповых светильников по файлам измерений «<артикул> ~ <угол>»: строка светильника (метаданные из
 * первого файла, цоколь — по артикулу) и под ней строки измерений: LuminaireNumber — тот же артикул, угол — из
 * имени файла, поток светильника — из файла, число ламп — 1, поток ламп — пусто (вписывается по протоколу).
 */
export function lampTableFromSources(groups: Map<string, SourceGroup>): ImportTable {
  const t: ImportTable = { columns: [...LAMP_COLUMNS], rows: [], files: [] };
  const byArt = new Map<string, Array<{ g: SourceGroup; angle: number; art: string }>>();
  for (const g of groups.values()) {
    const m = parseMeasure(g.base);
    if (!m) continue;
    const art = joinArticle({ base: m.base, parts: m.acc, mode: '' });
    const k = lc(art);
    byArt.set(k, [...(byArt.get(k) ?? []), { g, angle: m.angle, art }]);
  }
  const arts = [...byArt.values()].sort((a, b) => a[0].art.localeCompare(b[0].art, undefined, { numeric: true }));
  for (const list of arts) {
    list.sort((a, b) => a.angle - b.angle);
    const first = groupPhotometry(list[0].g);
    if (!first) continue;
    const head = rowFromPhotometry(first.photometry, list[0].art, t.columns);
    for (const c of LAMP_OWN) set(head, t, c, '');
    set(head, t, 'LampSocket', guessSocket(list[0].art, ...first.photometry.lamps.map((l) => l.type)));
    t.rows.push(head);
    t.files!.push('');
    for (const x of list) {
      const row = t.columns.map(() => '');
      set(row, t, 'LampBeamAngle', fmt(x.angle, 1));
      const fl = fileFlux(x.g);
      set(row, t, 'LuminaireFlux', fl != null ? fmt(fl, 2) : '');
      set(row, t, 'NumberOfLamps', '1');
      t.rows.push(row);
      t.files!.push(x.g.key);
    }
  }
  return syncLamp(t);
}

/** Этап 1 после любой правки: поля светильника — в строки измерений, КПД = LuminaireFlux / (N × LampFlux), номера. */
export function syncLamp(t0: ImportTable): ImportTable {
  const t = ensureColumns(t0, LAMP_COLUMNS);
  const heads = lampHeads(t);
  const ci = LAMP_COMMON.map((c) => at(t, c));
  const iLor = at(t, 'LightOutputRatio');
  const rows = t.rows.map((row, r) => {
    const h = heads[r];
    if (h === r) return row;
    const next = [...row];
    for (const i of ci) if (i >= 0) next[i] = t.rows[h][i];
    const n = num(cell(t, r, 'NumberOfLamps'));
    const lum = num(cell(t, r, 'LuminaireFlux'));
    const lamp = num(cell(t, r, 'LampFlux'));
    next[iLor] = n > 0 && lum > 0 && lamp > 0 ? fmt(lum / (n * lamp), 4) : '';
    return next.some((v, j) => v !== row[j]) ? next : row;
  });
  return renumberT(rows.some((x, i) => x !== t.rows[i]) ? { ...t, rows } : t);
}

/**
 * Загруженная таблица ламповых светильников: «<артикул> ~ <угол>» в LuminaireNumber (старый вид) — артикул и угол;
 * строки измерений связываются с файлами: сначала по точному углу, оставшиеся — с оставшимися файлами артикула
 * по порядку (угол в таблице мог быть исправлен — тогда ⚠ при проверке).
 */
export function linkLampTable(t0: ImportTable, groups: Map<string, SourceGroup> | null): ImportTable {
  let t = ensureColumns(t0, LAMP_COLUMNS);
  const iArt = at(t, 'LuminaireNumber');
  const iAng = at(t, 'LampBeamAngle');
  const rows = t.rows.map((row) => {
    const m = parseMeasure(row[iArt] ?? '');
    if (!m) return row;
    const next = [...row];
    next[iArt] = joinArticle({ base: m.base, parts: m.acc, mode: '' });
    if (!next[iAng]) next[iAng] = fmt(m.angle, 1);
    return next;
  });
  t = { ...t, rows, files: rows.map(() => '') };
  // файлы измерений по артикулу
  const files = new Map<string, Array<{ key: string; angle: number }>>();
  for (const g of groups?.values() ?? []) {
    const m = parseMeasure(g.base);
    if (!m) continue;
    const k = lc(joinArticle({ base: m.base, parts: m.acc, mode: '' }));
    files.set(k, [...(files.get(k) ?? []), { key: g.key, angle: m.angle }]);
  }
  const heads = lampHeads(t);
  const byHead = new Map<number, number[]>();
  t.rows.forEach((_, r) => {
    if (heads[r] !== r) byHead.set(heads[r], [...(byHead.get(heads[r]) ?? []), r]);
  });
  for (const [h, ms] of byHead) {
    const free = [...(files.get(lc(rows[h][iArt] ?? '')) ?? [])].sort((a, b) => a.angle - b.angle);
    const rest: number[] = [];
    for (const r of ms) {
      const a = num(rows[r][iAng] ?? '');
      const k = free.findIndex((f) => Math.abs(f.angle - a) <= 0.5);
      if (k >= 0) t.files![r] = free.splice(k, 1)[0].key;
      else rest.push(r);
    }
    for (const r of rest) if (free.length) t.files![r] = free.shift()!.key;
  }
  return syncLamp(t);
}

const statusOf = (msgs: RowMessage[]): RowPlan['status'] =>
  msgs.some((m) => m.level === 'error') ? 'error' : msgs.some((m) => m.level === 'warning') ? 'warning' : 'ok';

/** Проверка этапа 1. Строки этапа 1 файлов не дают (outputs пустые) — файлы пишет этап 2. */
export function planLamp(t: ImportTable, sources: Map<string, SourceGroup> | null): RowPlan[] {
  const heads = lampHeads(t);
  const seen = new Map<string, number>();
  return t.rows.map((_, r) => {
    const g = (c: ImportColumn) => cell(t, r, c);
    const msgs: RowMessage[] = [];
    const err = (code: string, col?: ImportColumn, params?: Record<string, string | number>) => msgs.push({ level: 'error', code, col, params });
    const warn = (code: string, col?: ImportColumn, params?: Record<string, string | number>) => msgs.push({ level: 'warning', code, col, params });
    const article = g('LuminaireNumber');
    const plan: RowPlan = { row: r, article, status: 'ok', kind: heads[r] === r ? 'lampHead' : 'measure', messages: msgs, sourceFormats: [], symmetry: null, outputs: [] };
    if (t.rows[r].every((v) => !v.trim()) && !t.files?.[r]) {
      plan.status = 'empty';
      return plan;
    }
    if (heads[r] === r) {
      if (!article) err('noArticle', 'LuminaireNumber');
      else {
        const k = lc(article);
        if (seen.has(k)) err('duplicate', 'LuminaireNumber', { row: (seen.get(k) ?? 0) + 1 });
        else seen.set(k, r);
      }
      if (!g('LampSocket')) err('needSocket', 'LampSocket');
      for (const c of ['LuminaireLength', 'LuminaireWidth', 'LuminaireHeight', 'LEOlength', 'LEOwidth'] as const) {
        const v = g(c);
        if (v !== '' && !(num(v) >= 0)) err('badNumber', c, { v });
        else if (num(v) > 10) warn('mmNotM', c, { v });
      }
      const typS = g('TypeIndicator');
      if (typS !== '' && !(Number.isInteger(num(typS)) && num(typS) >= 0 && num(typS) <= 3)) err('badType', 'TypeIndicator', { v: typS });
      if (!t.rows.some((_, i) => i !== r && heads[i] === r)) warn('noMeasures');
      plan.status = statusOf(msgs);
      return plan;
    }
    // измерение
    const key = t.files?.[r] ?? '';
    const src = key ? sources?.get(key) : undefined;
    if (!src) err('noSource', 'LampBeamAngle');
    else {
      const f = src.ldt ?? src.ies;
      plan.sourceKey = key;
      plan.source = f?.name;
      plan.sourceFormats = [...(src.ldt ? (['LDT'] as const) : []), ...(src.ies ? (['IES'] as const) : [])];
    }
    const ang = num(g('LampBeamAngle'));
    if (!(ang > 0)) err('noAngle', 'LampBeamAngle');
    else if (src) {
      const m = parseMeasure(src.base);
      if (m && Math.abs(m.angle - ang) > 0.5) warn('angleVsFile', 'LampBeamAngle', { v: g('LampBeamAngle'), file: fmt(m.angle, 1) });
    }
    const symS = g('SymmetryIndicator');
    if (symS !== '' && !(Number.isInteger(num(symS)) && num(symS) >= 0 && num(symS) <= 4)) err('badSymmetry', 'SymmetryIndicator', { v: symS });
    const n = num(g('NumberOfLamps'));
    if (!(Number.isInteger(n) && n >= 1)) err('badLampCount', 'NumberOfLamps', { v: g('NumberOfLamps') || '—' });
    if (!(num(g('LuminaireFlux')) > 0)) err('badLumFlux', 'LuminaireFlux', { v: g('LuminaireFlux') || '—' });
    else if (src) {
      const ff = fileFlux(src);
      if (ff != null && Math.abs(ff - num(g('LuminaireFlux'))) / ff > 0.02) msgs.push({ level: 'info', code: 'fluxVsFile', col: 'LuminaireFlux', params: { v: fmt(ff, 1) } });
    }
    if (!(num(g('LampFlux')) > 0)) err('noLampFlux', 'LampFlux');
    const lor = num(g('LightOutputRatio'));
    if (lor > 1.05) warn('lorOver1', 'LampFlux', { v: g('LightOutputRatio') });
    plan.status = statusOf(msgs);
    return plan;
  });
}

/** Лампы каталога одного цоколя без измерения своего угла: угол → число ламп. */
export interface Skipped {
  article: string;
  socket: string;
  angles: Array<{ angle: number | null; n: number }>;
}

/**
 * Этап 2: для каждого измерения без ошибок — лампы каталога того же цоколя и того же угла (±0,5°). Таблица —
 * в колонках светодиодной ImportData и скрытых LightOutputRatio (КПД в файле), LampFlux (поток ламп — в файл без
 * округлений) и FileArticle (артикул в файле — без лампы); `files` — файл измерения.
 * LuminaireNumber — «<артикул> + <лампа>», LampType — «LED / <лампа>», NumberOfLampSets — 1, NumberOfLamps — из
 * измерения, LuminousFlux = поток лампы × КПД × число ламп, CCT / CRI — из каталога, Power = мощность лампы × число ламп.
 */
export function lampStage2(t1: ImportTable, plans1: RowPlan[], cat: CatalogLamp[]): { table: ImportTable; skipped: Skipped[] } {
  // скрытые колонки: КПД (для файла) и артикул в файле — без « + <лампа>» (имя файла — с лампой)
  const t: ImportTable = { columns: [...LED_COLUMNS, 'LightOutputRatio', 'LampFlux', 'FileArticle'], rows: [], files: [] };
  const heads = lampHeads(t1);
  const skipped: Skipped[] = [];
  const g = (r: number, c: ImportColumn) => cell(t1, r, c);
  t1.rows.forEach((_, h) => {
    if (heads[h] !== h || plans1[h]?.status === 'error') return;
    const ms = t1.rows.map((__, r) => r).filter((r) => r !== h && heads[r] === h && plans1[r]?.status !== 'error');
    const socket = lc(g(h, 'LampSocket'));
    // порядок: по углу, затем по артикулу лампы (естественно)
    const lamps = cat
      .filter((l) => lc(l.socket) === socket)
      .sort((a, b) => (a.angle ?? 0) - (b.angle ?? 0) || a.article.localeCompare(b.article, undefined, { numeric: true }));
    const miss = new Map<string, { angle: number | null; n: number }>();
    for (const l of lamps) {
      const ms1 = ms.filter((r) => l.angle != null && Math.abs(num(g(r, 'LampBeamAngle')) - l.angle) <= 0.5);
      if (!ms1.length) {
        const k = String(l.angle ?? '');
        const x = miss.get(k) ?? { angle: l.angle ?? null, n: 0 };
        x.n++;
        miss.set(k, x);
        continue;
      }
      for (const r of ms1) {
        const n = num(g(r, 'NumberOfLamps'));
        // КПД — 4 значащие цифры, как в строках 23 и 24 LDT; поток ламп — точно из каталога (v0.46)
        const lor = Number(num(g(r, 'LightOutputRatio')).toPrecision(4));
        const row = t.columns.map(() => '');
        const put = (c: ImportColumn, v: string) => set(row, t, c, v);
        put('Company', g(h, 'Company') || 'MAYTONI GmbH');
        put('LuminaireNumber', `${g(h, 'LuminaireNumber')} + ${l.article}`);
        for (const c of ['LuminaireName', 'TypeIndicator', 'LuminaireLength', 'LuminaireWidth', 'LuminaireHeight', 'LEOlength', 'LEOwidth'] as const) put(c, g(h, c));
        put('SymmetryIndicator', g(r, 'SymmetryIndicator'));
        put('NumberOfLampSets', '1');
        put('NumberOfLamps', String(n));
        put('LampType', `LED / ${l.article}`);
        put('LuminousFlux', fmt(l.flux * lor * n, 1));
        put('CCT', l.cct ? (/^\d+(\.\d+)?$/.test(l.cct.trim()) ? l.cct.trim() : '') : '');
        put('CRI', l.cri ?? '');
        put('Power', l.watts != null ? fmt(l.watts * n, 2) : '');
        put('LightOutputRatio', String(lor));
        put('LampFlux', fmt(l.flux * n, 3));
        put('FileArticle', g(h, 'LuminaireNumber'));
        t.rows.push(row);
        t.files!.push(t1.files?.[r] ?? '');
      }
    }
    if (miss.size) skipped.push({ article: g(h, 'LuminaireNumber'), socket: g(h, 'LampSocket'), angles: [...miss.values()].sort((a, b) => (a.angle ?? 0) - (b.angle ?? 0)) });
  });
  return { table: renumberT(t), skipped };
}

/** Колонка Excel по номеру (0 → A). */
const colName = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : colName(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));

/**
 * Сохранение этапа 1 (как «ImportData — Lamps.xlsx»): у строк измерений поля светильника — формулами на строку
 * светильника, КПД — формулой; Company — MAYTONI GmbH.
 */
export function lampTableForSave(t0: ImportTable): { cells: string[][]; formulas: Map<string, string>; grey: Set<string> } {
  const t = syncLamp(t0);
  const comp = at(t, 'Company');
  const rows = t.rows.map((r) => r.map((x, j) => (j === comp ? 'MAYTONI GmbH' : x)));
  const heads = lampHeads(t);
  const formulas = new Map<string, string>();
  const grey = new Set<string>();
  const L = (c: ImportColumn) => colName(at(t, c));
  rows.forEach((_, r) => {
    if (heads[r] === r) return;
    for (const c of LAMP_COMMON) {
      const ci = at(t, c);
      if (ci < 0) continue;
      const ref = `${colName(ci)}${r + 2}`;
      const src = `${colName(ci)}$${heads[r] + 2}`;
      formulas.set(ref, `IF(${src}="","",${src})`);
      grey.add(ref);
    }
    const n = `${L('NumberOfLamps')}${r + 2}`;
    const lum = `${L('LuminaireFlux')}${r + 2}`;
    const lamp = `${L('LampFlux')}${r + 2}`;
    const ref = `${L('LightOutputRatio')}${r + 2}`;
    formulas.set(ref, `IF(OR(${n}="",${lum}="",${lamp}=""),"",${lum}/(${n}*${lamp}))`);
    grey.add(ref);
  });
  return { cells: [t.columns, ...rows], formulas, grey };
}

/** Сохранение светодиодной таблицы и таблицы этапа 2: значения; скрытая колонка КПД этапа 2 не пишется. */
export function plainTableForSave(t: ImportTable, drop: string[] = []): string[][] {
  const keep = t.columns.map((c, i) => ({ c, i })).filter(({ c }) => !drop.map(lc).includes(lc(c)));
  const comp = at(t, 'Company');
  return [keep.map(({ c }) => c), ...t.rows.map((r) => keep.map(({ i }) => (i === comp ? 'MAYTONI GmbH' : (r[i] ?? ''))))];
}
