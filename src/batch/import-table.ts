/**
 * Пакетная обработка по таблице ImportData (как скрипт MATLAB заказчика):
 * строка таблицы = артикул. С v0.32 таблица строится сама по файлам (открытым или из подключённой папки):
 * строка — файл (пара IES + LDT одного артикула — одна строка, берётся LDT); свою таблицу можно загрузить —
 * строки сопоставляются по артикулу, непустые ячейки заменяют значения из файлов;
 * тело симметрируется по SymmetryIndicator, нормируется (1000 лм × поток из таблицы), поля заполняются
 * из таблицы. NumberOfLampSets > 1 — по файлу на каждый комплект: «<артикул> @ <CCT>K».
 *
 * Размеры в таблице — в метрах (лист Info), в модели — мм. Ширина 0 — круглая форма (длина = диаметр).
 */
import { applyOp, summarize, type Issue, type LampSet, type Photometry, type Symmetry } from '../core/index';
import {
  articleOf,
  gatherGroups,
  groupHeads,
  reorderRows,
  guessSocket,
  inferLinks,
  joinArticle,
  lampsWithoutMeasure,
  refreshMeasures,
  lampOf,
  LIGHT_COLUMNS,
  measureFor,
  measureIndex,
  parseMeasure,
  renumber,
  rowKind,
  sortGroups,
  substituteLamps,
  syncGroups,
  COMMON_COLUMNS,
  type CatalogLamp,
  type Measure,
  type RowKind,
} from './table-groups';
import { colName } from './xlsx-read';

