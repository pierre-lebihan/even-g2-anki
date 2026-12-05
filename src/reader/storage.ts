import type { Book } from './epub';

const POSITIONS_LS_KEY = 'even-g2-reader:positions:v1';

type PositionMap = Record<string, number>;

export function normalizeBookKey(name: string): string {
  return name
    .replace(/\.epub$/i, '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function readLocalPositions(): PositionMap {
  try {
    const raw = localStorage.getItem(POSITIONS_LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: PositionMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeLocalPositions(positions: PositionMap): void {
  try {
    localStorage.setItem(POSITIONS_LS_KEY, JSON.stringify(positions));
  } catch {
    // Ignore storage quota errors
  }
}

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

export function openLibrary(): Promise<IDBDatabase> {
  const open = indexedDB.open('even-g2-reader', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('reading');
  return request(open);
}

async function readIdbPositions(db: IDBDatabase): Promise<PositionMap> {
  try {
    const store = db.transaction('reading').objectStore('reading');
    const raw = await request<unknown>(store.get('positions'));
    if (!raw || typeof raw !== 'object') return {};
    const out: PositionMap = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export async function loadReading(db: IDBDatabase): Promise<{ book?: Book; page: number }> {
  const store = db.transaction('reading').objectStore('reading');
  const [book, page] = await Promise.all([
    request<Book | undefined>(store.get('book')),
    request<unknown>(store.get('page')),
  ]);
  const directPage = typeof page === 'number' && Number.isInteger(page) && page >= 0 ? page : 0;
  if (book?.title) {
    const remembered = await loadBookPage(db, book.title);
    return { book, page: Math.max(directPage, remembered) };
  }
  return { book, page: directPage };
}

export async function loadBookPage(
  db: IDBDatabase | undefined,
  title: string,
  fileName?: string,
): Promise<number> {
  const keys = [title, fileName]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map(normalizeBookKey)
    .filter(Boolean);
  if (keys.length === 0) return 0;

  const idbPositions = db ? await readIdbPositions(db) : {};
  const localPositions = readLocalPositions();
  for (const key of keys) {
    if (Number.isInteger(idbPositions[key]) && idbPositions[key] >= 0) {
      return idbPositions[key];
    }
    if (Number.isInteger(localPositions[key]) && localPositions[key] >= 0) {
      return localPositions[key];
    }
  }
  return 0;
}

export async function saveReading(
  db: IDBDatabase,
  page: number,
  book?: Book,
  meta?: { title?: string; fileName?: string },
): Promise<void> {
  const existing = { ...readLocalPositions(), ...(await readIdbPositions(db)) };
  const titleToSave = book?.title ?? meta?.title;
  if (titleToSave) {
    const k = normalizeBookKey(titleToSave);
    if (k) existing[k] = page;
  }
  if (meta?.fileName) {
    const k = normalizeBookKey(meta.fileName);
    if (k) existing[k] = page;
  }
  writeLocalPositions(existing);

  return new Promise((resolve, reject) => {
    const transaction = db.transaction('reading', 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    const store = transaction.objectStore('reading');
    if (book) store.put(book, 'book');
    store.put(page, 'page');
    store.put(existing, 'positions');
  });
}
