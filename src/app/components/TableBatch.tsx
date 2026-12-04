/**
 * Пакетная обработка «По таблице» (с v0.32): таблица строится сама по файлам — открытым или всем файлам
 * подключённой папки (пара IES + LDT одного артикула — одна строка, берётся LDT); правка в окне, сохранение
 * в .xlsx / .csv, загрузка своей таблицы по шаблону ImportData (строки — по артикулу, непустые ячейки заменяют
 * значения из файлов); запуск — файлы IES / LDT в папки IES\\ и LDT\\ выбранной папки (или ZIP).
 *
 * v0.33 — комплектация: артикул показан тремя колонками (Артикул · Комплектация · Режим), строки одного артикула
 * — группа, общие поля наследуются от первой строки (серые; двойной щелчок — отвязать); светильники под лампу
 * и строки ламп из каталога ламп. Логика строк — src/batch/import-table.ts и src/batch/table-groups.ts.
 */
import JSZip from 'jszip';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as RMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { parseFile } from '../../core/index';
import { houseIES, houseLDT } from '../../batch/house';
import { houseCtx } from '../user';
import {
  applyRow,
  cellsFromCsv,
  colIdx,
  groupIndex,
  groupPhotometry,
  groupSources,
  IMPORT_COLUMNS,
  fluxOfGroups,
  lorOfGroups,
  measuresOf,
  mergeTable,
  pickSheet,
  planTable,
  tableForSave,
  tableFromCells,
  tableFromSources,
  tableToCsv,
  type ImportTable,
  type RowMessage,
  type RowPlan,
  type SourceFile,
  type SourceGroup,
} from '../../batch/import-table';
import {
  CATALOG_COLUMNS,
  COMMON_COLUMNS,
  LIGHT_COLUMNS,
  catalogFromCells,
  catalogFromXlsx,
  filterRows,
  findLamp,
  groupEnd,
  groupHeads,
  groupKey,
  reorderRows,
  sortGroups,
  insertRows,
  joinArticle,
  lampCells,
  acceptDiverged,
  natCmp,
  refreshLamps,
  refreshMeasures,
  sortOneGroup,
  unlinkDiverged,
  parseMeasure,
  partsFromText,
  partsText,
  renumber,
  splitArticle,
  substituteLamps,
  syncGroups,
  type CatalogLamp,
} from '../../batch/table-groups';
import { readXlsx, writeXlsx } from '../../batch/xlsx-read';
import { canWriteFolders, ensureWrite, pickOutputDir, writeInto } from '../project-folder';
import { safeFileName, saveFile, saveFileTypes } from '../save-file';
import { load, save } from '../storage';
import type { OpenFile } from '../doc';
import type { BatchInputFile } from './BatchPanel';
import { IesDimsToggle } from './IesDimsToggle';
import { PopMenu, type PopItem } from './PopMenu';

type Filter = 'all' | 'warning' | 'error';
type SrcMode = 'open' | 'folder';
interface Progress {
  done: number;
  total: number;
  current: string;
}
interface Result {
  written: number;
  rows: number;
  errors: Array<{ file: string; msg: string }>;
  zip?: Uint8Array;
  where: string;
}