/** Известные колонки (имена как в шаблоне ImportData; сравнение без учёта регистра). */
export const IMPORT_COLUMNS = [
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
  // v0.33: лампы
  'LampSocket',
  'LampBeamAngle',
  'LightOutputRatio',
  // v0.42: поток лампы, с которой мерили (протокол лаборатории) — для КПД измерения
  'MeasuredLampFlux',
  // v0.43: ламповый режим, этап 1 — поток светильника (из файла измерения) и поток ламп измерения
  'LuminaireFlux',
  'LampFlux',
  // v0.44: артикул в файле, если он не равен LuminaireNumber (этап 2 ламповых: «A + 3007» → в файле «A»; скрытая)
  'FileArticle',
  // v0.35: направление максимума силы света (0 — C0, 90 — C90), поворот кратно 90° до симметрирования
  'MaxDirection',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

/** Колонки, где можно перечислить значения по комплектам через запятую. */
const LIST_COLUMNS: ImportColumn[] = ['NumberOfLamps', 'LampType', 'LuminousFlux', 'CCT', 'CRI', 'Power'];

export interface ImportTable {
  /** Заголовки (первая строка листа), в т. ч. незнакомые — они сохраняются при записи. */
  columns: string[];
  /** Ячейки как текст. */
  rows: string[][];
  /**
   * Источник строки — ключ файла (имя без расширения, нижний регистр); '' — строка без файла (добавлена
   * вручную или из загруженной таблицы): тогда файл ищется по LuminaireNumber.
   */
  files?: string[];
  /** Отвязанные от первой строки группы общие поля строки (имена колонок в нижнем регистре). */
  unlinked?: string[][];
  /**
   * Общие поля, которые в исходных файлах группы расходились (взяты из первой строки) — предупреждение;
   * ключ — колонка в нижнем регистре, значение — из файла (для «Отвязать»).
   */
  diverged?: Array<Record<string, string>>;
}

export interface RowMessage {
  /** info — пометка, не влияет на состояние строки (напр. «есть и IES, и LDT»). */
  level: 'error' | 'warning' | 'info';
  code: string;
  col?: ImportColumn;
  params?: Record<string, string | number>;
}

/** Найденные исходные файлы: ключ — имя без расширения в нижнем регистре. */
export type SourceIndex = Map<string, { ies?: string; ldt?: string }>;

export interface OutputPlan {
  /** Имя без расширения. */
  base: string;
  set: number;
  flux: number;
  cct: string;
}

export interface RowPlan {
  row: number;
  article: string;
  /** base — светильник под лампу или измерение «~ угол»: файла не даёт. */
  status: 'ok' | 'warning' | 'error' | 'empty' | 'base';
  kind: RowKind;
  messages: RowMessage[];
  /** Имя исходного файла (с расширением). */
  source?: string;
  /** Ключ исходного файла (имя без расширения, нижний регистр). */
  sourceKey?: string;
  sourceFormats: Array<'IES' | 'LDT'>;
  symmetry: Exclude<Symmetry, 'bilateral' | 'none'> | null;
  outputs: OutputPlan[];
}

export function emptyTable(): ImportTable {
  return { columns: [...IMPORT_COLUMNS], rows: [] };
}

/** Таблица из ячеек листа: первая строка — заголовки; пустые строки в конце отбрасываются. */
export function tableFromCells(cells: string[][]): ImportTable {
  // v0.34: LOR → LightOutputRatio (таблицы, сохранённые в v0.33)
  const columns = (cells[0] ?? []).map((c) => (c.trim().toLowerCase() === 'lor' ? 'LightOutputRatio' : c.trim()));
  const rows = cells.slice(1).map((r) => columns.map((_, i) => (r[i] ?? '').trim()));
  while (rows.length && rows[rows.length - 1].every((c) => !c)) rows.pop();
  return { columns, rows };
}

export const tableToCells = (t: ImportTable): string[][] => [t.columns, ...t.rows];

/** Лист с таблицей: «ImportData», иначе первый лист, где есть колонка LuminaireNumber. */
export function pickSheet<T extends { name: string; rows: string[][] }>(sheets: T[]): T | null {
  const has = (s: T) => (s.rows[0] ?? []).some((c) => c.trim().toLowerCase() === 'luminairenumber');
  return sheets.find((s) => s.name.trim().toLowerCase() === 'importdata' && has(s)) ?? sheets.find(has) ?? null;
}

export function colIdx(t: ImportTable, c: ImportColumn): number {
  const k = c.toLowerCase();
  return t.columns.findIndex((x) => x.toLowerCase() === k);
}

export function cell(t: ImportTable, row: number, c: ImportColumn): string {
  const i = colIdx(t, c);
  return i < 0 ? '' : (t.rows[row]?.[i] ?? '').trim();
}

const num = (s: string) => (s.trim() === '' ? NaN : Number(s.trim().replace(',', '.')));
/**
 * Значения через разделитель (v0.43): «;», «,», перевод строки; у числовых колонок — ещё и пробел
 * («3000 4000 6000»). Тип лампы может содержать пробелы («LED / 3132») — делится только «;», «,», строкой.
 */
const list = (s: string, numeric = false) =>
  s
    .split(numeric ? /[;,\s]+/ : /[;,\r\n]+/)
    .map((x) => x.trim())
    .filter((x) => x !== '');
/** Колонки комплектов, где значения — числа (делятся и пробелом). */
const NUMERIC_LIST = new Set<string>(['NumberOfLamps', 'LuminousFlux', 'CCT', 'CRI', 'Power']);

const SYM: Record<number, Exclude<Symmetry, 'bilateral' | 'none'> | null> = { 0: null, 1: 'axial', 2: 'c0c180', 3: 'c90c270', 4: 'quadrant' };

/** CCT для имени: «3000» → «3000K», «3000K» → «3000K». */
export const cctLabel = (cct: string) => (/k$/i.test(cct.trim()) ? cct.trim().replace(/k$/i, 'K') : `${cct.trim()}K`);

/** Индекс исходных файлов по именам (без расширения, без учёта регистра). */
export function indexSources(names: string[]): SourceIndex {
  const m: SourceIndex = new Map();
  for (const n of names) {
    const ext = /\.(ies|ldt)$/i.exec(n)?.[1]?.toLowerCase() as 'ies' | 'ldt' | undefined;
    if (!ext) continue;
    const key = n.replace(/\.(ies|ldt)$/i, '').trim().toLowerCase();
    const e = m.get(key) ?? {};
    e[ext] = n;
    m.set(key, e);
  }
  return m;
}

/** Значения по комплектам: список из n значений или одно — на все; иначе null (ошибка). */
function perSet(s: string, n: number, numeric = false): string[] | null {
  const v = list(s, numeric);
  if (v.length === 0) return Array(n).fill('');
  if (v.length === 1) return Array(n).fill(v[0]);
  return v.length === n ? v : null;
}

/** Контекст проверки: первые строки групп и измерения ламповых светильников. */
export interface PlanCtx {
  /** Фотометрия исходника по ключу — для проверки направления максимума (необязательно). */
  photometryOf?: (key: string) => Photometry | undefined;
  heads: number[];
  measures: Map<string, Measure[]>;
  /** Каталог ламп — для справки о лампах без измерения их угла. */
  catalog?: CatalogLamp[] | null;
}
export const planCtx = (t: ImportTable, sources: SourceIndex, catalog?: CatalogLamp[] | null, photometryOf?: (key: string) => Photometry | undefined): PlanCtx => ({
  photometryOf,
  heads: groupHeads(t),
  measures: measureIndex(sources.keys()),
  catalog,
});

/** Разбор и проверка строки: что получится и что не так. */
export function planRow(t: ImportTable, row: number, sources: SourceIndex, ctx: PlanCtx = planCtx(t, sources)): RowPlan {
  const g = (c: ImportColumn) => cell(t, row, c);
  const article = g('LuminaireNumber');
  const msgs: RowMessage[] = [];
  const kind = rowKind(t, row, ctx.heads);
  const plan: RowPlan = { row, article, status: 'ok', kind, messages: msgs, sourceFormats: [], symmetry: null, outputs: [] };
  if ((t.rows[row] ?? []).every((c) => !c.trim())) return { ...plan, status: 'empty' };
  const err = (code: string, col?: ImportColumn, params?: RowMessage['params']) => msgs.push({ level: 'error', code, col, params });
  const warn = (code: string, col?: ImportColumn, params?: RowMessage['params']) => msgs.push({ level: 'warning', code, col, params });

  for (const c of ['LuminaireNumber', 'LuminousFlux'] as const) if (colIdx(t, c) < 0) err('noColumn', undefined, { col: c });
  if (!article) err('noArticle', 'LuminaireNumber');

  const useSource = (key: string) => {
    const src = sources.get(key);
    if (!src) return false;
    plan.sourceKey = key;
    plan.source = src.ldt ?? src.ies;
    plan.sourceFormats = [...(src.ldt ? (['LDT'] as const) : []), ...(src.ies ? (['IES'] as const) : [])];
    if (src.ldt && src.ies) msgs.push({ level: 'info', code: 'bothFormats', params: { file: src.ldt } });
    return true;
  };
  const a = articleOf(t, row);
  const list0 = ctx.measures.get(a.base.toLowerCase());
  /** У лампы нет измерения — поток не посчитать, ошибка потока не дублируется. */
  let measureErr = false;

  // размеры, м
  for (const c of ['LuminaireLength', 'LuminaireWidth', 'LuminaireHeight', 'LEOlength', 'LEOwidth'] as const) {
    const s = g(c);
    if (s === '') continue;
    const v = num(s);
    if (!Number.isFinite(v) || v < 0) err('badNumber', c, { v: s });
    else if (v > 10) warn('mmNotM', c, { v: s });
  }
  const typS = g('TypeIndicator');
  if (typS !== '' && !(Number.isInteger(num(typS)) && num(typS) >= 0 && num(typS) <= 3)) err('badType', 'TypeIndicator', { v: typS });
  for (const c of Object.keys(t.diverged?.[row] ?? {})) {
    const col = IMPORT_COLUMNS.find((x) => x.toLowerCase() === c);
    if (col) warn('groupDiff', col, { row: ctx.heads[row] + 1 });
  }

  // измерение «<артикул> ~ <угол>» (v0.41): строка своего файла — источник КПД ламп, в результат не пишется
  if (kind === 'measure') {
    if (!useSource(t.files?.[row] || article.toLowerCase())) err('noSource', 'LuminaireNumber');
    else msgs.push({ level: 'info', code: 'measureRow' });
    const lab = g('MeasuredLampFlux');
    if (lab !== '' && !(num(lab) > 0)) err('badNumber', 'MeasuredLampFlux', { v: lab });
    else if (!(num(g('LightOutputRatio')) > 0)) err('noLampFlux', 'MeasuredLampFlux');
    else if (num(g('LightOutputRatio')) > 1.05) warn('lorOver1', 'MeasuredLampFlux', { v: g('LightOutputRatio') });
    plan.status = msgs.some((m) => m.level === 'error') ? 'error' : msgs.some((m) => m.level === 'warning') ? 'warning' : 'base';
    return plan;
  }

  // светильник под лампу: файла не даёт, проверяются только общие поля
  if (kind === 'lampHead') {
    if (list0?.length) msgs.push({ level: 'info', code: 'measures', params: { list: list0.map((m) => `${m.angle}°${m.acc.length ? ` + ${m.acc.join(' + ')}` : ''}`).join(', ') } });
    else warn('noMeasures');
    // v0.42: лампы каталога без измерения своего угла не подставляются — справка, каких углов не хватает
    if (ctx.catalog?.length && list0?.length) {
      const sk = lampsWithoutMeasure(g('LampSocket'), a.base, ctx.catalog, ctx.measures);
      if (sk.length) {
        const list = sk.map((x) => `${x.angle ?? '?'}°${x.acc.length ? ` + ${x.acc.join(' + ')}` : ''} (${x.n})`).join(', ');
        msgs.push({ level: 'info', code: 'lampsSkipped', params: { socket: g('LampSocket'), list } });
      }
    }
    plan.status = msgs.some((m) => m.level === 'error') ? 'error' : msgs.some((m) => m.level === 'warning') ? 'warning' : 'base';
    return plan;
  }

  if (kind === 'lamp') {
    // лампа: исходник — измерение светильника того же набора комплектующих с тем же углом лампы (v0.42: только точный)
    const ang = num(g('LampBeamAngle'));
    measureErr = true;
    if (!list0?.length) err('noMeasures');
    else {
      const pm = measureFor(t, row, ctx.measures);
      if (pm.m) {
        measureErr = false;
        useSource(pm.m.key);
      } else if (pm.reason === 'noSet') err('noMeasureSet', 'LuminaireNumber', { acc: lampOf(t, row).acc.join(' + ') || '—' });
      else if (!Number.isFinite(ang)) err('noAngle', 'LampBeamAngle');
      else err('noMeasureAngle', 'LampBeamAngle', { want: ang });
    }
    const lor = g('LightOutputRatio');
    if (lor !== '' && !(num(lor) > 0 && num(lor) <= 1.5)) err('badLor', 'LightOutputRatio', { v: lor });
    else if (lor === '' && !measureErr && !(num(g('LuminousFlux')) > 0)) {
      // КПД нет (измерение — абсолютная фотометрия): поток не посчитать, ошибка потока не дублируется
      err('noLor', 'LightOutputRatio');
      measureErr = true;
    }
  } else {
    const key = t.files?.[row] || article.toLowerCase();
    if (key && !useSource(key)) {
      if (list0?.length) {
        // светильник под лампу без цоколя: поток не нужен, ошибка потока не дублируется
        err('needSocket', 'LampSocket');
        measureErr = true;
      }
      else err('noSource', 'LuminaireNumber');
    }
  }

  // симметрия
  const symS = g('SymmetryIndicator');
  if (symS !== '') {
    const s = num(symS);
    if (!(Number.isInteger(s) && s >= 0 && s <= 4)) err('badSymmetry', 'SymmetryIndicator', { v: symS });
    else plan.symmetry = SYM[s];
  }

  // направление максимума: 0 (C0) или 90 (C90); поворот кратно 90°
  const mdS = g('MaxDirection');
  if (mdS !== '') {
    const md = num(mdS);
    if (md !== 0 && md !== 90) err('badMaxDir', 'MaxDirection', { v: mdS });
    else if (plan.sourceKey && ctx.photometryOf) {
      const src = ctx.photometryOf(plan.sourceKey);
      const mx = src && src.photometryType === 'C' ? maxPlane(src) : null;
      if (mx && mx.off > 5) warn('maxOffQuadrant', 'MaxDirection', { c: Math.round(mx.c), q: mx.q, to: md });
    }
  }

  // комплекты: несколько значений ЦТ (и потока и т. д.) через разделитель — по файлу на каждое (v0.43:
  // число вариантов — наибольшая длина списка; NumberOfLampSets > 1 — как раньше)
  const setsS = g('NumberOfLampSets');
  let n = 1;
  if (setsS !== '') {
    n = num(setsS);
    if (!(Number.isInteger(n) && n >= 1 && n <= 20)) {
      err('badSets', 'NumberOfLampSets', { v: setsS });
      n = 1;
    }
  }
  n = Math.max(n, ...LIST_COLUMNS.map((c) => list(g(c), NUMERIC_LIST.has(c)).length));
  const lst = (c: ImportColumn) => perSet(g(c), n, NUMERIC_LIST.has(c));
  const fluxes = lst('LuminousFlux');
  if (!fluxes) err('listLength', 'LuminousFlux', { n, got: list(g('LuminousFlux'), true).length });
  else if (fluxes.some((f) => !(num(f) > 0)) && !measureErr) err('badFlux', 'LuminousFlux', { v: g('LuminousFlux') || '—' });
  const ccts = lst('CCT');
  for (const c of ['NumberOfLamps', 'LampType', 'CRI', 'Power'] as const) {
    if (!lst(c)) err('listLength', c, { n, got: list(g(c), NUMERIC_LIST.has(c)).length });
  }
  for (const c of ['NumberOfLamps', 'Power'] as const) {
    const v = lst(c);
    if (v && v.some((x) => x !== '' && !Number.isFinite(num(x)))) err('badNumber', c, { v: g(c) });
  }
  if (!ccts) err('listLength', 'CCT', { n, got: list(g('CCT'), true).length });
  else if (n > 1) {
    if (ccts.some((c) => !c)) err('cctNeeded', 'CCT');
    else if (new Set(ccts.map((c) => cctLabel(c).toLowerCase())).size < n) err('cctRepeat', 'CCT');
  }

  if (fluxes && ccts && article) {
    plan.outputs = fluxes.map((f, i) => ({
      base: n > 1 ? `${article} @ ${cctLabel(ccts[i])}` : article,
      set: i,
      flux: num(f),
      cct: ccts[i],
    }));
  }
  plan.status = msgs.some((m) => m.level === 'error') ? 'error' : msgs.some((m) => m.level === 'warning') ? 'warning' : 'ok';
  return plan;
}

/**
 * Проверка всей таблицы: повторы артикулов — у второй и следующих строк ошибка (одинаковые имена файлов);
 * лампы одного светильника с одним углом обязаны иметь одинаковый КПД.
 */
export function planTable(
  t: ImportTable,
  sources: SourceIndex,
  catalog?: CatalogLamp[] | null,
  photometryOf?: (key: string) => Photometry | undefined,
): RowPlan[] {
  const ctx = planCtx(t, sources, catalog, photometryOf);
  const plans = t.rows.map((_, i) => planRow(t, i, sources, ctx));
  const bad = (p: RowPlan, code: string, col: ImportColumn, params: RowMessage['params']) => {
    p.messages.push({ level: 'error', code, col, params });
    p.status = 'error';
  };
  const seen = new Map<string, number>();
  for (const p of plans) {
    if (!p.article) continue;
    const k = p.article.toLowerCase();
    if (seen.has(k)) bad(p, 'duplicate', 'LuminaireNumber', { row: seen.get(k)! + 1 });
    else seen.set(k, p.row);
  }
  return plans;
}

/** Размеры корпуса / светящей части из метров таблицы. Ширина 0 — круг. */
function dims(lengthM: string, widthM: string, heightM: string, prev: Photometry['luminaire']): Photometry['luminaire'] {
  const mm = (s: string, d: number) => (s === '' ? d : Math.round(num(s) * 1000 * 100) / 100);
  const length = mm(lengthM, prev.length);
  const width = mm(widthM, prev.width);
  const height = mm(heightM, prev.height);
  return { shape: width === 0 && length > 0 ? 'circle' : 'rect', length, width, height };
}

/**
 * Плоскость максимума силы света (γ > 0,5°): C, ближайший квадрант (0 / 90 / 180 / 270) и отклонение от него.
 * Осевая симметрия или «обе плоскости» — направления нет (null).
 */
export function maxPlane(p: Photometry): { c: number; q: number; off: number } | null {
  if (p.photometryType !== 'C' || p.symmetry === 'axial' || p.symmetry === 'quadrant') return null;
  let best = -1;
  let bc = 0;
  p.hAngles.forEach((c, i) =>
    p.vAngles.forEach((gm, j) => {
      if (gm <= 0.5 || gm >= 179.5) return;
      const v = p.candela[i]?.[j] ?? 0;
      if (v > best + 1e-9) {
        best = v;
        bc = c;
      }
    }),
  );
  if (best <= 0) return null;
  const c = ((bc % 360) + 360) % 360;
  const q = (Math.round(c / 90) * 90) % 360;
  const off = Math.min(Math.abs(c - q), 360 - Math.abs(c - q));
  return { c, q, off };
}

/** Угол поворота вокруг Z (0 / 90 / 180 / 270) по MaxDirection; 0 — не поворачивать. */
export function maxRotation(p: Photometry, md: string): number {
  if (md.trim() === '') return 0;
  const to = num(md);
  if (to !== 0 && to !== 90) return 0;
  const mx = maxPlane(p);
  if (!mx) return 0;
  return (((to - mx.q) % 360) + 360) % 360;
}

/**
 * Файл для комплекта set строки: симметрия → нормировка (поток светильника = поток из таблицы,
 * т. е. 1000 лм в кд/клм × Φ) → поля из таблицы.
 */
export function applyRow(p0: Photometry, t: ImportTable, row: number, set: number, plan0?: RowPlan): { photometry: Photometry; issues: Issue[]; ityp?: number } {
  // v0.43: готовый план строки (из planTable) — без повторной проверки всей таблицы на каждой строке
  const plan = plan0 ?? planRow(t, row, new Map([[cell(t, row, 'LuminaireNumber').toLowerCase(), { ldt: 'x.ldt' }]]));
  const g = (c: ImportColumn) => cell(t, row, c);
  const n = plan.outputs.length || 1;
  const pick = (c: ImportColumn) => (perSet(g(c), n, NUMERIC_LIST.has(c)) ?? [])[set] ?? '';
  const issues: Issue[] = [];
  let p = p0;
  // поворот кратно 90°: плоскость максимума силы света → C0 или C90 (до симметрирования); корпус — вместе со светом
  const rot = maxRotation(p, g('MaxDirection'));
  if (rot) {
    const r = applyOp(p, { op: 'rotate', axis: 'z', angle: rot });
    p = r.photometry;
    issues.push(...r.issues);
  }
  if (plan.symmetry && p.photometryType === 'C') {
    const r = applyOp(p, { op: 'symmetrize', symmetry: plan.symmetry });
    p = r.photometry;
    issues.push(...r.issues);
  }
  // v0.46: известен поток ламп (этап 2 ламповых) — поток светильника = поток ламп × КПД без округлений
  // (иначе поток ламп в файле = округлённый поток / КПД, например 1600.02 вместо 1600)
  const lampTotal = num(g('LampFlux'));
  const lor0 = num(g('LightOutputRatio'));
  const exact = plan.kind !== 'lamp' && lampTotal > 0 && lor0 > 0;
  const flux = exact ? lampTotal * lor0 : (plan.outputs[set]?.flux ?? num(pick('LuminousFlux')));
  const r = applyOp(p, { op: 'normalize', mode: 'flux', value: flux });
  p = r.photometry;
  issues.push(...r.issues);

  const q: Photometry = structuredClone(p);
  const company = g('Company');
  const name = g('LuminaireName');
  if (company) q.meta.manufacturer = company;
  if (name) q.meta.luminaireName = name;
  q.meta.article = g('FileArticle') || g('LuminaireNumber');
  q.luminaire = dims(g('LuminaireLength'), g('LuminaireWidth'), g('LuminaireHeight'), q.luminaire);
  const lum = dims(g('LEOlength'), g('LEOwidth'), '', q.luminous);
  // правило пакета: высота светящей части — 0 (в LDT — строки 18–21, в IES — высота при «отверстии»; v0.47)
  q.luminous = { ...lum, height: 0 };
  if (rot === 90 || rot === 270) {
    // поворот на 90° / 270°: длина ↔ ширина (у прямоугольных; круглые не меняются)
    const swap = (d: Photometry['luminaire']) => (d.shape === 'rect' ? { ...d, length: d.width, width: d.length } : d);
    q.luminaire = swap(q.luminaire);
    q.luminous = swap(q.luminous);
  }

  const countS = pick('NumberOfLamps');
  const count = countS === '' ? (q.lamps[0]?.count ?? 1) : Math.round(num(countS));
  const watts = pick('Power') === '' ? (q.lamps[0]?.watts ?? q.inputWatts) : num(pick('Power'));
  const lamp: LampSet = {
    count,
    flux,
    type: pick('LampType') || q.lamps[0]?.type || '',
    cct: pick('CCT') || q.lamps[0]?.cct || '',
    cri: pick('CRI') || q.lamps[0]?.cri || '',
    watts,
  };
  const lor = num(g('LightOutputRatio'));
  if (plan.kind === 'lamp') {
    // лампа: относительная фотометрия, поток лампы = поток светильника / КПД
    lamp.count = 1;
    lamp.flux = lor > 0 ? flux / lor : flux;
  } else if (exact) {
    lamp.flux = lampTotal;
  } else if (lor > 0 && count > 0) {
    // v0.43: ламповый светильник (таблица второго этапа): поток всех ламп = поток светильника / КПД
    lamp.flux = flux / lor;
  }
  q.lamps = [lamp];
  q.absolute = plan.kind !== 'lamp' && count < 0;
  q.inputWatts = watts;
  const ityp = num(g('TypeIndicator'));
  q.ldt = {
    ...(q.ldt ?? { luminousHeights: [0, 0, 0, 0], dff: 0, lorl: 100, conversionFactor: 1, measurementTilt: 0, directRatios: [], fileNameField: '', dateUser: '' }),
    // Ityp: из таблицы, если задан; иначе — по правилу записи (house.ts, ldtTypeIndicator)
    ityp: Number.isInteger(ityp) ? ityp : (q.ldt?.ityp ?? (plan.symmetry === 'axial' ? 1 : 3)),
    // правило пакета «По таблице»: высоты светящей части во всех четырёх плоскостях — 0
    luminousHeights: [0, 0, 0, 0],
  };
  return { photometry: q, issues, ityp: g('TypeIndicator') !== '' && Number.isInteger(ityp) ? ityp : undefined };
}

// ——— таблица по файлам (v0.32)

/** Файл-источник: формат и разобранная фотометрия. */
export interface SourceFile {
  /** Имя файла с расширением. */
  name: string;
  fmt: 'ies' | 'ldt';
  photometry: Photometry;
}

/** Файлы одного артикула (имя без расширения). */
export interface SourceGroup {
  key: string;
  /** Имя без расширения, как в файле. */
  base: string;
  ldt?: SourceFile;
  ies?: SourceFile;
}

export const sourceKey = (name: string) => name.replace(/\.(ies|ldt)$/i, '').trim().toLowerCase();

/** Группы по артикулу (имени без расширения), в порядке первых появлений. */
export function groupSources(files: SourceFile[]): Map<string, SourceGroup> {
  const m = new Map<string, SourceGroup>();
  for (const f of files) {
    const key = sourceKey(f.name);
    const g = m.get(key) ?? { key, base: f.name.replace(/\.(ies|ldt)$/i, '').trim() };
    g[f.fmt] = f;
    m.set(key, g);
  }
  return m;
}

/** Индекс для planRow по группам. */
export const groupIndex = (groups: Map<string, SourceGroup>): SourceIndex =>
  new Map([...groups].map(([k, g]) => [k, { ldt: g.ldt?.name, ies: g.ies?.name }]));

/** Фотометрия строки: LDT приоритетнее IES. */
export const groupPhotometry = (g: SourceGroup | undefined): SourceFile | undefined => g?.ldt ?? g?.ies;

const trimNum = (v: number, d: number) => (Number.isFinite(v) ? String(Number(v.toFixed(d))) : '');
const metres = (mm: number) => trimNum(mm / 1000, 4);

/**
 * Строка таблицы по фотометрии файла (обратное к applyRow): размеры в метрах (ширина 0 — круг), комплекты
 * ламп — списками через запятую, поток комплекта — поток светильника × Φк / Φ1, симметрия 0 (не менять),
 * TypeIndicator пусто (Ityp — по правилу записи).
 */
export function rowFromPhotometry(p: Photometry, article: string, columns: string[]): string[] {
  const lamps = p.lamps.length ? p.lamps : [{ count: 1, flux: null, type: '', cct: '', cri: '', watts: p.inputWatts }];
  const total = summarize(p).flux.total;
  const f1 = lamps[0].flux ?? 0;
  const join = (xs: string[]) => (xs.every((x) => x === xs[0]) ? xs[0] : xs.join(', '));
  const v: Partial<Record<ImportColumn, string>> = {
    Company: 'MAYTONI GmbH',
    LuminaireNumber: article,
    LuminaireName: p.meta.luminaireName,
    TypeIndicator: '',
    SymmetryIndicator: '0',
    LuminaireLength: metres(p.luminaire.length),
    LuminaireWidth: metres(p.luminaire.shape === 'circle' ? 0 : p.luminaire.width),
    LuminaireHeight: metres(p.luminaire.height),
    LEOlength: metres(p.luminous.length),
    LEOwidth: metres(p.luminous.shape === 'circle' ? 0 : p.luminous.width),
    NumberOfLampSets: String(lamps.length),
    NumberOfLamps: join(lamps.map((l) => String(p.absolute ? -1 : l.count))),
    LampType: join(lamps.map((l) => l.type.trim())),
    LuminousFlux: join(lamps.map((l) => trimNum(f1 > 0 && l.flux != null ? (total * l.flux) / f1 : total, 1))),
    CCT: join(lamps.map((l) => l.cct.trim())),
    CRI: join(lamps.map((l) => l.cri.trim())),
    Power: join(lamps.map((l) => (l.watts != null ? trimNum(l.watts, 2) : ''))),
  };
  return columns.map((c) => {
    const k = IMPORT_COLUMNS.find((x) => x.toLowerCase() === c.toLowerCase());
    return k ? (v[k] ?? '') : '';
  });
}

/** Измерения ламповых светильников по группам файлов (имена — с регистром файлов). */
export const measuresOf = (groups: Map<string, SourceGroup>) => measureIndex([...groups.values()].map((g) => g.base));

/** Поток светильника из файла (лм) по ключу группы — для КПД измерения (v0.42). */
export const fluxOfGroups =
  (groups: Map<string, SourceGroup>) =>
  (key: string): number | null => {
    const f = groupPhotometry(groups.get(key));
    const v = f ? summarize(f.photometry).flux.total : null;
    return v != null && v > 0 ? v : null;
  };

/** КПД файла (доля) по ключу группы — для строк измерений без потока лампы. */
export const lorOfGroups =
  (groups: Map<string, SourceGroup>) =>
  (key: string): number | null => {
    const f = groupPhotometry(groups.get(key));
    const lor = f ? summarize(f.photometry).lor : null;
    return lor != null ? lor / 100 : null;
  };

/**
 * Таблица по группам файлов: строка на артикул, ID — по порядку. Строки одного базового артикула — подряд,
 * общие поля — из первой строки группы (расхождения в файлах — предупреждение). Измерения ламповых светильников
 * («<артикул> ~ <угол>»): строка светильника под лампу (одна на артикул, файла не даёт) и строка на каждое
 * измерение (v0.41: угол из имени — в LampBeamAngle, КПД файла — в LightOutputRatio; в результат не пишется);
 * с каталогом ламп сразу подставляются лампы.
 */
export function tableFromSources(groups: Map<string, SourceGroup>, catalog?: CatalogLamp[] | null): ImportTable {
  const columns = [...IMPORT_COLUMNS];
  const rows: string[][] = [];
  const files: string[] = [];
  const lampHeads = new Set<string>();
  const ci = (c: ImportColumn) => columns.indexOf(c);
  for (const g of groups.values()) {
    const f = groupPhotometry(g);
    if (!f) continue;
    const ms = parseMeasure(g.base);
    if (ms) {
      const k = ms.base.toLowerCase();
      const socket = guessSocket(ms.base, ...f.photometry.lamps.map((l) => l.type));
      if (!lampHeads.has(k)) {
        lampHeads.add(k);
        const r = rowFromPhotometry(f.photometry, ms.base, columns);
        for (const c of LIGHT_COLUMNS) r[ci(c)] = '';
        r[ci('LampSocket')] = socket;
        rows.push(r);
        files.push('');
      }
      const m = rowFromPhotometry(f.photometry, joinArticle({ base: ms.base, measure: trimNum(ms.angle, 1), parts: ms.acc, mode: '' }), columns);
      const lor = summarize(f.photometry).lor;
      m[ci('LampSocket')] = socket;
      m[ci('LampBeamAngle')] = trimNum(ms.angle, 1);
      m[ci('LightOutputRatio')] = lor != null ? trimNum(lor / 100, 3) : '';
      rows.push(m);
      files.push(g.key);
      continue;
    }
    rows.push(rowFromPhotometry(f.photometry, g.base, columns));
    files.push(g.key);
  }
  let t: ImportTable = sortGroups({ columns, rows, files });
  const heads = groupHeads(t);
  t = {
    ...t,
    unlinked: t.rows.map(() => []),
    diverged: t.rows.map((_, r) =>
      // измерения в результат не пишутся — расхождения их общих полей не важны
      heads[r] === r || rowKind(t, r, heads) === 'measure' ? {} : Object.fromEntries(COMMON_COLUMNS.filter((c) => cell(t, r, c) !== cell(t, heads[r], c)).map((c) => [c.toLowerCase(), cell(t, r, c)])),
    ),
  };
  t = refreshMeasures(syncGroups(t), lorOfGroups(groups), fluxOfGroups(groups));
  if (catalog?.length) t = substituteLamps(t, catalog, measuresOf(groups)).table;
  return renumber(t);
}

/**
 * Загрузить свою таблицу поверх построенной: строки сопоставляются по артикулу (LuminaireNumber, без учёта
 * регистра; или по ключу файла строки), непустые ячейки загруженной таблицы заменяют значения из файлов;
 * незнакомые колонки добавляются; строки без пары добавляются (без файла — будет ошибка «нет файла»).
 * Общие поля строки комплектации, не совпадающие с первой строкой группы, — отвязаны.
 */
export function mergeTable(base: ImportTable, loaded: ImportTable): { table: ImportTable; matched: number; added: number } {
  const columns = [...base.columns];
  for (const c of loaded.columns) if (c && !columns.some((x) => x.toLowerCase() === c.toLowerCase())) columns.push(c);
  const at = (cols: string[], name: string) => cols.findIndex((x) => x.toLowerCase() === name.toLowerCase());
  const rows = base.rows.map((r) => columns.map((c) => { const i = at(base.columns, c); return i < 0 ? '' : (r[i] ?? ''); }));
  const files = [...(base.files ?? base.rows.map(() => ''))];
  const unlinked = base.rows.map((_, i) => [...(base.unlinked?.[i] ?? [])]);
  const diverged: Array<Record<string, string>> = base.rows.map((_, i) => ({ ...(base.diverged?.[i] ?? {}) }));
  const artB = at(columns, 'LuminaireNumber');
  const artL = at(loaded.columns, 'LuminaireNumber');
  let matched = 0;
  let added = 0;
  const touched = new Set<number>();
  /** Порядок строк — как в загруженной таблице (сохранённый порядок), строки только из файлов — после. */
  const rank = new Map<number, number>();
  for (const lr of loaded.rows) {
    if (lr.every((x) => !x.trim())) continue;
    const art = (artL >= 0 ? lr[artL] : '').trim().toLowerCase();
    let ri = art ? rows.findIndex((r, i) => (artB >= 0 && r[artB].trim().toLowerCase() === art) || files[i] === art) : -1;
    if (ri < 0) {
      rows.push(columns.map(() => ''));
      files.push('');
      unlinked.push([]);
      diverged.push({});
      ri = rows.length - 1;
      added++;
    } else matched++;
    touched.add(ri);
    if (!rank.has(ri)) rank.set(ri, rank.size);
    loaded.columns.forEach((c, li) => {
      const v = (lr[li] ?? '').trim();
      const bi = at(columns, c);
      if (v !== '' && bi >= 0) rows[ri][bi] = v;
    });
  }
  // значения из таблицы важнее расхождений файлов
  for (const i of touched) diverged[i] = {};
  let t: ImportTable = { columns, rows, files, unlinked, diverged };
  if (rank.size) {
    const order = rows.map((_, i) => i).sort((a, b) => (rank.get(a) ?? rank.size + a) - (rank.get(b) ?? rank.size + b));
    t = gatherGroups(reorderRows(t, order));
  } else t = sortGroups(t);
  t = renumber(syncGroups(inferLinks(t)));
  return { table: t, matched, added };
}

/**
 * Таблица для сохранения: ID — номер строки, Company — MAYTONI GmbH; в xlsx общие поля строк комплектаций —
 * формула-ссылка на первую строку группы с серой заливкой (отвязанные — значения).
 */
export function tableForSave(t0: ImportTable): { cells: string[][]; formulas: Map<string, string>; grey: Set<string> } {
  let t = renumber(t0);
  const comp = colIdx(t, 'Company');
  if (comp >= 0) t = { ...t, rows: t.rows.map((r) => r.map((x, j) => (j === comp ? 'MAYTONI GmbH' : x))) };
  const heads = groupHeads(t);
  const formulas = new Map<string, string>();
  const grey = new Set<string>();
  t.rows.forEach((_, r) => {
    if (heads[r] === r) return;
    for (const c of COMMON_COLUMNS) {
      const ci = colIdx(t, c);
      if (ci < 0 || t.unlinked?.[r]?.includes(c.toLowerCase())) continue;
      const ref = `${colName(ci)}${r + 2}`;
      const src = `${colName(ci)}$${heads[r] + 2}`;
      // пустая ячейка первой строки — пусто, а не 0
      formulas.set(ref, `IF(${src}="","",${src})`);
      grey.add(ref);
    }
  });
  return { cells: tableToCells(t), formulas, grey };
}

/** CSV: «;» (Excel в русской локали), UTF-8 с BOM. */
export function tableToCsv(t: ImportTable): string {
  t = { ...t, rows: tableForSave(t).cells.slice(1) };
  const q = (v: string) => (/[;"\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return '\ufeff' + tableToCells(t).map((r) => r.map((v) => q(v ?? '')).join(';')).join('\r\n') + '\r\n';
}

/** Чтение CSV: разделитель — «;», «,» или табуляция (по первой строке), кавычки по RFC 4180. */
export function cellsFromCsv(text: string): string[][] {
  const src = text.replace(/^\ufeff/, '');
  const first = src.split(/\r?\n/, 1)[0] ?? '';
  const cnt = (ch: string) => first.split(ch).length - 1;
  const sep = cnt(';') >= cnt(',') && cnt(';') >= cnt('\t') ? ';' : cnt('\t') > cnt(',') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQ) {
      if (ch === '"' && src[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === sep) {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
}
