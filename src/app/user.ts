/**
 * Пользователь (оператор). С v0.38 в файлы не пишется (решение 01.12.2026), выбор остаётся в интерфейсе.
 * Список имён — public/users.txt в репозитории (одно имя на строку, # — комментарий); в интерфейсе — по алфавиту
 * фамилий; выбор запоминается в браузере.
 */
import type { HouseContext } from '../batch/house';
import type { IesDims } from '../core/index';
import { load, save } from './storage';

let current = load('user', '');

export const getUser = () => current;
export function setUser(name: string): void {
  current = name.trim();
  save('user', current);
}

/** Размеры в IES: корпус или световое отверстие (переключатель в «Сохранить как» и в пакете; запоминается). */
export const getIesDims = (): IesDims => load<IesDims>('ies-dims', 'housing');
export const setIesDims = (d: IesDims) => save('ies-dims', d);

export const houseCtx = (): HouseContext => ({ user: current, version: __APP_VERSION__, iesDims: getIesDims() });

/** Имена из public/users.txt. */
export async function fetchUsers(): Promise<string[]> {
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}users.txt`, { cache: 'no-cache' });
    if (!r.ok) return [];
    return parseUsers(await r.text());
  } catch {
    return [];
  }
}

/** Фамилия — последнее слово («A. Grimailo» → «Grimailo»). */
const surname = (name: string) => name.trim().split(/\s+/).pop() ?? name;
const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

/** Имена из текста списка — по алфавиту фамилий (порядок в файле не важен). */
export function parseUsers(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.replace(/#.*$/, '').trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out.sort((a, b) => collator.compare(surname(a), surname(b)) || collator.compare(a, b));
}