/** Колонка на экране: файл, три части артикула или колонка таблицы (ci — её индекс). */
type ColKind = 'file' | 'base' | 'parts' | 'mode' | 'data';
interface Col {
  id: string;
  kind: ColKind;
  ci: number;
  /** Имя колонки таблицы в нижнем регистре ('' — не колонка таблицы). */
  name: string;
  label: string;
  title?: string;
}
interface CellInfo {
  edit: boolean;
  cls: string;
  /** Серая наследуемая ячейка — двойной щелчок предлагает отвязать. */
  inherit?: boolean;
  unlinked?: boolean;
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const lc = (s: string) => s.toLowerCase();
const COMMON = new Set(COMMON_COLUMNS.map(lc));
const LIGHT = new Set(LIGHT_COLUMNS.map(lc));
const FROM_CATALOG = new Set(CATALOG_COLUMNS.map(lc));
/** Не показываются: ID — номер строки слева, Company — всегда MAYTONI GmbH, артикул — тремя колонками. */
const HIDDEN = new Set(['id', 'company', 'luminairenumber']);
/** Порядок колонок на экране (остальные — следом, в порядке таблицы). */
const SHOW_ORDER = [
  'LuminaireName',
  'TypeIndicator',
  'SymmetryIndicator',
  'MaxDirection',
  'LuminaireLength',
  'LuminaireWidth',
  'LuminaireHeight',
  'LEOlength',
  'LEOwidth',
  'LampSocket',
  'LampBeamAngle',
  'LightOutputRatio',
  'MeasuredLampFlux',
  'NumberOfLampSets',
  'NumberOfLamps',
  'LampType',
  'LuminousFlux',
  'CCT',
  'CRI',
  'Power',
].map(lc);
const ST_W = 74;
/** Наборы колонок (v0.34): всегда видны № и состояние, SourceFile, BaseNumber, Accessories, Mode. */
type ColSet = 'body' | 'led' | 'lamps' | 'all';
const COL_SETS: Record<Exclude<ColSet, 'all'>, string[]> = {
  body: ['LuminaireName', 'TypeIndicator', 'MaxDirection', 'LuminaireLength', 'LuminaireWidth', 'LuminaireHeight', 'LEOlength', 'LEOwidth'].map(lc),
  led: ['LuminaireName', 'SymmetryIndicator', 'MaxDirection', 'NumberOfLampSets', 'NumberOfLamps', 'LuminousFlux', 'CCT', 'CRI', 'Power'].map(lc),
  lamps: ['LampSocket', 'LampType', 'LampBeamAngle', 'MeasuredLampFlux', 'LightOutputRatio', 'LuminousFlux', 'CCT', 'CRI', 'Power'].map(lc),
};
/** Колонки с кодами: в ячейке — код и расшифровка, правка — списком. */
const ENUMS: Record<string, string[]> = {
  symmetryindicator: ['', '0', '1', '2', '3', '4'],
  maxdirection: ['', '0', '90'],
};
const SORT_KEY = (v: string) => {
  const n = Number(v.trim().replace(',', '.'));
  return v.trim() !== '' && Number.isFinite(n) ? n : null;
};
/** Сравнение значений ячеек: числа как числа, иначе естественно; пустые — в конце. */
const cellCmp = (a: string, b: string) => {
  if (!a.trim() || !b.trim()) return (a.trim() ? 0 : 1) - (b.trim() ? 0 : 1);
  const x = SORT_KEY(a);
  const y = SORT_KEY(b);
  return x != null && y != null ? x - y : natCmp(a, b);
};
/** Фильтр колонки: «>500», «<=0.1», «=36» — числа; иначе — «содержит» без учёта регистра. */
const matchFilter = (v: string, f: string) => {
  const m = /^(>=|<=|>|<|=)\s*(-?\d+(?:[.,]\d+)?)$/.exec(f.trim());
  if (m) {
    const x = SORT_KEY(v);
    const y = Number(m[2].replace(',', '.'));
    if (x == null) return false;
    return m[1] === '>' ? x > y : m[1] === '<' ? x < y : m[1] === '>=' ? x >= y : m[1] === '<=' ? x <= y : Math.abs(x - y) < 1e-9;
  }
  return v.toLowerCase().includes(f.trim().toLowerCase());
};
const DEF_W: Record<string, number> = { file: 190, base: 220, parts: 210, mode: 90 };

/** Значок состояния строки. */
function StatusIcon({ s }: { s: RowPlan['status'] }) {
  const d =
    s === 'ok'
      ? 'M5 12.5l4.5 4.5L19 7.5'
      : s === 'warning'
        ? 'M12 4 2.8 20h18.4L12 4zM12 10v4.5M12 17.5v.01'
        : s === 'error'
          ? 'M6 6l12 12M18 6 6 18'
          : s === 'base'
            ? 'M7 12h10'
            : '';
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

const ICONS = {
  addRow: 'M4 5h16M4 10h16M12 14v6M9 17h6',
  delRow: 'M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  redo: 'm15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
  load: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 18v-7M9 14l3-3 3 3',
  save: 'M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM7 3v5h8V3M7 21v-7h10v7',
  paste: 'M9 4h6v3H9zM9 5.5H6a1 1 0 0 0-1 1V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6.5a1 1 0 0 0-1-1h-3M8.5 12h7M8.5 16h5',
  refresh: 'M20 11a8 8 0 0 0-14.9-3.5M4 4v4h4M4 13a8 8 0 0 0 14.9 3.5M20 20v-4h-4',
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z',
  table: 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
  plug: 'M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5',
  caret: 'M7 10l5 5 5-5',
  right: 'M10 7l5 5-5 5',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  unlink: 'M9 15l-1.5 1.5a3 3 0 0 1-4.2-4.2L6 9.5M15 9l1.5-1.5a3 3 0 0 1 4.2 4.2L18 14.5M4 4l16 16',
  expand: 'M7 7l5 5 5-5M7 13l5 5 5-5',
  collapse: 'M7 11l5-5 5 5M7 17l5-5 5 5',
  noFilter: 'M4 5h16l-6 7v6l-4 2v-8zM3 3l18 18',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7M12 17h.01',
};
const Ico = ({ d, size = 16 }: { d: string; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

/** Открытый файл как источник: текущее состояние (с правками), формат — по расширению имени. */
function openSource(f: OpenFile): SourceFile {
  const m = /\.(ies|ldt)$/i.exec(f.name);
  const fmt = (m?.[1].toLowerCase() as 'ies' | 'ldt' | undefined) ?? (f.parse.photometry.source.format === 'IES' ? 'ies' : 'ldt');
  return { name: m ? f.name : `${f.name}.${fmt}`, fmt, photometry: f.parse.photometry };
}

interface Props {
  openFiles: OpenFile[];
  /** Подключённая папка: все её файлы IES / LDT. */
  folder: { name: string; count: number; files: () => Promise<BatchInputFile[]> } | null;
}

export function TableBatch({ openFiles, folder }: Props) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<SrcMode>(folder ? 'folder' : 'open');
  /** Файлы папки, разобранные один раз (ключ — имя папки и число файлов). */
  const [folderGroups, setFolderGroups] = useState<{ sig: string; groups: Map<string, SourceGroup>; errors: number } | null>(null);
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null);
  const [table, setTable] = useState<ImportTable | null>(null);
  const [tableName, setTableName] = useState('ImportData');
  const [past, setPast] = useState<ImportTable[]>([]);
  const [future, setFuture] = useState<ImportTable[]>([]);
  const [dirty, setDirty] = useState(false);
  const [builtFrom, setBuiltFrom] = useState('');
  const [outDir, setOutDir] = useState<FileSystemDirectoryHandle | null>(null);
  const [fmt, setFmt] = useState(() => load('tbl-formats', { ies: true, ldt: true }));
  /** Выделенный прямоугольник: строки таблицы r0 / r1 (по видимому порядку между ними), колонки — позиции в cols. */
  const [range, setRange] = useState<{ r0: number; c0: number; r1: number; c1: number } | null>(null);
  const dragRef = useRef(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [edit, setEdit] = useState<{ r: number; col: string; text: string } | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [widths, setWidths] = useState<Record<string, number>>(() => load('tbl-widths', {}));
  const [menu, setMenu] = useState<{ x: number; y: number; items: PopItem[] } | null>(null);
  /** Каталог ламп — только на время работы окна (в браузере не запоминается). */
  const [catalog, setCatalog] = useState<{ name: string; lamps: CatalogLamp[] } | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  /** Развёрнутые группы (ключ — базовый артикул в нижнем регистре); по умолчанию все свёрнуты. */
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [colFilters, setColFilters] = useState<Record<string, string>>({});
  const [sortBy, setSortBy] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  /** Этап (v0.42): 1 — подготовка (файлы, метаданные, измерения), 2 — лампы из каталога. */
  const [stage, setStage] = useState<'prep' | 'lamps'>('prep');
  const [colSet, setColSetState] = useState<ColSet>(() => load<ColSet>('tbl-colset', 'all'));
  const setColSet = (s: ColSet) => {
    setColSetState(s);
    save('tbl-colset', s);
    setRange(null);
  };
  const [showProblems, setShowProblems] = useState(false);
  const [probW, setProbW] = useState<number>(() => load('tbl-probw', 320));
  const [helpAt, setHelpAt] = useState<{ x: number; y: number } | null>(null);
  const [scrollTo, setScrollTo] = useState<{ r: number; col: string } | null>(null);
  const cancelRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadInput = useRef<HTMLInputElement>(null);
  const catInput = useRef<HTMLInputElement>(null);
  const fsa = canWriteFolders();

  useEffect(() => save('tbl-formats', fmt), [fmt]);
  // папку отключили — источник «открытые файлы»
  useEffect(() => {
    if (!folder && mode === 'folder') setMode('open');
  }, [folder, mode]);

  // Ctrl + колесо — прокрутка по горизонтали (вместо масштаба страницы); колесо над полосой прокрутки — тоже
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const r = el.getBoundingClientRect();
      const bar = el.offsetHeight - el.clientHeight;
      const onBar = bar > 0 && e.clientY >= r.bottom - bar - 2;
      if (!e.ctrlKey && !onBar) return;
      e.preventDefault();
      const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientWidth : 1;
      el.scrollLeft += (e.deltaY || e.deltaX) * k;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [table != null]);

  // ——— источники: открытые файлы (текущее состояние) или все файлы папки (читаются один раз)
  const openGroups = useMemo(() => groupSources(openFiles.map(openSource)), [openFiles]);
  const folderSig = folder ? `${folder.name}|${folder.count}` : '';
  const readFolder = async () => {
    if (!folder) return;
    setReading({ done: 0, total: folder.count });
    const files = await folder.files();
    const src: SourceFile[] = [];
    let errors = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const fm = /\.(ies|ldt)$/i.exec(f.name)?.[1].toLowerCase() as 'ies' | 'ldt' | undefined;
      if (!fm) continue;
      try {
        src.push({ name: f.name, fmt: fm, photometry: parseFile(new Uint8Array(await f.file.arrayBuffer()), f.name).photometry });
      } catch {
        errors++;
      }
      if (i % 25 === 0) {
        setReading({ done: i, total: files.length });
        await tick();
      }
    }
    setReading(null);
    setFolderGroups({ sig: folderSig, groups: groupSources(src), errors });
  };
  useEffect(() => {
    if (mode === 'folder' && folder && folderGroups?.sig !== folderSig && !reading) void readFolder();
  }, [mode, folderSig]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups: Map<string, SourceGroup> | null = mode === 'open' ? openGroups : folderGroups?.sig === folderSig ? folderGroups.groups : null;
  const groupsSig = groups ? `${mode}|${[...groups.keys()].join('|')}` : '';
  const measures = useMemo(() => (groups ? measuresOf(groups) : new Map()), [groups]);
  const lorOf = useMemo(() => (groups ? lorOfGroups(groups) : () => null), [groups]);
  const fluxOf = useMemo(() => (groups ? fluxOfGroups(groups) : () => null), [groups]);

  /**
   * После любой правки: общие поля из первой строки группы, КПД измерений (поток файла ÷ поток лампы измерения),
   * строки ламп — из каталога и КПД своего измерения, номера строк.
   */
  const finish = useCallback(
    (t0: ImportTable, cat = catalog?.lamps ?? null): ImportTable => renumber(refreshLamps(refreshMeasures(syncGroups(t0), lorOf, fluxOf), cat, measures)),
    [catalog, measures, lorOf, fluxOf],
  );

  /** Построить таблицу заново по файлам (правки таблицы пропадают). */
  const rebuild = () => {
    if (!groups) return;
    if (table) setPast((p) => [...p.slice(-99), table]);
    setFuture([]);
    setTable(tableFromSources(groups, catalog?.lamps));
    setBuiltFrom(groupsSig);
    setDirty(false);
    setRange(null);
    setOpen(new Set());
    setSortBy(null);
    setResult(null);
  };
  // новый набор файлов — таблица строится сама, если её ещё не правили
  useEffect(() => {
    if (groups && groupsSig !== builtFrom && (!dirty || !table)) rebuild();
  }, [groupsSig]); // eslint-disable-line react-hooks/exhaustive-deps

  const otherOutput = async () => {
    if (!fsa) return;
    const d = await pickOutputDir();
    if (d) setOutDir(d);
  };

  // ——— своя таблица (.xlsx / .csv по шаблону ImportData): строки — по артикулу
  const loadOwn = async (f: File) => {
    setErr(null);
    try {
      let cells: string[][];
      if (/\.csv$/i.test(f.name)) cells = cellsFromCsv(await f.text());
      else {
        const { sheets } = await readXlsx(new Uint8Array(await f.arrayBuffer()));
        const sh = pickSheet(sheets);
        if (!sh) throw new Error(t('tbl.noSheet'));
        cells = sh.rows;
      }
      const loaded = tableFromCells(cells);
      const base = table ?? { columns: loaded.columns, rows: [], files: [] };
      const m = mergeTable(base, loaded);
      commit(m.table);
      setOpen(new Set());
      setSortBy(null);
      setTableName(f.name.replace(/\.(xlsx|csv)$/i, ''));
      setNote(t('tbl.loaded', { name: f.name, matched: m.matched, added: m.added }));
    } catch (e) {
      setErr(t('tbl.readError', { name: f.name, msg: (e as Error).message }));
    }
  };

  // ——— каталог ламп
  const loadCatalog = async (f: File) => {
    setErr(null);
    try {
      const lamps = /\.csv$/i.test(f.name) ? catalogFromCells(cellsFromCsv(await f.text())) : await catalogFromXlsx(new Uint8Array(await f.arrayBuffer()));
      if (!lamps.length) throw new Error(t('tbl.cat.noColumns'));
      setCatalog({ name: f.name, lamps });
      setNote(t('tbl.cat.loaded', { name: f.name, n: lamps.length }));
      if (table) {
        const next = finish(table, lamps);
        if (next !== table) commit(next, lamps);
      }
    } catch (e) {
      setErr(t('tbl.readError', { name: f.name, msg: (e as Error).message }));
    }
  };
  const substitute = () => {
    if (!table || !catalog) return;
    const r = substituteLamps(finish(table), catalog.lamps, measures);
    commit(r.table);
    setStage('lamps');
    setNote(t('tbl.cat.added', { n: r.added }) + (r.skipped ? ` · ${t('tbl.cat.skipped', { n: r.skipped })}` : ''));
  };

  // ——— правка с отменой
  const commit = (next: ImportTable, cat?: CatalogLamp[]) => {
    const fin = finish(next, cat ?? catalog?.lamps ?? null);
    if (table) setPast((p) => [...p.slice(-99), table]);
    setFuture([]);
    setTable(fin);
    setDirty(true);
    setResult(null);
  };
  const undo = () => {
    if (!past.length || !table) return;
    setFuture((f) => [table, ...f]);
    setTable(past[past.length - 1]);
    setPast((p) => p.slice(0, -1));
    setDirty(true);
  };
  const redo = () => {
    if (!future.length || !table) return;
    setPast((p) => [...p, table]);
    setTable(future[0]);
    setFuture((f) => f.slice(1));
    setDirty(true);
  };

  /** Сохранить таблицу — формат выбирается в окне сохранения (Excel .xlsx по умолчанию или CSV). */
  const saveTable = async () => {
    if (!table) return;
    try {
      const r = await saveFileTypes(
        safeFileName(tableName || 'ImportData'),
        [
          { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', description: 'Excel' },
          { ext: 'csv', mime: 'text/csv', description: 'CSV' },
        ],
        (ext) => {
          if (ext === 'csv') return tableToCsv(table);
          const s = tableForSave(table);
          return writeXlsx(s.cells, { sheetName: 'ImportData', formulas: s.formulas, grey: s.grey });
        },
      );
      if (r) {
        setDirty(false);
        if (typeof r === 'object') setTableName(r.name.replace(/\.(xlsx|csv)$/i, ''));
      }
    } catch (e) {
      setErr(t('tbl.saveError', { msg: (e as Error).message }));
    }
  };

  // горячие клавиши отмены — когда фокус не в поле ввода
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!table || edit) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ——— проверка строк
  const srcIndex = useMemo(() => (groups ? groupIndex(groups) : new Map()), [groups]);
  const plans = useMemo(
    () => (table ? planTable(table, srcIndex, catalog?.lamps, (k) => groupPhotometry(groups?.get(k))?.photometry) : []),
    [table, srcIndex, catalog, groups],
  );
  const heads = useMemo(() => (table ? groupHeads(table) : []), [table]);
  const counts = useMemo(() => {
    const c = { all: 0, ok: 0, warning: 0, error: 0, base: 0, outputs: 0 };
    for (const p of plans) {
      if (p.status === 'empty') continue;
      c.all++;
      c[p.status]++;
      if (p.status !== 'error') c.outputs += p.outputs.length;
    }
    return c;
  }, [plans]);
  const nFmt = (fmt.ies ? 1 : 0) + (fmt.ldt ? 1 : 0);

  const msgText = (m: RowMessage) => t(`tbl.msg.${m.code}`, { ...m.params, col: m.col ?? m.params?.col ?? '' });

  // ——— колонки: файл, артикул тремя частями, колонки таблицы; заголовки — имена в стиле ImportData (v0.34)
  const artCol = table ? colIdx(table, 'LuminaireNumber') : -1;
  const allCols: Col[] = useMemo(() => {
    if (!table) return [];
    const hint = (name: string) => `${name} — ${t(`tbl.colHint.${name}`, { defaultValue: '' })}`.replace(/ — $/, '');
    const virt: Col[] = [
      { id: 'file', kind: 'file', ci: -1, name: '', label: 'SourceFile', title: hint('SourceFile') },
      { id: 'base', kind: 'base', ci: artCol, name: '', label: 'BaseNumber', title: hint('BaseNumber') },
      { id: 'parts', kind: 'parts', ci: artCol, name: '', label: 'Accessories', title: hint('Accessories') },
      { id: 'mode', kind: 'mode', ci: artCol, name: '', label: 'Mode', title: hint('Mode') },
    ];
    const idx = table.columns.map((c, i) => ({ c, i })).filter(({ c }) => !HIDDEN.has(lc(c)));
    const rank = (c: string) => {
      const k = SHOW_ORDER.indexOf(lc(c));
      return k < 0 ? 1000 : k;
    };
    idx.sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i);
    const data: Col[] = idx.map(({ c, i }) => {
      const known = IMPORT_COLUMNS.find((x) => lc(x) === lc(c));
      return { id: `c:${lc(c)}`, kind: 'data', ci: i, name: lc(c), label: known ?? c, title: known ? hint(known) : c };
    });
    return [...virt, ...data];
  }, [table?.columns.join('|'), artCol, t]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Колонки на экране — по выбранному набору. */
  const cols = useMemo(
    () => (colSet === 'all' ? allCols : allCols.filter((c) => c.kind !== 'data' || COL_SETS[colSet].includes(c.name))),
    [allCols, colSet],
  );

  const art = (r: number) => splitArticle(table?.rows[r]?.[artCol] ?? '');
  const val = (r: number, col: Col): string => {
    if (!table) return '';
    if (col.kind === 'file') return plans[r]?.source ?? '';
    if (col.kind === 'base') return art(r).base;
    if (col.kind === 'parts') return partsText(art(r).parts);
    if (col.kind === 'mode') return art(r).mode;
    return table.rows[r]?.[col.ci] ?? '';
  };

  // ——— группы: свёрнуты по умолчанию; фильтры разворачивают группы с подходящими строками
  const gkey = (r: number) => (table ? groupKey(table, r) : '') || `#${r}`;
  /** Строка видна на этапе: подготовка — всё, кроме ламп; лампы — светильники под лампу и их лампы. */
  const onStage = (p: RowPlan | undefined) => !!p && (stage === 'prep' ? p.kind !== 'lamp' : p.kind === 'lamp' || p.kind === 'lampHead');
  const members = useMemo(() => {
    const m = new Map<number, number[]>();
    heads.forEach((h, r) => {
      if (r === h || onStage(plans[r])) m.set(h, [...(m.get(h) ?? []), r]);
    });
    return m;
  }, [heads, plans, stage]); // eslint-disable-line react-hooks/exhaustive-deps
  const activeFilters = Object.entries(colFilters).filter(([, f]) => f.trim());
  const filtering = filter !== 'all' || activeFilters.length > 0;
  const ctxRows = new Set<number>();
  let visible: RowPlan[];
  if (filtering) {
    const ok = new Set(
      plans
        .filter((p) => onStage(p) && p.status !== 'empty' && (filter === 'all' || p.status === filter))
        .filter((p) => activeFilters.every(([id, f]) => {
          const c = allCols.find((x) => x.id === id);
          return !c || matchFilter(val(p.row, c), f);
        }))
        .map((p) => p.row),
    );
    for (const r of ok) if (!ok.has(heads[r])) ctxRows.add(heads[r]);
    visible = plans.filter((p) => ok.has(p.row) || ctxRows.has(p.row));
  } else visible = plans.filter((p) => onStage(p) && (heads[p.row] === p.row || open.has(gkey(p.row))));
  const multi = (r: number) => (members.get(r)?.length ?? 1) > 1;
  const isCollapsed = (r: number) => !filtering && heads[r] === r && multi(r) && !open.has(gkey(r));
  const RANK: Record<RowPlan['status'], number> = { empty: 0, base: 1, ok: 2, warning: 3, error: 4 };
  const worst = (r: number) => (members.get(r) ?? [r]).map((i) => plans[i]?.status ?? 'ok').reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
  const summary = (r: number) => {
    const rs = (members.get(r) ?? []).filter((i) => i !== r);
    const c = { ok: 0, warning: 0, error: 0 };
    for (const i of rs) {
      const st = plans[i]?.status;
      if (st === 'ok' || st === 'warning' || st === 'error') c[st]++;
    }
    const nm = rs.filter((i) => plans[i]?.kind === 'measure').length;
    const kind = nm ? 'measures' : plans[r]?.kind === 'lampHead' ? 'lamps' : rs.every((i) => !art(i).parts.length) ? 'modes' : 'configs';
    const st = c.ok + c.warning + c.error ? ` · ✓${c.ok}${c.warning ? ` ⚠${c.warning}` : ''}${c.error ? ` ✕${c.error}` : ''}` : '';
    return `${t(`tbl.grp.${kind}`, { n: rs.length - nm, m: nm })}${st}`;
  };
  const toggleGroup = (r: number) => {
    const k = gkey(r);
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
    setRange(null);
  };
  const expandAll = (yes: boolean) => {
    setOpen(yes ? new Set(plans.filter((p) => heads[p.row] === p.row && multi(p.row)).map((p) => gkey(p.row))) : new Set());
    setRange(null);
  };

  // ——— сортировка по колонке: группы — по первой строке, строки внутри группы — по тому же полю; третий щелчок —
  // порядок по умолчанию. Порядок сохраняется в таблицу (с отменой).
  const sortColumn = (col: Col) => {
    if (!table) return;
    const next: { col: string; dir: 1 | -1 } | null = sortBy?.col !== col.id ? { col: col.id, dir: 1 } : sortBy.dir === 1 ? { col: col.id, dir: -1 } : null;
    setSortBy(next);
    setRange(null);
    if (!next) {
      commit(sortGroups(table));
      return;
    }
    const hs = [...members.keys()];
    const cmp = (a: number, b: number) => next.dir * cellCmp(val(a, col), val(b, col)) || a - b;
    hs.sort(cmp);
    const order: number[] = [];
    for (const h of hs) {
      const rest = (members.get(h) ?? []).filter((i) => i !== h).sort(cmp);
      order.push(h, ...rest);
    }
    commit(reorderRows(table, order));
  };

  /** Можно ли править ячейку и как её показать. */
  const info = (r: number, col: Col): CellInfo => {
    const pl = plans[r];
    const kind = pl?.kind ?? 'led';
    const head = heads[r] === r;
    if (col.kind === 'file') return { edit: kind === 'led' && !!groups, cls: 'tfile' };
    if (col.kind === 'base') return head ? { edit: true, cls: '' } : { edit: false, cls: 'tdim' };
    // измерение «~ угол» (v0.41): артикул, комплектующие и световые поля — из файла, не правятся
    if (kind === 'measure' && (col.kind === 'parts' || col.kind === 'mode')) return { edit: false, cls: 'tmeas' };
    if (col.kind === 'parts' || col.kind === 'mode') return { edit: true, cls: '' };
    const n = col.name;
    if (COMMON.has(n) && !head) {
      return table?.unlinked?.[r]?.includes(n) ? { edit: true, cls: 'tunl', unlinked: true } : { edit: false, cls: 'tinh', inherit: true };
    }
    // v0.42: у измерения правится только поток лампы из протокола; КПД считается
    if (kind === 'measure') return n === 'measuredlampflux' ? { edit: true, cls: 'tin' } : n === 'lightoutputratio' ? { edit: false, cls: 'tcalc' } : { edit: false, cls: 'tmeas' };
    if (n === 'measuredlampflux') return { edit: false, cls: 'tna' };
    if (kind === 'lampHead' && LIGHT.has(n)) return { edit: false, cls: 'tna' };
    if (kind === 'led' && (n === 'lampbeamangle' || n === 'lightoutputratio')) return { edit: false, cls: 'tna' };
    // КПД лампы — из измерения своего угла, правится только у измерения
    if (kind === 'lamp' && n === 'lightoutputratio') return { edit: false, cls: 'tcalc' };
    if (kind === 'lamp' && catalog && art(r).parts.some((p) => findLamp(catalog.lamps, p))) {
      if (FROM_CATALOG.has(n)) return { edit: false, cls: 'tcat' };
      if (n === 'luminousflux') return { edit: false, cls: 'tcalc' };
    }
    return { edit: true, cls: '' };
  };

  /** Записать значения в ячейки (запертые пропускаются); артикул первой строки группы — во всю группу. */
  const writeCells = (t0: ImportTable, list: Array<{ r: number; col: Col; v: string }>): ImportTable => {
    const rows = t0.rows.map((r) => [...r]);
    const files = [...(t0.files ?? t0.rows.map(() => ''))];
    const resort = new Set<string>();
    for (const { r, col, v } of list) {
      if (!rows[r] || !info(r, col).edit) continue;
      if (col.kind === 'file') files[r] = v;
      else if (col.kind === 'data') {
        rows[r][col.ci] = v;
      } else {
        const a = splitArticle(rows[r][artCol] ?? '');
        if (col.kind === 'base') {
          const old = lc(a.base.trim());
          rows.forEach((row, i) => {
            const b = splitArticle(row[artCol] ?? '');
            if (i === r || (old && lc(b.base.trim()) === old && groupKey(t0, i) === old)) row[artCol] = joinArticle({ ...b, base: v });
          });
          continue;
        }
        if (col.kind === 'parts') a.parts = partsFromText(v);
        else a.mode = v;
        rows[r][artCol] = joinArticle(a);
        resort.add(lc(a.base.trim()));
      }
    }
    let out: ImportTable = { ...t0, rows, files };
    // строка с новой комплектацией или режимом встаёт на своё место в группе
    for (const k of resort) if (k) out = sortOneGroup(out, k);
    return out;
  };
  const setCellText = (r: number, col: Col, text: string) => {
    if (!table || val(r, col) === text) return;
    const next = writeCells(table, [{ r, col, v: text }]);
    commit(next);
    if (col.kind === 'parts' || col.kind === 'mode') {
      // выделение — за строкой, если она переехала
      const want = next.rows.findIndex((row, i) => row === next.rows[i] && row[artCol] === joinArticle({ ...art(r), [col.kind === 'parts' ? 'parts' : 'mode']: col.kind === 'parts' ? partsFromText(text) : text }));
      if (want >= 0) {
        const ci = cols.findIndex((c) => c.id === col.id);
        setRange({ r0: want, c0: ci, r1: want, c1: ci });
      }
    }
  };

  /** Начать правку: запертая наследуемая ячейка — предложить отвязать. */
  const startEdit = (r: number, col: Col) => {
    if (!table || running) return;
    const inf = info(r, col);
    if (inf.inherit) {
      if (!window.confirm(t('tbl.unlinkAsk', { col: col.label }))) return;
      const unlinked = table.rows.map((_, i) => [...(table.unlinked?.[i] ?? [])]);
      unlinked[r] = [...new Set([...unlinked[r], col.name])];
      commit({ ...table, unlinked });
      setEdit({ r, col: col.id, text: val(r, col) });
      return;
    }
    if (!inf.edit) return;
    setEdit({ r, col: col.id, text: col.kind === 'file' ? (table.files?.[r] ?? '') : val(r, col) });
  };

  // ——— строки: меню строки (⋯ или правый щелчок)
  const focusAt = (r: number, colId: string, editIt = true) => {
    const ci = cols.findIndex((c) => c.id === colId);
    setRange({ r0: r, c0: ci, r1: r, c1: ci });
    if (editIt) setEdit({ r, col: colId, text: '' });
  };
  const addConfig = (r: number) => {
    if (!table) return;
    const h = heads[r];
    const at = groupEnd(table, r) + 1;
    const row = [...table.rows[h]];
    row[artCol] = art(h).base;
    if (plans[h]?.kind === 'lampHead' || plans[r]?.kind === 'lamp') for (const c of LIGHT_COLUMNS) { const i = colIdx(table, c); if (i >= 0) row[i] = ''; }
    commit(insertRows(table, at, [row]));
    setOpen((o) => new Set([...o, gkey(h)]));
    focusAt(at, 'parts');
  };
  const addMode = (r: number) => {
    if (!table) return;
    const row = [...table.rows[r]];
    row[artCol] = joinArticle({ ...art(r), mode: '' });
    commit(insertRows(table, r + 1, [row]));
    setOpen((o) => new Set([...o, gkey(heads[r])]));
    focusAt(r + 1, 'mode');
  };
  const addArticle = (r: number | null) => {
    if (!table) return;
    const at = r == null ? table.rows.length : groupEnd(table, r) + 1;
    commit(insertRows(table, at, [table.columns.map(() => '')]));
    focusAt(at, 'base');
  };
  const relink = (r: number) => {
    if (!table) return;
    const unlinked = table.rows.map((_, i) => (i === r ? [] : [...(table.unlinked?.[i] ?? [])]));
    commit({ ...table, unlinked });
  };
  const delRows = (only?: number) => {
    if (!table) return;
    const kill = only != null ? new Set([only]) : sel.size ? sel : focus != null ? new Set([focus]) : new Set<number>();
    if (!kill.size) return;
    commit(filterRows(table, (i) => !kill.has(i)));
    setRange(null);
  };
  const openRowMenu = (r: number, x: number, y: number) => {
    if (!table || running) return;
    const hasUnl = (table.unlinked?.[r]?.length ?? 0) > 0;
    setMenu({
      x,
      y,
      items: [
        { label: t('tbl.menu.addConfig'), onClick: () => addConfig(r) },
        { label: t('tbl.menu.addMode'), onClick: () => addMode(r), disabled: plans[r]?.kind === 'measure' },
        { label: t('tbl.menu.addArticle'), onClick: () => addArticle(r) },
        ...(hasUnl ? [{ label: t('tbl.menu.relink'), onClick: () => relink(r), sep: true }] : []),
        { label: t('tbl.menu.delete'), onClick: () => delRows(r), sep: !hasUnl },
      ],
    });
  };

  // ——— список проблем: сообщения ⚠ / ✕ по типам; щелчок — к строке; общие исправления (v0.34)
  const problems = useMemo(() => {
    const m = new Map<string, { code: string; level: 'warning' | 'error'; items: Array<{ r: number; text: string; col?: string }> }>();
    for (const p of plans)
      for (const msg of p.messages) {
        if (msg.level === 'info') continue;
        const g = m.get(msg.code) ?? { code: msg.code, level: msg.level, items: [] };
        if (msg.level === 'error') g.level = 'error';
        g.items.push({ r: p.row, text: msgText(msg), col: msg.col });
        m.set(msg.code, g);
      }
    return [...m.values()].sort((a, b) => (a.level === b.level ? b.items.length - a.items.length : a.level === 'error' ? -1 : 1));
  }, [plans, t]); // eslint-disable-line react-hooks/exhaustive-deps
  const nProblems = problems.reduce((s, g) => s + g.items.length, 0);
  const [openProb, setOpenProb] = useState<Set<string>>(new Set());
  const goTo = (r: number, msgCol?: string) => {
    const colId = !msgCol ? 'base' : msgCol === 'LuminaireNumber' ? 'base' : `c:${lc(msgCol)}`;
    if (colId.startsWith('c:') && colSet !== 'all' && !COL_SETS[colSet].includes(colId.slice(2))) {
      setColSet((['body', 'led', 'lamps'] as const).find((k) => COL_SETS[k].includes(colId.slice(2))) ?? 'all');
    }
    if (filtering && !visible.some((p) => p.row === r)) {
      setFilter('all');
      setColFilters({});
    }
    setOpen((o) => new Set([...o, gkey(heads[r])]));
    setScrollTo({ r, col: colId });
  };
  useEffect(() => {
    if (!scrollTo) return;
    const ci = cols.findIndex((c) => c.id === scrollTo.col);
    if (ci >= 0) setRange({ r0: scrollTo.r, c0: ci, r1: scrollTo.r, c1: ci });
    const el = scrollRef.current?.querySelector(`td[data-r="${scrollTo.r}"][data-c="${scrollTo.col}"]`);
    el?.scrollIntoView({ block: 'center', inline: 'center' });
    setScrollTo(null);
  }, [scrollTo, cols]); // eslint-disable-line react-hooks/exhaustive-deps
  const fixes = (code: string, rows: number[]): Array<{ label: string; run: () => void }> => {
    if (!table) return [];
    if (code === 'groupDiff')
      return [
        { label: t('tbl.prob.fixUnlink'), run: () => commit(unlinkDiverged(table, rows)) },
        { label: t('tbl.prob.fixAccept'), run: () => commit(acceptDiverged(table, rows)) },
      ];
    return [];
  };

  // ——— выделение диапазона ячеек
  const visRows = visible.map((p) => p.row);
  const selRows = useMemo(() => {
    if (!range) return [] as number[];
    const a = visRows.indexOf(range.r0);
    const b = visRows.indexOf(range.r1);
    if (a < 0 || b < 0) return visRows.includes(range.r1) ? [range.r1] : [];
    return visRows.slice(Math.min(a, b), Math.max(a, b) + 1);
  }, [range, visRows.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel = useMemo(() => new Set(selRows), [selRows]);
  const focus = range?.r1 ?? null;
  const cMin = range ? Math.min(range.c0, range.c1) : 0;
  const cMax = range ? Math.max(range.c0, range.c1) : -1;
  const inRange = (r: number, ci: number) => sel.has(r) && ci >= cMin && ci <= cMax;

  useEffect(() => {
    const up = () => {
      dragRef.current = false;
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  /** Записать матрицу значений начиная с левого верхнего угла выделения; одно значение — во все ячейки выделения. */
  const pasteText = (text: string) => {
    if (!table || !range || running) return;
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
    const m = lines.map((l) => l.split('\t').map((x) => x.trim()));
    let base = table;
    const list: Array<{ r: number; col: Col; v: string }> = [];
    const vis = [...visRows];
    if (m.length === 1 && m[0].length === 1) {
      for (const r of selRows) for (let ci = cMin; ci <= cMax; ci++) list.push({ r, col: cols[ci], v: m[0][0] });
    } else {
      const start = vis.indexOf(selRows[0] ?? range.r1);
      const extra = filter === 'all' ? Math.max(0, start + m.length - vis.length) : 0;
      if (extra) {
        const n0 = base.rows.length;
        base = insertRows(base, n0, Array.from({ length: extra }, () => base.columns.map(() => '')));
        for (let i = 0; i < extra; i++) vis.push(n0 + i);
      }
      for (let i = 0; i < m.length; i++) {
        const r = vis[start + i];
        if (r == null) break;
        for (let j = 0; j < m[i].length; j++) {
          const ci = cMin + j;
          if (ci >= cols.length) break;
          list.push({ r, col: cols[ci], v: m[i][j] });
        }
      }
      const last = vis[Math.min(vis.length - 1, start + m.length - 1)];
      setRange({ r0: vis[start], c0: cMin, r1: last, c1: Math.min(cols.length - 1, cMin + Math.max(...m.map((x) => x.length)) - 1) });
    }
    commit(writeCells(base, list));
  };
  const copyText = () =>
    table && range ? selRows.map((r) => cols.slice(cMin, cMax + 1).map((c) => val(r, c)).join('\t')).join('\n') : '';
  const clearRange = () => {
    if (!table || !range) return;
    const list: Array<{ r: number; col: Col; v: string }> = [];
    for (const r of selRows) for (let ci = cMin; ci <= cMax; ci++) if (cols[ci].kind !== 'base' && cols[ci].kind !== 'file') list.push({ r, col: cols[ci], v: '' });
    commit(writeCells(table, list));
  };

  // вставка / копирование / очистка / стрелки — когда фокус не в поле ввода
  useEffect(() => {
    const outside = (e: Event) => {
      const tag = (e.target as HTMLElement)?.tagName;
      return !edit && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT';
    };
    const onPaste = (e: ClipboardEvent) => {
      if (!outside(e) || !range) return;
      const txt = e.clipboardData?.getData('text/plain');
      if (txt == null) return;
      e.preventDefault();
      pasteText(txt);
    };
    const onCopy = (e: ClipboardEvent) => {
      if (!outside(e) || !range || window.getSelection()?.toString()) return;
      e.preventDefault();
      e.clipboardData?.setData('text/plain', copyText());
    };
    const onKey = (e: KeyboardEvent) => {
      if (!outside(e) || !range || !table || menu || catalogOpen) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        clearRange();
      } else if (e.key === 'Enter' || e.key === 'F2') {
        e.preventDefault();
        if (cols[range.c1]) startEdit(range.r1, cols[range.c1]);
      } else if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        const vi = visRows.indexOf(range.r1);
        const dr = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
        const dc = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        const r1 = visRows[Math.max(0, Math.min(visRows.length - 1, vi + dr))] ?? range.r1;
        const c1 = Math.max(0, Math.min(cols.length - 1, range.c1 + dc));
        setRange(e.shiftKey ? { ...range, r1, c1 } : { r0: r1, c0: c1, r1, c1 });
      }
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('copy', onCopy);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('copy', onCopy);
      window.removeEventListener('keydown', onKey);
    };
  });

  const pasteButton = async () => {
    try {
      pasteText(await navigator.clipboard.readText());
    } catch {
      setErr(t('tbl.pasteDenied'));
    }
  };

  // ——— ширина колонок: перетаскивание границы в заголовке (запоминается)
  const wOf = (id: string): number | undefined => widths[id] ?? DEF_W[id];
  const startResize = (e: RMouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    const th = (e.currentTarget as HTMLElement).parentElement as HTMLElement;
    const w0 = th.getBoundingClientRect().width;
    const x0 = e.clientX;
    let last = w0;
    const move = (ev: MouseEvent) => {
      last = Math.max(40, Math.round(w0 + ev.clientX - x0));
      setWidths((w) => ({ ...w, [id]: last }));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setWidths((w) => {
        const next = { ...w, [id]: last };
        save('tbl-widths', next);
        return next;
      });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const leftOf: Record<string, number> = { file: ST_W, base: ST_W + (wOf('file') ?? DEF_W.file) };
  const colStyle = (id: string): CSSProperties | undefined => {
    const w = wOf(id);
    const st: CSSProperties = w ? { width: w, minWidth: w, maxWidth: w } : {};
    if (id in leftOf) st.left = leftOf[id];
    return w || id in leftOf ? st : undefined;
  };

  // ——— запуск
  const run = async (onlySel: boolean) => {
    if (!table || !groups) return;
    const targets = plans.filter((p) => (p.status === 'ok' || p.status === 'warning') && p.outputs.length && (!onlySel || sel.has(p.row)));
    if (!targets.length || !nFmt) return;
    setErr(null);
    setResult(null);
    // папка результата: выбранная; не выбрана — спросить; браузер без записи в папки — ZIP
    let dir = outDir;
    if (!dir && fsa) {
      dir = await pickOutputDir();
      if (!dir) return;
      setOutDir(dir);
    }
    if (dir && !(await ensureWrite(dir))) {
      setErr(t('tbl.noWrite'));
      return;
    }
    const zip = dir ? null : new JSZip();
    const errors: Result['errors'] = [];
    let written = 0;
    cancelRef.current = false;
    // открытые файлы — их текущее состояние на момент запуска
    const live = mode === 'open' ? groupSources(openFiles.map(openSource)) : groups;
    const ctx = houseCtx();
    const total = targets.length;
    setProgress({ done: 0, total, current: '' });
    for (let i = 0; i < targets.length; i++) {
      if (cancelRef.current) break;
      const pl = targets[i];
      setProgress({ done: i, total, current: pl.article });
      await tick();
      const src = groupPhotometry(live.get(pl.sourceKey ?? ''));
      if (!src) {
        errors.push({ file: pl.article, msg: t('tbl.msg.noSource') });
        continue;
      }
      for (const o of pl.outputs) {
        try {
          const { photometry: q, ityp } = applyRow(src.photometry, table, pl.row, o.set);
          const name = safeFileName(o.base);
          const put = async (sub: 'IES' | 'LDT', file: string, text: string) => {
            if (zip) zip.file(`${sub}/${file}`, text);
            else await writeInto(dir!, sub, file, text);
            written++;
          };
          if (fmt.ies) await put('IES', `${name}.ies`, houseIES(q, ctx));
          if (fmt.ldt) await put('LDT', `${name}.ldt`, houseLDT(q, ctx, `${name}.ldt`, ityp));
        } catch (e) {
          errors.push({ file: o.base, msg: (e as Error).message });
        }
      }
    }
    const cancelled = cancelRef.current;
    setProgress(null);
    const res: Result = { written, rows: targets.length, errors, where: dir ? t('tbl.inFolder', { name: dir.name }) : t('tbl.toZip') };
    if (zip && written) res.zip = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    setResult(res);
    if (cancelled) setErr(t('batch.cancelled'));
  };

  const running = progress != null;
  const pct = progress ? Math.round((progress.done / Math.max(1, progress.total)) * 100) : 0;
  const selReady = plans.filter((p) => sel.has(p.row) && (p.status === 'ok' || p.status === 'warning')).length;

  /** Файлы для ячейки «Файл»: ещё не взятые в таблицу (кроме измерений ламп) и текущий файл строки. */
  const freeFiles = (r: number) => {
    if (!groups || !table) return [] as SourceGroup[];
    const used = new Set(plans.filter((p) => p.row !== r && p.sourceKey).map((p) => p.sourceKey));
    return [...groups.values()].filter((g) => !parseMeasure(g.base) && !used.has(g.key));
  };

  const startProbResize = (e: RMouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = probW;
    let last = w0;
    const move = (ev: MouseEvent) => {
      last = Math.max(200, Math.min(900, Math.round(w0 - (ev.clientX - x0))));
      setProbW(last);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      save('tbl-probw', last);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // уведомления — на 4 с (ошибки — до закрытия)
  useEffect(() => {
    if (!note || err) return;
    const id = setTimeout(() => setNote(null), 4000);
    return () => clearTimeout(id);
  }, [note, err]);

  const renderCell = (r: number, col: Col) => {
    if (!table) return null;
    if (col.kind === 'file') {
      const pl = plans[r];
      if (!pl?.sourceFormats.length) return <span className="muted">—</span>;
      return (
        <>
          {pl.source}
          {pl.sourceFormats.length > 1 && <span className="tboth">{t('tbl.bothMark')}</span>}
        </>
      );
    }
    if (col.kind === 'base' && art(r).measure) {
      return (
        <>
          {art(r).base}
          <span className="tmeasure"> ~ {art(r).measure}°</span>
        </>
      );
    }
    if (col.kind === 'parts') return art(r).parts.map((p, i) => <span key={i} className="tpart">{p}</span>);
    if (col.kind === 'mode') {
      const m = art(r).mode;
      return m ? <span className="tmode">{m}</span> : null;
    }
    const v = val(r, col);
    if (ENUMS[col.name] && v !== '' && ENUMS[col.name].includes(String(Number(v)))) {
      return (
        <>
          {v}
          <span className="tenum"> · {t(`tbl.enum.${col.name}.${Number(v)}`)}</span>
        </>
      );
    }
    return v;
  };

  return (
    <>
      <div className="modal-body tbl-body">
        <input ref={loadInput} type="file" accept=".xlsx,.csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void loadOwn(f); }} />
        <input ref={catInput} type="file" accept=".xlsx,.csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void loadCatalog(f); }} />

        <div className="ttools">
          <span
            className="tsrc"
            role="group"
            aria-label={t('tbl.source')}
            title={
              reading
                ? t('tbl.reading', { done: reading.done, total: reading.total })
                : groups
                  ? t('tbl.srcSummary', { rows: groups.size, both: [...groups.values()].filter((g) => g.ies && g.ldt).length }) +
                    (mode === 'folder' && folderGroups?.errors ? ` · ${t('tbl.srcErrors', { n: folderGroups.errors })}` : '')
                  : t('tbl.source')
            }
          >
            <button className={mode === 'open' ? 'on' : ''} aria-pressed={mode === 'open'} disabled={running} onClick={() => setMode('open')}>
              {t('tbl.srcOpen', { n: openFiles.length })}
            </button>
            <button className={mode === 'folder' ? 'on' : ''} aria-pressed={mode === 'folder'} disabled={running || !folder} title={folder ? '' : t('tbl.srcNoFolder')} onClick={() => setMode('folder')}>
              {folder ? t('tbl.srcFolder', { name: folder.name, n: folder.count }) : t('tbl.srcFolderNone')}
            </button>
          </span>
          {reading && <span className="small muted">{t('tbl.reading', { done: reading.done, total: reading.total })}</span>}
          <span className="tsep" />
          <button className="ib" title={t('tbl.addRow')} aria-label={t('tbl.addRow')} disabled={!table || running} onClick={() => addArticle(focus)}><Ico d={ICONS.addRow} /></button>
          <button className="ib" title={t('tbl.delRows')} aria-label={t('tbl.delRows')} disabled={!table || running || (!sel.size && focus == null)} onClick={() => delRows()}><Ico d={ICONS.delRow} /></button>
          <button className="ib" title={t('tbl.undo')} aria-label={t('tbl.undo')} disabled={!past.length || running} onClick={undo}><Ico d={ICONS.undo} /></button>
          <button className="ib" title={t('tbl.redo')} aria-label={t('tbl.redo')} disabled={!future.length || running} onClick={redo}><Ico d={ICONS.redo} /></button>
          <button className="ib" title={t('tbl.paste')} aria-label={t('tbl.paste')} disabled={!table || !range || running} onClick={() => void pasteButton()}><Ico d={ICONS.paste} /></button>
          <span className="tsep" />
          <button className="ib" title={t('tbl.rebuild')} aria-label={t('tbl.rebuild')} disabled={!groups || running} onClick={rebuild}><Ico d={ICONS.refresh} /></button>
          <button className="ib" title={t('tbl.loadTable')} aria-label={t('tbl.loadTable')} disabled={running} onClick={() => loadInput.current?.click()}><Ico d={ICONS.load} /></button>
          <button className="ib" title={`${t('tbl.saveTable')} — ${tableName}${dirty ? ' •' : ''}`} aria-label={t('tbl.saveTable')} disabled={!table || running} onClick={() => void saveTable()}>
            <Ico d={ICONS.save} />
            {dirty && <span className="tdot" />}
          </button>
          <span className="tsep" />
          <button
            className="ib"
            title={catalog ? t('tbl.cat.loadedHint', { name: catalog.name, n: catalog.lamps.length }) : t('tbl.cat.loadHint')}
            aria-label={t('tbl.cat.load')}
            disabled={running}
            onClick={() => catInput.current?.click()}
          >
            <Ico d={ICONS.bulb} />
            {catalog && <span className="tdot on" />}
          </button>
          <button className="ib" title={t('tbl.cat.open')} aria-label={t('tbl.cat.open')} disabled={!catalog} onClick={() => setCatalogOpen(true)}><Ico d={ICONS.table} /></button>
          <button className="ib" title={t('tbl.cat.substituteHint')} aria-label={t('tbl.cat.substitute')} disabled={!catalog || !table || running} onClick={substitute}><Ico d={ICONS.plug} /></button>
          {table && (
            <>
              <span className="tsep" />
              <span className="tseg tstage" role="group" aria-label={t('tbl.stage.label')}>
                {(['prep', 'lamps'] as const).map((k) => (
                  <button key={k} className={stage === k ? 'on' : ''} aria-pressed={stage === k} title={t(`tbl.stage.${k}Hint`)} onClick={() => setStage(k)}>{t(`tbl.stage.${k}`)}</button>
                ))}
              </span>
              <span className="tseg" role="group" aria-label={t('tbl.view.colSets')}>
                {(['body', 'led', 'lamps', 'all'] as const).map((k) => (
                  <button key={k} className={colSet === k ? 'on' : ''} aria-pressed={colSet === k} onClick={() => setColSet(k)}>{t(`tbl.view.${k}`)}</button>
                ))}
              </span>
              <button className="ib" title={t('tbl.view.expandAll')} aria-label={t('tbl.view.expandAll')} onClick={() => expandAll(true)} disabled={filtering}><Ico d={ICONS.expand} /></button>
              <button className="ib" title={t('tbl.view.collapseAll')} aria-label={t('tbl.view.collapseAll')} onClick={() => expandAll(false)} disabled={filtering}><Ico d={ICONS.collapse} /></button>
              {activeFilters.length > 0 && (
                <button className="ib" title={t('tbl.view.resetFilters', { n: activeFilters.length })} aria-label={t('tbl.view.resetFilters', { n: activeFilters.length })} onClick={() => setColFilters({})}>
                  <Ico d={ICONS.noFilter} />
                </button>
              )}
              <span className="grow" />
              <span className={`tprobbtn${showProblems ? ' on' : ''}`}>
                <button className="tpb-main" aria-pressed={showProblems} title={t('tbl.prob.toggle')} onClick={() => setShowProblems(!showProblems)}>
                  {t('tbl.prob.title')}
                </button>
                <button className={`tpb-f warn${filter === 'warning' ? ' on' : ''}`} title={t('tbl.warnings')} onClick={() => setFilter(filter === 'warning' ? 'all' : 'warning')}>
                  <StatusIcon s="warning" />
                  {counts.warning}
                </button>
                <button className={`tpb-f bad${filter === 'error' ? ' on' : ''}`} title={t('tbl.errors')} onClick={() => setFilter(filter === 'error' ? 'all' : 'error')}>
                  <StatusIcon s="error" />
                  {counts.error}
                </button>
              </span>
            </>
          )}
          {!table && <span className="grow" />}
          <span className="thelp">
            <button className="ib" aria-label={t('tbl.helpTitle')} title={t('tbl.helpTitle')} onClick={(e) => { const b = (e.currentTarget as HTMLElement).getBoundingClientRect(); setHelpAt(helpAt ? null : { x: b.right, y: b.bottom + 6 }); }}>
              <Ico d={ICONS.help} />
            </button>
          </span>
        </div>

        <div className="tmain">
        <div className="tgrid" ref={scrollRef}>
          {table ? (
            <table>
              <thead>
                <tr className="thead1">
                  <th className="tst" />
                  {cols.map((col) => (
                    <th
                      key={col.id}
                      className={`tsort${col.id in leftOf ? ` tstick${col.id === 'base' ? ' tlast' : ''}` : ''}`}
                      style={colStyle(col.id)}
                      title={`${col.title ?? col.label}\n${t('tbl.sortHint')}`}
                      onClick={() => !running && sortColumn(col)}
                    >
                      {col.label}
                      {sortBy?.col === col.id && <span className="tsortmark">{sortBy.dir === 1 ? '▲' : '▼'}</span>}
                      <span className="trz" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => startResize(e, col.id)} onDoubleClick={() => setWidths((w) => { const n = { ...w }; delete n[col.id]; save('tbl-widths', n); return n; })} />
                    </th>
                  ))}
                </tr>
                <tr className="tflt">
                  <th className="tst" />
                  {cols.map((col) => (
                    <th key={col.id} className={col.id in leftOf ? `tstick${col.id === 'base' ? ' tlast' : ''}` : ''} style={colStyle(col.id)}>
                      <input
                        className={`tfin${colFilters[col.id]?.trim() ? ' on' : ''}`}
                        value={colFilters[col.id] ?? ''}
                        placeholder={t('tbl.filterPh')}
                        aria-label={t('tbl.filterAria', { col: col.label })}
                        onChange={(e) => {
                          setColFilters({ ...colFilters, [col.id]: e.target.value });
                          setRange(null);
                        }}
                        onKeyDown={(e) => e.key === 'Escape' && setColFilters({ ...colFilters, [col.id]: '' })}
                      />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map((pl, vi) => {
                  const r = pl.row;
                  const errCols = new Map<string, { text: string; level: RowMessage['level'] }>();
                  for (const m of pl.messages) {
                    if (!m.col) continue;
                    const k = m.col === 'LuminaireNumber' ? 'base' : lc(m.col);
                    const prev = errCols.get(k);
                    errCols.set(k, { text: (prev ? `${prev.text}\n` : '') + msgText(m), level: prev?.level === 'error' || m.level === 'error' ? 'error' : 'warning' });
                  }
                  const grp = heads[r] === r && vi > 0;
                  const folded = isCollapsed(r);
                  const st = folded ? worst(r) : pl.status;
                  return (
                    <tr
                      key={r}
                      className={`${sel.has(r) ? 'rsel' : ''}${focus === r ? ' rfocus' : ''}${grp ? ' tgrp' : ''}${ctxRows.has(r) ? ' tctx' : ''}`}
                      onContextMenu={(e) => {
                        if (edit) return;
                        e.preventDefault();
                        openRowMenu(r, e.clientX, e.clientY);
                      }}
                    >
                      <td
                        className={`tst st-${st}`}
                        title={folded ? summary(r) : pl.messages.map(msgText).join('\n')}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          e.preventDefault();
                          dragRef.current = true;
                          setRange(e.shiftKey && range ? { ...range, r1: r, c0: 0, c1: cols.length - 1 } : { r0: r, c0: 0, r1: r, c1: cols.length - 1 });
                        }}
                        onMouseEnter={() => dragRef.current && range && setRange({ ...range, r1: r, c0: 0, c1: cols.length - 1 })}
                      >
                        <span className="tnum">{r + 1}</span>
                        <StatusIcon s={st} />
                        <button
                          className="tmore"
                          aria-label={t('tbl.menu.title')}
                          title={t('tbl.menu.title')}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
                            openRowMenu(r, b.left, b.bottom + 2);
                          }}
                        >
                          <Ico d={ICONS.more} size={14} />
                        </button>
                      </td>
                      {cols.map((col, ci) => {
                        const inf = info(r, col);
                        const bad = errCols.get(col.kind === 'data' ? col.name : col.kind);
                        const isEdit = edit && edit.r === r && edit.col === col.id;
                        const title = bad?.text ?? (inf.inherit ? t('tbl.inheritHint') : inf.unlinked ? t('tbl.unlinkedHint') : col.kind === 'file' ? pl.messages.filter((m) => m.level === 'info').map(msgText).join('\n') || pl.source : inf.cls === 'tcat' ? t('tbl.cat.fromCatalog') : inf.cls === 'tmeas' ? t('tbl.measureHint') : inf.cls === 'tcalc' ? t('tbl.cat.calc') : undefined);
                        const cls = [
                          col.id in leftOf ? 'tstick' : '',
                          col.id === 'base' ? 'tlast' : '',
                          inf.cls,
                          bad ? (bad.level === 'error' ? 'terr' : 'twarn') : '',
                          !isEdit && inRange(r, ci) ? 'tin' : '',
                        ]
                          .filter(Boolean)
                          .join(' ');
                        return (
                          <td
                            key={col.id}
                            className={cls}
                            style={colStyle(col.id)}
                            title={folded && col.kind === 'parts' ? summary(r) : title}
                            data-r={r}
                            data-c={col.id}
                            onMouseDown={(e) => {
                              if (e.button !== 0 || isEdit) return;
                              e.preventDefault();
                              dragRef.current = true;
                              setRange(e.shiftKey && range ? { ...range, r1: r, c1: ci } : { r0: r, c0: ci, r1: r, c1: ci });
                            }}
                            onMouseEnter={() => dragRef.current && range && setRange({ ...range, r1: r, c1: ci })}
                            onDoubleClick={() => startEdit(r, col)}
                          >
                            {isEdit && col.kind === 'file' ? (
                              <select
                                autoFocus
                                className="tedit"
                                value={edit.text}
                                onChange={(e) => {
                                  setCellText(r, col, e.target.value);
                                  setEdit(null);
                                }}
                                onBlur={() => setEdit(null)}
                                onKeyDown={(e) => e.key === 'Escape' && setEdit(null)}
                              >
                                <option value="">{t('tbl.fileByArticle')}</option>
                                {freeFiles(r).map((g) => (
                                  <option key={g.key} value={g.key}>{groupPhotometry(g)?.name ?? g.base}</option>
                                ))}
                              </select>
                            ) : isEdit && ENUMS[col.name] ? (
                              <select
                                autoFocus
                                className="tedit"
                                value={ENUMS[col.name].includes(edit.text) ? edit.text : ''}
                                onChange={(e) => {
                                  setCellText(r, col, e.target.value);
                                  setEdit(null);
                                }}
                                onBlur={() => setEdit(null)}
                                onKeyDown={(e) => e.key === 'Escape' && setEdit(null)}
                              >
                                {ENUMS[col.name].map((k) => (
                                  <option key={k} value={k}>{k === '' ? t(`tbl.enum.${col.name}.none`) : `${k} · ${t(`tbl.enum.${col.name}.${k}`)}`}</option>
                                ))}
                              </select>
                            ) : isEdit ? (
                              <input
                                autoFocus
                                className="tedit"
                                value={edit.text}
                                onChange={(e) => setEdit({ ...edit, text: e.target.value })}
                                onBlur={() => {
                                  setCellText(r, col, edit.text.trim());
                                  setEdit(null);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === 'Tab') {
                                    e.preventDefault();
                                    setCellText(r, col, edit.text.trim());
                                    const nci = e.key === 'Tab' ? (ci + (e.shiftKey ? -1 : 1) + cols.length) % cols.length : ci;
                                    const vix = visRows.indexOf(r);
                                    const nr = e.key === 'Enter' ? (visRows[Math.min(vix + 1, visRows.length - 1)] ?? r) : r;
                                    setEdit(null);
                                    setRange({ r0: nr, c0: nci, r1: nr, c1: nci });
                                  } else if (e.key === 'Escape') setEdit(null);
                                }}
                              />
                            ) : (
                              <>
                                {col.kind === 'base' &&
                                  (heads[r] === r && multi(r) && !filtering ? (
                                    <button
                                      className="ttog"
                                      aria-label={t(folded ? 'tbl.view.expand' : 'tbl.view.collapse')}
                                      title={t(folded ? 'tbl.view.expand' : 'tbl.view.collapse')}
                                      onMouseDown={(e) => e.stopPropagation()}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                      onClick={() => toggleGroup(r)}
                                    >
                                      <Ico d={folded ? ICONS.right : ICONS.caret} size={14} />
                                    </button>
                                  ) : (
                                    <span className="ttog-sp" />
                                  ))}
                                {folded && col.kind === 'parts' ? <span className="tsum">{summary(r)}</span> : renderCell(r, col)}
                                {inf.unlinked && <span className="tunl-mark"><Ico d={ICONS.unlink} size={12} /></span>}
                              </>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="tempty muted">{reading ? t('tbl.reading', { done: reading.done, total: reading.total }) : t('tbl.emptyStart')}</div>
          )}
        </div>
        {table && showProblems && (
          <div className="tprobs small" style={{ width: probW }}>
            <span className="tprob-grip" onMouseDown={startProbResize} />
            <div className="tprob-head">{t('tbl.prob.panel', { n: nProblems })}</div>
            {problems.length === 0 && <p className="muted">{t('tbl.prob.none')}</p>}
            {problems.map((g) => {
              const isOpen = openProb.has(g.code);
              const rows = [...new Set(g.items.map((x) => x.r))];
              return (
                <div key={g.code} className="tpg">
                  <div className="tph">
                    <button
                      className="ttog"
                      aria-expanded={isOpen}
                      onClick={() => setOpenProb((o) => { const n = new Set(o); if (n.has(g.code)) n.delete(g.code); else n.add(g.code); return n; })}
                    >
                      <Ico d={isOpen ? ICONS.caret : ICONS.right} size={14} />
                    </button>
                    <span className={g.level === 'error' ? 'error' : 'warn'}><StatusIcon s={g.level} /></span>
                    <span className="tptitle">{t(`tbl.prob.${g.code}`, { defaultValue: g.items[0].text })} <span className="muted">— {rows.length}</span></span>
                  </div>
                  {fixes(g.code, rows).length > 0 && (
                    <div className="tpfix">
                      {fixes(g.code, rows).map((f) => (
                        <button key={f.label} className="btn tbtn small" disabled={running} onClick={f.run}>{f.label}</button>
                      ))}
                    </div>
                  )}
                  {isOpen && (
                    <ul className="tpl">
                      {g.items.slice(0, 200).map((x, i) => (
                        <li key={i}>
                          <button className="link" onClick={() => goTo(x.r, x.col)}>
                            {t('tbl.prob.row', { n: x.r + 1 })} · {plans[x.r]?.article || '—'}
                          </button>
                          <span className="muted"> — {x.text}</span>
                        </li>
                      ))}
                      {g.items.length > 200 && <li className="muted">… {g.items.length - 200}</li>}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}
          {(note || err) && (
            <div className={`ttoast${err ? ' bad' : ''}`} role="status">
              <span>{err ?? note}</span>
              <button className="link" aria-label={t('style.close')} onClick={() => { setErr(null); setNote(null); }}>×</button>
            </div>
          )}
        </div>
      </div>

      <footer className="batch-foot">
        {running ? (
          <div className="bprogress">
            <div className="bar"><div style={{ width: `${pct}%` }} /></div>
            <span className="small">{progress.done} / {progress.total} <span className="muted">· {progress.current}</span></span>
            <button className="btn small" onClick={() => { cancelRef.current = true; }}>{t('batch.cancel')}</button>
          </div>
        ) : result ? (
          <div className="bresult">
            <p className="small">
              <b>{t('tbl.done', { files: result.written, rows: result.rows })}</b> <span className="muted">· {result.where}</span>
            </p>
            {result.errors.length > 0 && (
              <details className="small">
                <summary className="error">{t('batch.errors', { n: result.errors.length })}</summary>
                <ul className="blog">{result.errors.slice(0, 50).map((e, i) => <li key={i}><b>{e.file}</b>: {e.msg}</li>)}</ul>
              </details>
            )}
            <div className="row">
              {result.zip && <button className="gsbtn" onClick={() => void saveFile(`${safeFileName(tableName || 'photometry')}.zip`, 'application/zip', 'zip', () => result.zip!)}>{t('batch.saveZip')}</button>}
              <button className="link small" onClick={() => setResult(null)}>{t('batch.again')}</button>
            </div>
          </div>
        ) : (
          <div className="tfoot">
            <span className="small muted">
              {!table
                ? t('tbl.needTable')
                : !groups
                  ? t('tbl.needSources')
                  : !nFmt
                    ? t('tbl.needFormat')
                    : t('tbl.summary', { ok: counts.ok + counts.warning, skip: counts.error, files: counts.outputs * nFmt })}
            </span>
            <span className="grow" />
            <span className="tpath muted small" title={t('tbl.result')}>→ {outDir ? outDir.name : fsa ? t('tbl.askOnRunShort') : 'ZIP'}</span>
            <button className="btn tbtn small" onClick={() => void otherOutput()} disabled={running || !fsa} title={fsa ? t('tbl.result') : t('tbl.zipOnly')}>{t('tbl.change')}</button>
            <span className="ttoggles" role="group" aria-label={t('tbl.formats')}>
              {(['ies', 'ldt'] as const).map((k) => (
                <button key={k} className={fmt[k] ? 'on' : ''} aria-pressed={fmt[k]} onClick={() => setFmt({ ...fmt, [k]: !fmt[k] })}>{k.toUpperCase()}</button>
              ))}
            </span>
            <IesDimsToggle disabled={!fmt.ies || running} compact />
            <button className="btn tbtn" disabled={!table || !groups || !nFmt || !selReady} onClick={() => void run(true)}>{t('tbl.runSelected')}</button>
            <button className="gsbtn" disabled={!table || !groups || !nFmt || counts.ok + counts.warning === 0} onClick={() => void run(false)}>{t('tbl.run')}</button>
          </div>
        )}
      </footer>

      {menu && <PopMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {helpAt && (
        <HelpPop x={helpAt.x} y={helpAt.y} onClose={() => setHelpAt(null)}>
          {t('tbl.hint')}
        </HelpPop>
      )}
      {catalogOpen && catalog && <CatalogWindow catalog={catalog} onClose={() => setCatalogOpen(false)} />}
    </>
  );
}

/** Подсказка по таблице — всплывает у кнопки «?». */
function HelpPop({ x, y, onClose, children }: { x: number; y: number; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      if (ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const id = setTimeout(() => document.addEventListener('mousedown', close, true), 0);
    window.addEventListener('keydown', key);
    return () => {
      clearTimeout(id);
      document.removeEventListener('mousedown', close, true);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  return createPortal(
    <div ref={ref} className="sel-drop thelp-pop" style={{ left: Math.max(8, x - 460), top: y }}>
      {children}
    </div>,
    document.body,
  );
}

/** Каталог ламп — отдельное окно, только просмотр. */
function CatalogWindow({ catalog, onClose }: { catalog: { name: string; lamps: CatalogLamp[] }; onClose: () => void }) {
  const { t } = useTranslation();
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  /** Колонки каталога — имена в стиле ImportData, подсказка — на языке интерфейса. */
  const COLS = [
    { k: 'article', h: 'LampNumber', v: (l: CatalogLamp) => l.article },
    { k: 'socket', h: 'LampSocket', v: (l: CatalogLamp) => l.socket },
    { k: 'flux', h: 'LuminousFlux', v: (l: CatalogLamp) => (Number.isFinite(l.flux) ? String(l.flux) : '') },
    { k: 'cct', h: 'CCT', v: (l: CatalogLamp) => l.cct },
    { k: 'cri', h: 'CRI', v: (l: CatalogLamp) => l.cri },
    { k: 'watts', h: 'Power', v: (l: CatalogLamp) => (l.watts != null ? String(l.watts) : '') },
    { k: 'angle', h: 'LampBeamAngle', v: (l: CatalogLamp) => (l.angle != null ? String(l.angle) : '') },
  ] as const;
  const [sort, setSort] = useState<{ k: string; dir: 1 | -1 } | null>(null);
  const [flt, setFlt] = useState<Record<string, string>>({});
  const sockets = [...new Set(catalog.lamps.map((l) => l.socket))];
  let rows = catalog.lamps.filter((l) => COLS.every((c) => !flt[c.k]?.trim() || matchFilter(c.v(l), flt[c.k])));
  if (sort) {
    const c = COLS.find((x) => x.k === sort.k)!;
    rows = [...rows].sort((a, b) => sort.dir * cellCmp(c.v(a), c.v(b)));
  }
  return createPortal(
    <div className="modal-backdrop tcat-backdrop" onClick={onClose}>
      <div className="modal tcat-win" role="dialog" aria-label={t('tbl.cat.title')} onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{t('tbl.cat.title')} <span className="muted small">· {catalog.name} · {t('tbl.cat.count', { n: catalog.lamps.length, s: sockets.length })}{rows.length !== catalog.lamps.length ? ` · ${t('tbl.cat.shown', { n: rows.length })}` : ''}</span></h2>
          <button className="link" aria-label={t('style.close')} onClick={onClose}>×</button>
        </header>
        <div className="modal-body">
          <div className="tgrid tcat-grid">
            <table>
              <thead>
                <tr className="thead1">
                  {COLS.map((c) => (
                    <th
                      key={c.k}
                      className="tsort"
                      title={`${c.h} — ${t(`tbl.cat.h.${c.k}`)}\n${t('tbl.sortHint')}`}
                      onClick={() => setSort(sort?.k !== c.k ? { k: c.k, dir: 1 } : sort.dir === 1 ? { k: c.k, dir: -1 } : null)}
                    >
                      {c.h}
                      {sort?.k === c.k && <span className="tsortmark">{sort.dir === 1 ? '▲' : '▼'}</span>}
                    </th>
                  ))}
                </tr>
                <tr className="tflt">
                  {COLS.map((c) => (
                    <th key={c.k}>
                      <input
                        className={`tfin${flt[c.k]?.trim() ? ' on' : ''}`}
                        value={flt[c.k] ?? ''}
                        placeholder={t('tbl.filterPh')}
                        aria-label={t('tbl.filterAria', { col: c.h })}
                        onChange={(e) => setFlt({ ...flt, [c.k]: e.target.value })}
                      />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((l, i) => (
                  <tr key={i}>
                    {COLS.map((c) => (
                      <td key={c.k}>{c.k === 'angle' && c.v(l) ? `${c.v(l)}°` : c.v(l)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
