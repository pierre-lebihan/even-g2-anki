import type { Book } from './epub';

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

export async function loadReading(db: IDBDatabase): Promise<{ book?: Book; page: number }> {
  const store = db.transaction('reading').objectStore('reading');
  const [book, page] = await Promise.all([request(store.get('book')), request(store.get('page'))]);
  return { book, page: Number.isInteger(page) ? page : 0 };
}

export function saveReading(db: IDBDatabase, page: number, book?: Book): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('reading', 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    const store = transaction.objectStore('reading');
    if (book) store.put(book, 'book');
    store.put(page, 'page');
  });
}
