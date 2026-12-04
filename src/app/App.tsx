import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CATALOG_WIDTH } from '../charts/polar-catalog';
import { defaultChartOptions, type ChartOptions } from '../charts/series';
import { catalogStyle, sanitizeStyle, STYLE_PRESETS, type ChartStyle } from '../charts/style';
import { formatOf, requestChartExport, saveToHandle } from './actions';
import { About } from './components/About';
import { UserDialog } from './components/UserDialog';
import { SaveDialog, type SavedAs } from './components/SaveDialog';
import { getUser, setUser } from './user';
import { MenuBar, type Menu, type MenuItem } from './components/MenuBar';
import { layoutPatch } from './components/ChartPanel';
import { IntensityTable } from './components/IntensityTable';
import { Passport } from './components/Passport';
import { MaytoniLogo } from './components/MaytoniLogo';
import { StyleEditor } from './components/StyleEditor';
import { BatchPanel, type BatchInputFile, type BatchPreset } from './components/BatchPanel';
import { droppedFiles } from './drop';
import { Sidebar } from './components/Sidebar';
import { HistoryPanel } from './components/HistoryPanel';
import {
  canWatchFolders,
  diffEntries,
  entriesFromFiles,
  entryBlob,
  folderPermission,
  pickFolder,
  readEntry,
  recallFolder,
  rememberFolder,
  scanFolder,
  watchFolder,
  type FolderDiff,
  type FolderEntry,
  type FolderState,
} from './folder';
import { OpsPanel, opLabel } from './components/OpsPanel';
import { applyStep, baseName, deleteCurrent, isModified, liveChain, jumpTo, newDoc, openBytes, redo, undo, workOf, type OpenFile } from './doc';
import { applyWork, patchWork, workFrom, OpError, type Issue, type MirrorPlane, type OpSpec, type Photometry, type Work } from '../core/index';
import { loadFonts, type LoadedFonts } from './fonts';
import { CalcTab } from './components/CalcTab';
import { OverviewTab, type OverviewDetail } from './components/OverviewTab';
import { LANGS } from './i18n';
import { load, save } from './storage';

type Tab = 'passport' | 'overview' | 'table' | 'ops' | 'calc';
type Theme = 'system' | 'light' | 'dark';
const TABS: Tab[] = ['passport', 'overview', 'ops', 'table', 'calc'];

/** Настройки графиков, общие для всех файлов. planes = null — плоскости по умолчанию для файла. */
export interface ChartSettings extends Omit<ChartOptions, 'planes'> {
  planes: number[] | null;
  /** Ширина линейной КСС, мм (width — ширина полярной). */
  linearWidth: number;
}

/** По умолчанию — оформление каталога MAYTONI (образец 12.11.2026). */
function initialSettings(): ChartSettings {
  const d: ChartSettings = { ...defaultChartOptions(), layout: 'catalog', width: CATALOG_WIDTH, linearWidth: CATALOG_WIDTH, planes: null };
  const saved = load<Partial<ChartSettings>>('chart-settings', {});
  // настройки v0.2 (без оформления) — переходим на каталог, ширину берём новую
  const migrated = saved.layout ? saved : { ...saved, layout: undefined, width: undefined };
  const clean = Object.fromEntries(Object.entries(migrated).filter(([, v]) => v !== undefined)) as Partial<ChartSettings>;
  return { ...d, ...clean, show: { ...d.show, ...(saved.show ?? {}) }, planes: saved.planes ?? null, title: '' };
}

/** Стиль: сохранённый (v0.2.1+, с пунктиром сетки) или стиль каталога. */
function initialStyle(): ChartStyle {
  const saved = load<Record<string, unknown> | null>('chart-style', null);
  if (!saved || !('gridDash' in saved)) return catalogStyle();
  // стиль каталога из v0.3 без цвета перекрытия — обновляем до текущего
  const colors = saved.colors as Record<string, unknown> | undefined;
  if (saved.name === catalogStyle().name && colors && !('fillOverlap' in colors)) return catalogStyle();
  return sanitizeStyle(saved);
}

export default function App() {
  const { t, i18n } = useTranslation();
  const [files, setFiles] = useState<OpenFile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(() => {
    const v = load<string>('tab', 'passport');
    // до v0.40 — отдельные вкладки графиков; теперь они на «Обзоре»
    if (v === 'polar' || v === 'linear' || v === 'body') return 'overview';
    return (TABS as string[]).includes(v) ? (v as Tab) : 'passport';
  });
  const [ovDetail, setOvDetail] = useState<OverviewDetail>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [settings, setSettings] = useState<ChartSettings>(initialSettings);
  const [style, setStyle] = useState<ChartStyle>(initialStyle);
  const [styleOpen, setStyleOpen] = useState(false);
  const [fonts, setFonts] = useState<LoadedFonts | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [user, setUserState] = useState(getUser);
  const [userOpen, setUserOpen] = useState(() => !getUser());
  const [showFiles, setShowFiles] = useState(() => load('show-files', true));
  const [showHistory, setShowHistory] = useState(() => load('show-history', true));
  const [theme, setTheme] = useState<Theme>(() => load<Theme | null>('theme', null) ?? 'system');
  // пакетная обработка (этап 5): окно не размонтируется, чтобы список файлов и ход работы сохранялись
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchMounted, setBatchMounted] = useState(false);
  const [batchPreset, setBatchPreset] = useState<{ kind: BatchPreset; nonce: number }>({ kind: 'all', nonce: 0 });
  const [batchIncoming, setBatchIncoming] = useState<{ files: BatchInputFile[]; nonce: number } | null>(null);
  const batchOpenRef = useRef(false);
  batchOpenRef.current = batchOpen;
  const openBatch = (kind: BatchPreset) => {
    setBatchMounted(true);
    setBatchOpen(true);
    setBatchPreset((p) => ({ kind, nonce: p.nonce + 1 }));
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  // подключённая папка (п. 1 правок 13.11): список слева обновляется, когда в папке что-то меняется
  const [folder, setFolder] = useState<FolderState | null>(null);
  const folderRef = useRef(folder);
  folderRef.current = folder;
  const filesRef = useRef<OpenFile[]>([]);
  const recentSaves = useRef(new Map<string, number>());

  useEffect(() => {
    loadFonts().then(setFonts, (e) => setErrors((x) => [...x, String(e)]));
  }, []);
  useEffect(() => save('chart-settings', { ...settings, title: '' }), [settings]);
  useEffect(() => save('chart-style', style), [style]);
  useEffect(() => save('tab', tab), [tab]);
  // несохранённые изменения — браузер переспросит при закрытии вкладки
  const anyModified = files.some(isModified);
  useEffect(() => {
    if (!anyModified) return;
    const on = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', on);
    return () => window.removeEventListener('beforeunload', on);
  }, [anyModified]);
  // шрифт в стиле — тот, что реально загружен
  useEffect(() => {
    if (fonts && style.font.family !== fonts.family) setStyle((s) => ({ ...s, font: { ...s.font, family: fonts.family } }));
  }, [fonts, style.font.family]);

  /** Открыть файлы; handles — файлы на диске (для «Сохранить» в тот же файл), если браузер их дал. */
  const addFiles = useCallback(async (list: FileList | File[], handles?: Array<FileSystemFileHandle | undefined>) => {
    const all = [...list];
    const arr = all.map((f, i) => ({ f, h: handles?.[i] })).filter(({ f }) => /\.(ies|ldt)$/i.test(f.name));
    const opened: OpenFile[] = [];
    const errs: string[] = [];
    for (const { f, h } of arr) {
      try {
        opened.push({ ...openBytes(f.name, new Uint8Array(await f.arrayBuffer())), handle: h });
      } catch (e) {
        errs.push(t('error.read', { name: f.name, msg: (e as Error).message }));
      }
    }
    setErrors(errs);
    if (opened.length) {
      setFiles((prev) => [...prev, ...opened]);
      setActiveId(opened[0].id);
    }
  }, [t]);

  // ——— подключённая папка
  const attachFolder = useCallback(async (h: FileSystemDirectoryHandle, remember = true) => {
    try {
      const entries = await scanFolder(h);
      setFolder({ name: h.name, entries, live: true, handle: h });
      if (remember) await rememberFolder(h);
    } catch (e) {
      setErrors([t('files.folderError', { msg: (e as Error).message })]);
    }
  }, [t]);

  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        setDragging(true);
      }
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const dt = e.dataTransfer;
      if (!dt) return;
      // окно пакета открыто — файлы и папки идут в пакет, а не в редактор
      if (batchOpenRef.current) {
        void droppedFiles(dt).then((files) => setBatchIncoming((x) => ({ files, nonce: (x?.nonce ?? 0) + 1 })));
        return;
      }
      // папка: в Chrome / Edge подключается с отслеживанием, иначе — снимок её файлов
      const items = [...dt.items];
      const handles = items.map((it) => (it as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }).getAsFileSystemHandle?.());
      const isDir = items.some((it) => (it as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory: boolean } | null }).webkitGetAsEntry?.()?.isDirectory);
      if (!isDir) {
        const files = [...dt.files];
        if (!files.length) return;
        // в Chrome / Edge вместе с файлами приходят ссылки на них — тогда «Сохранить» пишет в тот же файл
        void Promise.all(handles.map((p) => (p ? p.catch(() => null) : Promise.resolve(null)))).then((hs) =>
          addFiles(files, hs.length === files.length ? hs.map((h) => (h?.kind === 'file' ? (h as FileSystemFileHandle) : undefined)) : undefined),
        );
        return;
      }
      // записи перетаскивания доступны только синхронно, поэтому снимок начинаем сразу, если он понадобится
      const watch = canWatchFolders() && !!handles[0];
      const snapshot = watch ? null : droppedFiles(dt);
      void (async () => {
        if (watch) {
          for (const p of handles) {
            const h = await p;
            if (h?.kind === 'directory') return attachFolder(h as FileSystemDirectoryHandle);
          }
          return;
        }
        const list = await snapshot!;
        const root = list[0]?.path?.split('/')[0] ?? 'folder';
        setFolder({ name: root, entries: entriesFromFiles(list), live: false });
      })();
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [addFiles, attachFolder]);

  filesRef.current = files;

  // папка с прошлого раза: доступ остался — сразу, иначе — кнопка «Разрешить доступ»
  useEffect(() => {
    if (!canWatchFolders()) return;
    void recallFolder().then(async (h) => {
      if (!h) return;
      if (await folderPermission(h)) await attachFolder(h, false);
      else setFolder({ name: h.name, entries: [], live: true, needsPermission: true, handle: h });
    });
  }, [attachFolder]);

  const connectFolder = async () => {
    if (!canWatchFolders()) {
      folderInputRef.current?.click();
      return;
    }
    try {
      const h = await pickFolder();
      if (h) await attachFolder(h);
    } catch (e) {
      setErrors([t('files.folderError', { msg: (e as Error).message })]);
    }
  };
  const grantFolder = async () => {
    const h = folder?.handle;
    if (h && (await folderPermission(h, true))) await attachFolder(h, false);
  };
  const disconnectFolder = () => {
    setFolder(null);
    void rememberFolder(null);
    // файлы папки без правок закрываются, с правками — остаются в «Открытых»
    setFiles((prev) => prev.filter((f) => !f.folderPath || isModified(f)).map((f) => (f.folderPath ? { ...f, folderPath: undefined } : f)));
  };

  /** Файл папки изменился или удалён на диске: открытый без правок — перечитываем / закрываем. */
  const syncOpen = async (d: FolderDiff) => {
    for (const e of d.changed) {
      const f = filesRef.current.find((x) => x.folderPath === e.path);
      if (!f) continue;
      // это мы сами только что сохранили файл — перечитывать не нужно
      const saved = recentSaves.current.get(e.path);
      if (saved && Date.now() - saved < 15000) continue;
      if (isModified(f)) {
        setFiles((prev) => prev.map((x) => (x.id === f.id ? { ...x, disk: 'changed' } : x)));
        continue;
      }
      try {
        const fresh = openBytes(e.name, await readEntry(e));
        setFiles((prev) => prev.map((x) => (x.id === f.id ? { ...fresh, id: f.id, folderPath: e.path } : x)));
      } catch {
        /* файл ещё записывается — прочитаем при следующем изменении */
      }
    }
    for (const e of d.removed) {
      const f = filesRef.current.find((x) => x.folderPath === e.path);
      if (!f) continue;
      if (isModified(f)) setFiles((prev) => prev.map((x) => (x.id === f.id ? { ...x, disk: 'removed', folderPath: undefined } : x)));
      else close(f.id);
    }
  };
  const syncRef = useRef(syncOpen);
  syncRef.current = syncOpen;

  useEffect(() => {
    const h = folder?.live && !folder.needsPermission ? folder.handle : undefined;
    if (!h) return;
    let busy = false;
    return watchFolder(h, async () => {
      if (busy) return;
      busy = true;
      try {
        const next = await scanFolder(h);
        const cur = folderRef.current;
        if (!cur || cur.handle !== h) return;
        const d = diffEntries(cur.entries, next);
        if (!d.added.length && !d.removed.length && !d.changed.length) return;
        setFolder({ ...cur, entries: next });
        await syncRef.current(d);
      } catch {
        /* папка недоступна (отключён диск) — попробуем в следующий раз */
      } finally {
        busy = false;
      }
    });
  }, [folder?.handle, folder?.live, folder?.needsPermission]);

  /**
   * Открыть файл папки. Как предпросмотр: файлы папки без правок, кроме выбранного, закрываются —
   * при просмотре большой папки в памяти не копятся сотни файлов.
   */
  const openEntry = async (e: FolderEntry) => {
    const have = filesRef.current.find((f) => f.folderPath === e.path);
    if (have) {
      setActiveId(have.id);
      return;
    }
    try {
      const f = { ...openBytes(e.name, await readEntry(e)), folderPath: e.path, handle: e.handle };
      setFiles((prev) => [...prev.filter((x) => !x.folderPath || isModified(x)), f]);
      setActiveId(f.id);
    } catch (err) {
      setErrors([t('error.read', { name: e.path, msg: (err as Error).message })]);
    }
  };

  const close = (id: string) => {
    setFiles((prev) => {
      const i = prev.findIndex((f) => f.id === id);
      const next = prev.filter((f) => f.id !== id);
      if (id === activeId) setActiveId(next[Math.min(i, next.length - 1)]?.id ?? null);
      return next;
    });
  };

  const active = files.find((f) => f.id === activeId) ?? null;

  // ——— операции и история (этап 4)
  const updateFile = (id: string, fn: (f: OpenFile) => OpenFile) => setFiles((prev) => prev.map((f) => (f.id === id ? fn(f) : f)));
  const applyToActive = (p: Photometry, issues: Issue[], label: string, spec: OpSpec | undefined, work: Work) => {
    if (active) updateFile(active.id, (f) => applyStep(f, p, issues, label, spec, work));
  };
  /** Быстрая команда меню: операция сразу применяется к активному файлу (отменяется Ctrl+Z). */
  const quickOp = (spec: OpSpec) => {
    if (!active) return;
    try {
      const r = applyWork(workOf(active), spec);
      applyToActive(r.photometry, r.issues, opLabel(t, i18n.language, spec), spec, r.work);
    } catch (e) {
      setErrors([e instanceof OpError ? t(`ops.err.${e.code}`, e.params) : String(e)]);
    }
  };
  /** Правка паспорта — шаг истории (отменяется Ctrl+Z), меняет и файл, и рабочее тело. */
  const patchActive = (label: string, fn: (p: Photometry) => void) => {
    if (!active) return;
    const r = patchWork(workOf(active), fn);
    applyToActive(r.photometry, [], label, undefined, r.work);
  };
  /** Правка ячейки таблицы сил света (в канделах); рабочее тело строится заново по новым данным. */
  const editCell = (i: number, j: number, cd: number) => {
    if (!active) return;
    const q = { ...active.parse.photometry, candela: active.parse.photometry.candela.map((row, a) => (a === i ? row.map((x, b) => (b === j ? cd : x)) : row)) };
    const p0 = active.parse.photometry;
    const label = t('table.editLabel', { h: `${p0.photometryType === 'B' ? 'H' : 'C'}${p0.hAngles[i]}`, v: `${p0.photometryType === 'B' ? 'V' : 'γ'}${p0.vAngles[j]}` });
    applyToActive(q, [], label, undefined, workFrom(q).work);
  };
  const createDoc = (name: string, p: Photometry, issues: Issue[], label: string, work: Work) => {
    const d = newDoc(name, p, issues, label, work);
    setFiles((prev) => [...prev, d]);
    setActiveId(d.id);
  };
  const deleteState = () => active && updateFile(active.id, deleteCurrent);
  /** Новый файл из текущего состояния (его история начинается заново). */
  const forkState = () => {
    if (!active) return;
    const fmt = formatOf(active);
    const d = newDoc(`${baseName(active.name)} (${t('files.copy')}).${fmt}`, active.parse.photometry, [], t('ops.forked', { name: active.name }), workOf(active));
    setFiles((prev) => [...prev, d]);
    setActiveId(d.id);
  };
  const doUndo = () => active && updateFile(active.id, undo);
  const doRedo = () => active && updateFile(active.id, redo);
  const jump = (i: number) => {
    if (!active) return;
    updateFile(active.id, (f) => {
      if (i <= f.past.length) return jumpTo(f, i);
      let g = f;
      while (g.past.length < i && g.future.length) g = redo(g);
      return g;
    });
  };


  // тема: system — как в системе, light / dark — выбрана явно
  const applyTheme = (th: Theme) => {
    setTheme(th);
    save('theme', th === 'system' ? null : th);
    if (th === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = th;
  };
  const toggleTheme = () => {
    const dark = theme === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : theme === 'dark';
    applyTheme(dark ? 'light' : 'dark');
  };

  /** Открыть: в Chrome / Edge — системный диалог со ссылками на файлы (для «Сохранить»), иначе — обычный выбор. */
  const openDialog = async () => {
    const w = window as unknown as { showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandle[]> };
    if (!w.showOpenFilePicker || window.self !== window.top) {
      inputRef.current?.click();
      return;
    }
    try {
      const hs = await w.showOpenFilePicker({ multiple: true, id: 'photometry', types: [{ description: 'IES / LDT', accept: { 'text/plain': ['.ies', '.ldt'] } }] });
      const fs = await Promise.all(hs.map((h) => h.getFile()));
      await addFiles(fs, hs);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') inputRef.current?.click();
    }
  };

  /** «Сохранить»: в тот же файл на диске; если его нет или записать нельзя — «Сохранить как». */
  const saveActive = async () => {
    if (!active) return;
    const f = active;
    try {
      if (f.handle && (await saveToHandle(f))) {
        if (f.folderPath) recentSaves.current.set(f.folderPath, Date.now());
        updateFile(f.id, (x) => ({ ...x, savedLen: x.past.length, disk: undefined }));
        return;
      }
    } catch (e) {
      setErrors([t('error.save', { name: f.name, msg: (e as Error).message })]);
    }
    setSaveOpen(true);
  };
  /** Файл сохранён «как» целиком — дальше «Сохранить» пишет в него. */
  const savedAs = (r: SavedAs) => {
    if (!active || !r.whole) return;
    updateFile(active.id, (x) => ({ ...x, name: r.handle ? r.name : x.name, handle: r.handle ?? x.handle, folderPath: r.handle ? undefined : x.folderPath, savedLen: x.past.length, derived: r.handle ? false : x.derived }));
  };
  const closeAll = () => {
    // несохранённые изменения пропадут — спросить
    if (files.some(isModified) && !window.confirm(t('files.closeAllConfirm', { n: files.filter(isModified).length }))) return;
    setFiles([]);
    setActiveId(null);
  };
  const step = (d: number) => {
    // по файлам подключённой папки — подряд, как в проводнике
    if (folder && active?.folderPath) {
      const i = folder.entries.findIndex((e) => e.path === active.folderPath);
      const next = folder.entries[i + d];
      if (i >= 0 && next) void openEntry(next);
      return;
    }
    if (!files.length) return;
    const i = Math.max(0, files.findIndex((f) => f.id === activeId));
    setActiveId(files[(i + d + files.length) % files.length].id);
  };
  const isChart = !!active && tab === 'overview' && (ovDetail === 'polar' || ovDetail === 'linear');
  const applyPreset = (id: string) => {
    const pr = STYLE_PRESETS.find((x) => x.id === id);
    if (pr) {
      const n = pr.make();
      setStyle({ ...n, font: { ...n.font, family: style.font.family } });
    }
  };

  // горячие клавиши (Ctrl на Windows / Linux, ⌘ на Mac)
  const hotkeys = useRef<(e: KeyboardEvent) => void>(() => {});
  hotkeys.current = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    const target = e.target as HTMLElement;
    // в полях ввода клавиши работают как обычно (кроме скрытого выбора файлов и флажков)
    if (target.matches?.('input:not([type=file]):not([type=checkbox]), select, textarea')) return;
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      void openDialog();
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void saveActive();
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (active) setSaveOpen(true);
    } else if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) doRedo();
      else doUndo();
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      doRedo();
    } else if (mod && !e.shiftKey && ['1', '2', '3', '4', '5'].includes(e.key) && active) {
      e.preventDefault();
      setTab(TABS[Number(e.key) - 1]);
    } else if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      step(e.key === 'ArrowDown' ? 1 : -1);
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      openBatch('all');
    } else if (e.key === 'Escape' && batchOpen && !styleOpen) {
      setBatchOpen(false);
    } else if (e.key === 'F1') {
      e.preventDefault();
      setAboutOpen(true);
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => hotkeys.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  const menus: Menu[] = [
    {
      id: 'file',
      label: t('menu.file'),
      items: [
        { label: t('menu.open'), shortcut: `${mod}O`, onClick: () => void openDialog() },
        { label: t('files.connectFolder'), onClick: () => void connectFolder() },
        { label: t('files.disconnect'), disabled: !folder, onClick: disconnectFolder },
        'sep',
        { label: t('menu.save'), shortcut: `${mod}S`, disabled: !active, onClick: () => void saveActive() },
        { label: `${t('menu.saveAs')}…`, shortcut: `${mod}⇧S`, disabled: !active, onClick: () => setSaveOpen(true) },
        'sep',
        {
          label: t('menu.exportChart'),
          disabled: !isChart,
          submenu: [
            { label: 'SVG', onClick: () => requestChartExport('svg') },
            { label: 'PDF', disabled: !fonts, onClick: () => requestChartExport('pdf') },
            { label: 'EPS', disabled: !fonts, onClick: () => requestChartExport('eps') },
            { label: 'PNG', disabled: !fonts, onClick: () => requestChartExport('png') },
          ],
        },
        'sep',
        { label: t('files.close'), disabled: !active, onClick: () => active && close(active.id) },
        { label: t('files.closeAll'), disabled: !files.length, onClick: closeAll },
        'sep',
        { label: t('user.menu', { name: user || '—' }), onClick: () => setUserOpen(true) },
      ],
    },
    {
      id: 'edit',
      label: t('menu.edit'),
      items: [
        {
          label: active?.past.length ? t('menu.undoStep', { step: active.label }) : t('menu.undo'),
          shortcut: `${mod}Z`,
          disabled: !active?.past.length,
          onClick: doUndo,
        },
        {
          label: active?.future.length ? t('menu.redoStep', { step: active.future[0].label }) : t('menu.redo'),
          shortcut: mod === '⌘' ? '⇧⌘Z' : 'Ctrl+Y',
          disabled: !active?.future.length,
          onClick: doRedo,
        },
      ],
    },
    {
      id: 'view',
      label: t('menu.view'),
      items: [
        ...TABS.map((k, i): MenuItem => ({ label: t(`tabs.${k}`), shortcut: `${mod}${i + 1}`, checked: tab === k, disabled: !active, onClick: () => setTab(k) })),
        'sep',
        { label: t('menu.fileList'), checked: showFiles, onClick: () => { setShowFiles(!showFiles); save('show-files', !showFiles); } },
        { label: t('menu.historyPanel'), checked: showHistory, onClick: () => { setShowHistory(!showHistory); save('show-history', !showHistory); } },
        'sep',
        {
          label: t('menu.theme'),
          submenu: (['system', 'light', 'dark'] as Theme[]).map((th) => ({ label: t(`menu.theme_${th}`), checked: theme === th, onClick: () => applyTheme(th) })),
        },
        {
          label: t('app.language'),
          submenu: LANGS.map((l) => ({ label: { ru: 'Русский', en: 'English', de: 'Deutsch' }[l], checked: i18n.language === l, onClick: () => void i18n.changeLanguage(l) })),
        },
      ],
    },
    {
      id: 'photometry',
      label: t('menu.editing'),
      items: [
        { label: `${t('ops.title')}…`, disabled: !active, onClick: () => setTab('ops') },
        'sep',
        {
          label: t('menu.mirrorNow'),
          disabled: !active,
          submenu: (['c0c180', 'c90c270', 'updown'] as MirrorPlane[]).map((pl) => ({ label: t(`ops.mirror_${pl}`), onClick: () => quickOp({ op: 'mirror', plane: pl }) })),
        },
        {
          label: t('menu.rotateZNow'),
          disabled: !active,
          submenu: [90, -90, 180].map((a) => ({ label: `${a > 0 ? '+' : '−'}${Math.abs(a)}°`, onClick: () => quickOp({ op: 'rotate', axis: 'z', angle: a }) })),
        },
        { label: t('menu.normalize1000'), disabled: !active, onClick: () => quickOp({ op: 'normalize', mode: 'cdklm' }) },
        'sep',
        { label: t('menu.batchOpen'), shortcut: `${mod}B`, onClick: () => openBatch('all') },
        { label: t('menu.chartsExport'), onClick: () => openBatch('charts') },
      ],
    },
    {
      id: 'format',
      label: t('menu.format'),
      items: [
        { label: `${t('app.style')}…`, onClick: () => setStyleOpen(true) },
        {
          label: t('style.preset'),
          submenu: STYLE_PRESETS.map((x) => ({ label: t(`style.preset${x.id[0].toUpperCase()}${x.id.slice(1)}`), checked: style.name === x.make().name, onClick: () => applyPreset(x.id) })),
        },
        'sep',
        {
          label: t('chart.layout'),
          submenu: (['catalog', 'standard'] as const).map((l) => ({
            label: t(l === 'catalog' ? 'chart.layoutCatalog' : 'chart.layoutStandard'),
            checked: settings.layout === l,
            onClick: () => setSettings({ ...settings, ...layoutPatch(settings, l) }),
          })),
        },
        {
          label: t('chart.labelLang'),
          submenu: LANGS.map((l) => ({ label: l.toUpperCase(), checked: settings.lang === l, onClick: () => setSettings({ ...settings, lang: l }) })),
        },
      ],
    },
    {
      id: 'window',
      label: t('menu.window'),
      items: files.length
        ? [
            { label: t('menu.nextFile'), shortcut: 'Alt+↓', disabled: files.length < 2, onClick: () => step(1) },
            { label: t('menu.prevFile'), shortcut: 'Alt+↑', disabled: files.length < 2, onClick: () => step(-1) },
            'sep',
            { label: t('files.closeAll'), onClick: closeAll },
            'sep',
            ...files.slice(0, 30).map((f): MenuItem => ({ label: f.name, checked: f.id === activeId, onClick: () => setActiveId(f.id) })),
          ]
        : [{ label: t('menu.noFiles'), disabled: true }],
    },
    {
      id: 'help',
      label: t('menu.help'),
      items: [{ label: t('menu.about'), shortcut: 'F1', onClick: () => setAboutOpen(true) }],
    },
  ];

  /** Операция над текущим файлом из паспорта или таблицы — шаг истории. */
  const opActive = (spec: OpSpec, label: string) => {
    if (!active) return;
    try {
      const r = applyWork(workOf(active), spec);
      applyToActive(r.photometry, r.issues, label, spec, r.work);
    } catch (e) {
      setErrors([e instanceof OpError ? t(`ops.err.${e.code}`, e.params) : String(e)]);
    }
  };

  return (
    <div className="app">
      <header className="sbar">
        {/* логотип и название — над списком файлов: меню начинается там же, где вкладки рабочей области */}
        <div className={showFiles ? 'sbar-left' : 'sbar-left narrow'}>
          <span className="brand">
            <MaytoniLogo />
          </span>
          <span className="apptitle" title={`v${__APP_VERSION__} · ${__APP_COMMIT__}`}>{t('app.title')}</span>
        </div>
        <MenuBar menus={menus} />
        <div className="sbtools">
          <input
            ref={inputRef}
            type="file"
            accept=".ies,.ldt,.IES,.LDT"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) void addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={(el) => {
              folderInputRef.current = el;
              if (el) el.setAttribute('webkitdirectory', '');
            }}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const list = [...(e.target.files ?? [])].map((f) => ({ file: f, path: (f as File & { webkitRelativePath?: string }).webkitRelativePath }));
              e.target.value = '';
              if (!list.length) return;
              setFolder({ name: list[0].path?.split('/')[0] || 'folder', entries: entriesFromFiles(list), live: false });
            }}
          />
          {user && (
            <button className="userbtn" onClick={() => setUserOpen(true)} title={t('user.title')}>
              <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="10" cy="7" r="3.2" />
                <path d="M3.8 17c.8-3.2 3.3-4.8 6.2-4.8s5.4 1.6 6.2 4.8" strokeLinecap="round" />
              </svg>
              {user}
            </button>
          )}
          <button className="themebtn" onClick={toggleTheme} aria-label={t('app.theme')} title={t('app.theme')}>
            <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
              <circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10 2.5a7.5 7.5 0 0 1 0 15z" fill="currentColor" />
            </svg>
          </button>
        </div>
      </header>

      {errors.length > 0 && (
        <div className="banner error" role="alert">
          {errors.map((e, i) => <div key={i}>{e}</div>)}
          <button className="link" onClick={() => setErrors([])}>×</button>
        </div>
      )}

      <div className="body">
        {showFiles && (
          <Sidebar
            files={files}
            activeId={activeId}
            folder={folder}
            onSelect={setActiveId}
            onClose={close}
            onCloseAll={() => {
              setFiles((prev) => prev.filter((f) => f.folderPath));
              if (!active?.folderPath) setActiveId(null);
            }}
            onOpenEntry={(e) => void openEntry(e)}
            onOpenFiles={openDialog}
            onConnectFolder={() => void connectFolder()}
            onGrant={() => void grantFolder()}
            onDisconnect={disconnectFolder}
            settings={settings}
            style={style}
            fonts={fonts}
          />
        )}

        <main className="main">
          {!active ? (
            <div className="empty" onClick={() => inputRef.current?.click()}>
              <div className="empty-art" aria-hidden="true">
                <svg viewBox="0 0 120 80" width="160">
                  <path d="M10 10 A50 50 0 0 0 110 10" fill="none" stroke="var(--line)" strokeWidth="1" />
                  <path d="M35 10 A25 25 0 0 0 85 10" fill="none" stroke="var(--line)" strokeWidth="1" />
                  <path d="M60 10 C40 40 44 62 60 64 C76 62 80 40 60 10" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.6" />
                  <path d="M60 10 C30 30 38 52 60 54 C82 52 90 30 60 10" fill="none" stroke="var(--ink3)" strokeWidth="1.2" strokeDasharray="4 2" />
                </svg>
              </div>
              <h1>{t('drop.title')}</h1>
              <p>{t('drop.hint')}</p>
              <p className="muted">{t('app.privacy')}</p>
              <button className="gsbtn" onClick={(e) => { e.stopPropagation(); openDialog(); }}>{t('app.open')}</button>
            </div>
          ) : (
            <>
              <div className="mainhead">
                <nav className="stnav" role="tablist">
                  {TABS.map((k) => (
                    <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'gsst cur' : 'gsst'} onClick={() => setTab(k)}>
                      {t(`tabs.${k}`)}
                    </button>
                  ))}
                </nav>
              </div>
              <div className={tab === 'table' ? 'tab-body fill' : 'tab-body'}>
                {tab === 'passport' && (
                    <Passport file={active} onPatch={patchActive} onOp={opActive} />
                )}
                {tab === 'table' && <IntensityTable file={active} onEdit={editCell} onOp={opActive} />}
                {tab === 'calc' && <CalcTab file={active} />}
                {tab === 'ops' && (
                  <OpsPanel
                    file={active}
                    files={files}
                    settings={settings}
                    style={style}
                    fonts={fonts}
                    onLive={(id, sid, base, steps) => updateFile(id, (f) => liveChain(f, sid, base, steps))}
                    onAddFile={(name, bytes) => {
                      try {
                        const f = openBytes(name, bytes);
                        setFiles((prev) => [...prev, f]);
                        return f;
                      } catch (e) {
                        setErrors([t('error.read', { name, msg: (e as Error).message })]);
                        return null;
                      }
                    }}
                    onOpenEntry={async (path) => {
                      const have = filesRef.current.find((f) => f.folderPath === path);
                      if (have) return have;
                      const e = folder?.entries.find((x) => x.path === path);
                      if (!e) return null;
                      try {
                        const f = { ...openBytes(e.name, await readEntry(e)), folderPath: e.path };
                        setFiles((prev) => [...prev, f]);
                        return f;
                      } catch (err) {
                        setErrors([t('error.read', { name: e.path, msg: (err as Error).message })]);
                        return null;
                      }
                    }}
                  />
                )}
                {tab === 'overview' && (
                  <OverviewTab
                    file={active}
                    settings={settings}
                    onSettings={setSettings}
                    style={style}
                    onStyle={setStyle}
                    fonts={fonts}
                    onFonts={setFonts}
                    detail={ovDetail}
                    onDetail={setOvDetail}
                  />
                )}
              </div>
            </>
          )}
        </main>
        {showHistory && active && <HistoryPanel file={active} onJump={jump} onDelete={deleteState} onFork={forkState} />}
      </div>

      {aboutOpen && <About onClose={() => setAboutOpen(false)} />}
      {saveOpen && active && <SaveDialog file={active} onClose={() => setSaveOpen(false)} onSaved={savedAs} />}
      {userOpen && (
        <UserDialog
          required={!user}
          onClose={() => setUserOpen(false)}
          onPick={(n) => {
            setUser(n);
            setUserState(n);
            setUserOpen(false);
          }}
        />
      )}
      {styleOpen && !batchOpen && (
        <StyleEditor
          style={style}
          onChange={setStyle}
          fonts={fonts}
          onFonts={setFonts}
          onClose={() => setStyleOpen(false)}
        />
      )}
      {batchMounted && (
        <BatchPanel
          open={batchOpen}
          preset={batchPreset}
          onClose={() => setBatchOpen(false)}
          incoming={batchIncoming}
          openFiles={files}
          folder={folder ? { name: folder.name, count: folder.entries.length, files: () => Promise.all(folder.entries.map(async (e) => ({ name: e.name, path: e.path, file: await entryBlob(e) }))) } : null}
          active={active}
          settings={settings}
          style={style}
          fonts={fonts}
          onOpenStyle={() => setStyleOpen(true)}
        />
      )}
      {styleOpen && batchOpen && (
        <StyleEditor style={style} onChange={setStyle} fonts={fonts} onFonts={setFonts} onClose={() => setStyleOpen(false)} />
      )}
      {dragging && <div className="drop-overlay">{t(batchOpen ? 'batch.dropOverlay' : 'drop.overlay')}</div>}
    </div>
  );
}
